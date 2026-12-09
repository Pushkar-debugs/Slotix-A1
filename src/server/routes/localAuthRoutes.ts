import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { localCredentials, profiles } from '../../db/schema.ts';
import {
  clearAttempts,
  ensureLocalCredentialTable,
  hashPassword,
  isLocalAuthEnabled,
  isThrottled,
  issueLocalSessionToken,
  noteFailedAttempt,
  verifyPassword,
} from '../localAuth.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { isOwnerAdminEmail } from '../ownerAdmins.ts';
import { mirrorAccountInBackground, type MirrorAccountRole } from '../supabaseAccounts.ts';

export const localAuthRouter = Router();

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;

/** The three account types the sign-in page offers. */
const ACCOUNT_TYPES = ['customer', 'manager', 'admin'] as const;
type AccountType = (typeof ACCOUNT_TYPES)[number];

const ROLE_FOR_ACCOUNT_TYPE: Record<AccountType, 'normal_user' | 'parking_manager' | 'admin'> = {
  customer: 'normal_user',
  manager: 'parking_manager',
  admin: 'admin',
};

const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  customer: 'Customer',
  manager: 'Manager',
  admin: 'Admin',
};

function readAccountType(value: unknown): AccountType | null {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  return (ACCOUNT_TYPES as readonly string[]).includes(raw) ? (raw as AccountType) : null;
}

/** GET /api/auth/local/status — lets the UI know whether to offer local sign-in. */
localAuthRouter.get('/status', (_req, res) => {
  return res.json({ enabled: isLocalAuthEnabled() });
});

function rejectWhenDisabled(res: import('express').Response): boolean {
  if (isLocalAuthEnabled()) return false;
  res.status(503).json({
    error: 'Local sign-in is disabled on this server. Set LOCAL_AUTH_ENABLED=true and restart.',
  });
  return true;
}

function readCredentials(body: unknown) {
  const input = (body ?? {}) as Record<string, unknown>;
  return {
    email: String(input.email ?? '')
      .trim()
      .toLowerCase(),
    password: String(input.password ?? ''),
    fullName: String(input.fullName ?? '').trim(),
    phone: String(input.phone ?? '').trim(),
    username: String(input.username ?? '').trim(),
    accountType: readAccountType(input.accountType),
  };
}

/** POST /api/auth/local/register — creates a profile + password credential. */
localAuthRouter.post('/register', async (req, res) => {
  if (rejectWhenDisabled(res)) return;
  const { email, password, fullName, phone, username: rawUsername, accountType } =
    readCredentials(req.body);
  // Username is optional; when omitted it falls back to the email local part.
  const username = rawUsername || email.split('@')[0] || '';

  if (!EMAIL_PATTERN.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
  }
  if (fullName.length < 2) {
    return res.status(400).json({ error: 'Enter your full name.' });
  }
  if (rawUsername && !USERNAME_PATTERN.test(rawUsername)) {
    return res.status(400).json({
      error: 'Username must be 3-32 characters: letters, numbers, dot, dash or underscore.',
    });
  }
  // Self-service sign-up never creates an administrator unless the address is an
  // authorized one (ADMIN_EMAILS / the built-in owner list).
  if (accountType === 'admin' && !isOwnerAdminEmail(email)) {
    return res.status(403).json({
      error:
        'Admin accounts can only be created for authorized administrator emails. Create a Customer or Manager account instead.',
    });
  }

  try {
    await ensureLocalCredentialTable();

    const existingByEmail = await db
      .select()
      .from(profiles)
      .where(eq(profiles.email, email))
      .limit(1);

    // Never let a password attach to an account that was verified through Firebase.
    if (existingByEmail.length > 0 && !existingByEmail[0].uid.startsWith('local_')) {
      return res.status(409).json({
        error: 'This email already belongs to a Google account. Sign in with Google instead.',
      });
    }

    const existingCredential = await db
      .select()
      .from(localCredentials)
      .where(eq(localCredentials.email, email))
      .limit(1);
    if (existingCredential.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists. Sign in instead.' });
    }

    const passwordHash = await hashPassword(password);
    const role = isOwnerAdminEmail(email)
      ? 'admin'
      : accountType
        ? ROLE_FOR_ACCOUNT_TYPE[accountType]
        : 'normal_user';

    let profileRow = existingByEmail[0];
    if (profileRow) {
      const updated = await db
        .update(profiles)
        .set({ fullName, phone, role, updatedAt: new Date() })
        .where(eq(profiles.id, profileRow.id))
        .returning();
      profileRow = updated[0];
    } else {
      const inserted = await db
        .insert(profiles)
        .values({
          uid: `local_${randomUUID()}`,
          email,
          fullName,
          phone,
          role,
          status: 'active',
        })
        .returning();
      profileRow = inserted[0];
    }

    await db.insert(localCredentials).values({
      profileId: profileRow.id,
      email,
      username,
      passwordHash,
    });

    // Mirror the account into Supabase (customers/managers/admins). No-op until
    // SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set.
    mirrorAccountInBackground({
      profileId: profileRow.id,
      email,
      username,
      fullName: profileRow.fullName,
      phone: profileRow.phone,
      role: profileRow.role as MirrorAccountRole,
      status: profileRow.status,
      passwordHash,
      createdAt: profileRow.createdAt,
    });

    return res.status(201).json({
      token: issueLocalSessionToken(profileRow.id, email),
      profile: {
        id: profileRow.id,
        email: profileRow.email,
        fullName: profileRow.fullName,
        role: profileRow.role,
      },
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Could not create the local account.');
    console.error('[Slotix Auth] Local registration failed:', mapped.pgCode || mapped.message);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});

/** POST /api/auth/local/login — verifies the password and issues a session token. */
localAuthRouter.post('/login', async (req, res) => {
  if (rejectWhenDisabled(res)) return;
  const { email, password, accountType } = readCredentials(req.body);

  if (!EMAIL_PATTERN.test(email) || !password) {
    return res.status(400).json({ error: 'Enter your email address and password.' });
  }
  if (isThrottled(email)) {
    return res
      .status(429)
      .json({ error: 'Too many failed attempts. Wait 15 minutes and try again.' });
  }

  try {
    await ensureLocalCredentialTable();

    const rows = await db
      .select({
        credential: localCredentials,
        profile: profiles,
      })
      .from(localCredentials)
      .innerJoin(profiles, eq(localCredentials.profileId, profiles.id))
      .where(eq(localCredentials.email, email))
      .limit(1);

    if (rows.length === 0) {
      noteFailedAttempt(email);
      return res.status(401).json({ error: 'Invalid email address or password.' });
    }

    const { credential, profile } = rows[0];
    const passwordOk = await verifyPassword(password, credential.passwordHash);
    if (!passwordOk) {
      noteFailedAttempt(email);
      return res.status(401).json({ error: 'Invalid email address or password.' });
    }
    if (profile.status !== 'active') {
      return res.status(403).json({ error: 'Your account is suspended. Contact platform support.' });
    }
    // The sign-in page picks an account type; refuse a mismatch instead of
    // silently opening a different workspace than the one chosen.
    if (accountType && profile.role !== ROLE_FOR_ACCOUNT_TYPE[accountType]) {
      const actualType = (Object.keys(ROLE_FOR_ACCOUNT_TYPE) as AccountType[]).find(
        (type) => ROLE_FOR_ACCOUNT_TYPE[type] === profile.role
      );
      const actualLabel = actualType ? ACCOUNT_TYPE_LABEL[actualType] : 'a different role';
      return res.status(403).json({
        error: `This account is registered as a ${actualLabel}, not a ${ACCOUNT_TYPE_LABEL[accountType]}. Switch to the ${actualLabel} tab and sign in again.`,
      });
    }

    clearAttempts(email);
    const signedInAt = new Date();
    await db
      .update(localCredentials)
      .set({ lastLoginAt: signedInAt, updatedAt: signedInAt })
      .where(eq(localCredentials.id, credential.id));

    // Keep the Supabase mirror fresh on every successful sign-in.
    mirrorAccountInBackground({
      profileId: profile.id,
      email: profile.email,
      username: credential.username,
      fullName: profile.fullName,
      phone: profile.phone,
      role: profile.role as MirrorAccountRole,
      status: profile.status,
      passwordHash: credential.passwordHash,
      createdAt: profile.createdAt,
      lastLoginAt: signedInAt,
    });

    return res.json({
      token: issueLocalSessionToken(profile.id, email),
      profile: {
        id: profile.id,
        email: profile.email,
        fullName: profile.fullName,
        role: profile.role,
      },
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Could not complete sign in.');
    console.error('[Slotix Auth] Local login failed:', mapped.pgCode || mapped.message);
    return res.status(mapped.status).json({ error: mapped.message });
  }
});
