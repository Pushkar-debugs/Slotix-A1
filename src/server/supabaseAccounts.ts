/**
 * Supabase account mirror.
 *
 * Every Slotix account is copied into a Supabase table chosen by its role:
 * `customers`, `managers` or `admins` (see supabase/schema.sql). The write is a
 * PostgREST upsert keyed on `profile_id`, so re-registering or signing in again
 * refreshes the same row instead of creating duplicates.
 *
 * Configuration is optional: without SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
 * every call here is a no-op and sign-in keeps working exactly as before.
 *
 * Security notes:
 * - Only the service-role key is used, and only on the server. It is never sent
 *   to the browser or logged.
 * - `password_hash` is the scrypt digest, never the plain password.
 * - Mirroring never blocks or fails a sign-in: errors are logged and swallowed.
 */

export type MirrorAccountRole = 'normal_user' | 'parking_manager' | 'admin';

const TABLE_FOR_ROLE: Record<MirrorAccountRole, 'customers' | 'managers' | 'admins'> = {
  normal_user: 'customers',
  parking_manager: 'managers',
  admin: 'admins',
};

const ALL_TABLES = ['customers', 'managers', 'admins'] as const;

interface SupabaseConfig {
  url: string;
  key: string;
}

function readConfig(): SupabaseConfig | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  return { url, key };
}

export function isSupabaseMirrorEnabled(): boolean {
  return readConfig() !== null;
}

export interface AccountMirrorInput {
  profileId: number;
  email: string;
  username?: string | null;
  fullName: string;
  phone?: string | null;
  role: MirrorAccountRole;
  status?: string | null;
  passwordHash?: string | null;
  createdAt?: Date | null;
  lastLoginAt?: Date | null;
}

function headers(config: SupabaseConfig): Record<string, string> {
  return {
    apikey: config.key,
    Authorization: `Bearer ${config.key}`,
    'Content-Type': 'application/json',
  };
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function usernameFor(input: AccountMirrorInput): string {
  const given = (input.username || '').trim();
  if (given) return given;
  return (input.email.split('@')[0] || '').slice(0, 64);
}

async function deleteFromTable(
  config: SupabaseConfig,
  table: string,
  profileId: number
): Promise<void> {
  await fetch(`${config.url}/rest/v1/${table}?profile_id=eq.${profileId}`, {
    method: 'DELETE',
    headers: headers(config),
  });
}

/**
 * Upsert the account into its role table and remove stale rows from the other
 * two, so a role change never leaves the same person in two tables.
 */
export async function mirrorAccount(
  input: AccountMirrorInput
): Promise<{ ok: boolean; reason?: string }> {
  const config = readConfig();
  if (!config) return { ok: false, reason: 'supabase_not_configured' };

  const table = TABLE_FOR_ROLE[input.role];
  const row = {
    profile_id: input.profileId,
    username: usernameFor(input),
    full_name: input.fullName || '',
    email: input.email,
    phone: input.phone || '',
    password_hash: input.passwordHash ?? null,
    role: input.role,
    status: input.status || 'active',
    created_at: iso(input.createdAt),
    last_login_at: iso(input.lastLoginAt),
    synced_at: new Date().toISOString(),
  };

  try {
    const response = await fetch(`${config.url}/rest/v1/${table}?on_conflict=profile_id`, {
      method: 'POST',
      headers: {
        ...headers(config),
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(row),
    });

    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 200);
      throw new Error(`${table} responded ${response.status}${detail ? `: ${detail}` : ''}`);
    }

    for (const other of ALL_TABLES) {
      if (other === table) continue;
      await deleteFromTable(config, other, input.profileId).catch(() => undefined);
    }

    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[Slotix Supabase] Account mirror failed:', message);
    return { ok: false, reason: message };
  }
}

/** Fire-and-forget wrapper: a Supabase outage must never break sign-in. */
export function mirrorAccountInBackground(input: AccountMirrorInput): void {
  if (!isSupabaseMirrorEnabled()) return;
  void mirrorAccount(input).catch(() => undefined);
}
