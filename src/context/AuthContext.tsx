import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import {
  ApiError,
  apiRequest,
  getRolePreviewHeader,
  setAuthSessionHandlers,
  setAuthTokenProvider,
  setRolePreviewHeader,
} from '../services/api';
import { AppRole, AssignedLocationSummary, AuthMeResponse, UserProfile } from '../types/slotix';

/** The account types offered on the sign-in page. */
export type AccountType = 'customer' | 'manager' | 'admin';

export interface RegisterInput {
  fullName: string;
  /** Optional handle mirrored to Supabase; falls back to the email local part. */
  username?: string;
  email: string;
  password: string;
  phone?: string;
  accountType?: AccountType;
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  effectiveRole: AppRole;
  assignedLocations: AssignedLocationSummary[];
  loading: boolean;
  authError: string | null;
  /** True when the server accepts email + password sign-in without Firebase. */
  localAuthEnabled: boolean;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string, accountType?: AccountType) => Promise<void>;
  registerWithEmail: (input: RegisterInput) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<boolean>;
  switchAdminRolePreview: (role: AppRole) => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Local password sessions live here so a reload keeps the user signed in. */
const LOCAL_SESSION_STORAGE_KEY = 'slotix.localSessionToken';

function readStoredLocalSessionToken(): string | null {
  try {
    return window.localStorage.getItem(LOCAL_SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Firebase auth failure carrying its machine-readable code to the UI. */
export type AuthFlowError = Error & { firebaseCode?: string };

function toAuthFlowError(err: unknown): AuthFlowError {
  const error = new Error(formatFirebaseAuthError(err)) as AuthFlowError;
  const code = (err as { code?: string })?.code;
  if (typeof code === 'string' && code) error.firebaseCode = code;
  return error;
}

function formatFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email address or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/operation-not-allowed':
      return 'Email & password sign-in is switched off for this Firebase project. Use Continue with Google below, or enable the Email/Password provider under Firebase Console → Authentication → Sign-in method.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for sign-in in this Firebase project. Add localhost under Firebase Console → Authentication → Settings → Authorized domains (ports are ignored), then try again.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in popup was closed before completing authentication.';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by the browser. Allow popups for this site and try again.';
    case 'auth/cancelled-popup-request':
      return 'A sign-in popup is already open. Finish it, then try again.';
    case 'auth/network-request-failed':
      return 'Could not reach Firebase. Check your internet connection and try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a minute and try again.';
    case 'auth/invalid-api-key':
    case 'auth/api-key-not-valid':
      return 'The Firebase API key in firebase-applet-config.json was rejected. Check the project configuration.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [effectiveRole, setEffectiveRole] = useState<AppRole>('normal_user');
  const [assignedLocations, setAssignedLocations] = useState<AssignedLocationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [localAuthEnabled, setLocalAuthEnabled] = useState(false);
  const currentUserRef = useRef<User | null>(null);
  const registeringRef = useRef(false);
  const localTokenRef = useRef<string | null>(readStoredLocalSessionToken());

  const setLocalSessionToken = useCallback((token: string | null) => {
    localTokenRef.current = token;
    try {
      if (token) window.localStorage.setItem(LOCAL_SESSION_STORAGE_KEY, token);
      else window.localStorage.removeItem(LOCAL_SESSION_STORAGE_KEY);
    } catch {
      // Storage unavailable (private mode); the in-memory token still works.
    }
  }, []);

  const clearAuthorizedState = useCallback(() => {
    setRolePreviewHeader(null);
    setLocalSessionToken(null);
    setProfile(null);
    setEffectiveRole('normal_user');
    setAssignedLocations([]);
  }, [setLocalSessionToken]);

  const fetchServerProfile = useCallback(async (): Promise<boolean> => {
    try {
      const data = await apiRequest<AuthMeResponse>('/api/me');
      setProfile(data.profile);
      setEffectiveRole(data.effectiveRole);
      setAssignedLocations(data.assignedLocations);
      setAuthError(null);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to sync account profile.';
      setAuthError(message);

      // Clear sensitive role/profile state and sign out on expired/revoked (401) or suspended (403) sessions
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearAuthorizedState();
        if (currentUserRef.current) {
          void signOut(auth).catch(() => undefined);
        }
      }
      return false;
    }
  }, [clearAuthorizedState]);

  useEffect(() => {
    setAuthTokenProvider(async () => {
      const user = currentUserRef.current;
      if (user) return user.getIdToken();
      return localTokenRef.current;
    });

    setAuthSessionHandlers({
      forceRefreshToken: async () => {
        const user = currentUserRef.current;
        if (user) return user.getIdToken(true);
        // Local tokens are not refreshable; requireAuth re-validates them.
        return localTokenRef.current;
      },
      onSessionExpired: (message: string) => {
        clearAuthorizedState();
        setAuthError(message || 'Your session has expired. Please sign in again.');
        if (currentUserRef.current) {
          void signOut(auth).catch(() => undefined);
        }
      },
    });

    const unsubscribe = onIdTokenChanged(auth, async (user) => {
      currentUserRef.current = user;
      setFirebaseUser(user);

      if (!user) {
        // A local password session has no Firebase user; keep it alive.
        if (localTokenRef.current) {
          setLoading(true);
          await fetchServerProfile();
          setLoading(false);
          return;
        }
        clearAuthorizedState();
        setLoading(false);
        return;
      }

      // registerWithEmail coordinates initial displayName + /api/me sync atomically
      if (registeringRef.current) {
        return;
      }

      setLoading(true);
      await fetchServerProfile();
      setLoading(false);
    });

    return () => {
      unsubscribe();
      setAuthTokenProvider(null);
      setAuthSessionHandlers({ forceRefreshToken: null, onSessionExpired: null });
    };
  }, [fetchServerProfile, clearAuthorizedState, setLocalSessionToken]);

  // Ask the server whether password sign-in is available (it is opt-in).
  useEffect(() => {
    void apiRequest<{ enabled?: boolean }>('/api/auth/local/status', { auth: false })
      .then((result) => setLocalAuthEnabled(Boolean(result?.enabled)))
      .catch(() => setLocalAuthEnabled(false));
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
      throw toAuthFlowError(err);
    }
  }, []);

  const signInWithEmail = useCallback(
    async (email: string, password: string, accountType?: AccountType) => {
      setAuthError(null);
      const normalizedEmail = email.trim().toLowerCase();
      try {
        if (localAuthEnabled) {
          const result = await apiRequest<{ token: string }>('/api/auth/local/login', {
            method: 'POST',
            auth: false,
            body: { email: normalizedEmail, password, accountType },
          });
          setLocalSessionToken(result.token);
          const ok = await fetchServerProfile();
          if (!ok) {
            throw new Error('Signed in, but your profile could not be loaded. Please retry.');
          }
          return;
        }
        await signInWithEmailAndPassword(auth, normalizedEmail, password);
      } catch (err) {
        setAuthError(formatFirebaseAuthError(err));
        throw toAuthFlowError(err);
      }
    },
    [localAuthEnabled, fetchServerProfile, setLocalSessionToken]
  );

  const registerWithEmail = useCallback(
    async (input: RegisterInput) => {
      setAuthError(null);

      if (localAuthEnabled) {
        try {
          const result = await apiRequest<{ token: string }>('/api/auth/local/register', {
            method: 'POST',
            auth: false,
            body: {
              fullName: input.fullName.trim(),
              username: input.username?.trim() || '',
              email: input.email.trim().toLowerCase(),
              password: input.password,
              phone: input.phone?.trim() || '',
              accountType: input.accountType,
            },
          });
          setLocalSessionToken(result.token);
          const ok = await fetchServerProfile();
          if (!ok) {
            throw new Error(
              'Account created, but your profile could not be loaded. Please sign in instead.'
            );
          }
          return;
        } catch (err) {
          setAuthError(formatFirebaseAuthError(err));
          throw toAuthFlowError(err);
        }
      }

      registeringRef.current = true;
      try {
        const cred = await createUserWithEmailAndPassword(
          auth,
          input.email.trim(),
          input.password
        );
        currentUserRef.current = cred.user;
        if (input.fullName.trim()) {
          await updateProfile(cred.user, { displayName: input.fullName.trim() });
          await cred.user.getIdToken(true);
        }
        if (input.phone?.trim() || input.fullName.trim()) {
          try {
            await apiRequest('/api/me', {
              method: 'PATCH',
              body: {
                fullName: input.fullName.trim(),
                phone: input.phone?.trim() || '',
              },
            });
          } catch {
            // Fall through to authoritative GET /api/me sync below
          }
        }
        await fetchServerProfile();
      } catch (err) {
        setAuthError(formatFirebaseAuthError(err));
        throw toAuthFlowError(err);
      } finally {
        registeringRef.current = false;
        setLoading(false);
      }
    },
    [fetchServerProfile, localAuthEnabled, setLocalSessionToken]
  );

  const logout = useCallback(async () => {
    setAuthError(null);
    clearAuthorizedState();
    await signOut(auth);
  }, [clearAuthorizedState]);

  const switchAdminRolePreview = useCallback(
    async (role: AppRole): Promise<boolean> => {
      // Frontend role check is purely UX; backend middleware re-verifies DB admin role on every request
      if (profile?.role !== 'admin') return false;
      const previousPreview = getRolePreviewHeader();
      setRolePreviewHeader(role);
      const ok = await fetchServerProfile();
      if (!ok) {
        setRolePreviewHeader(previousPreview);
      }
      return ok;
    },
    [profile?.role, fetchServerProfile]
  );

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        effectiveRole,
        assignedLocations,
        loading,
        authError,
        localAuthEnabled,
        signInWithGoogle,
        signInWithEmail,
        registerWithEmail,
        logout,
        refreshProfile: fetchServerProfile,
        switchAdminRolePreview,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
