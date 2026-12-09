import { AppRole } from '../types/slotix';

let tokenProvider: (() => Promise<string | null>) | null = null;
let forceRefreshTokenProvider: (() => Promise<string | null>) | null = null;
let unauthorizedSessionHandler: ((message: string) => void) | null = null;
let rolePreviewHeader: AppRole | null = null;

export function setAuthTokenProvider(fn: (() => Promise<string | null>) | null) {
  tokenProvider = fn;
}

export function setAuthSessionHandlers(handlers: {
  forceRefreshToken: (() => Promise<string | null>) | null;
  onSessionExpired: ((message: string) => void) | null;
}) {
  forceRefreshTokenProvider = handlers.forceRefreshToken;
  unauthorizedSessionHandler = handlers.onSessionExpired;
}

export function setRolePreviewHeader(role: AppRole | null) {
  rolePreviewHeader = role;
}

export function getRolePreviewHeader(): AppRole | null {
  return rolePreviewHeader;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function performFetch(
  path: string,
  method: string,
  body: unknown,
  auth: boolean,
  forceRefresh: boolean
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (auth) {
    const token = forceRefresh && forceRefreshTokenProvider
      ? await forceRefreshTokenProvider()
      : tokenProvider
        ? await tokenProvider()
        : null;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  if (rolePreviewHeader) {
    headers['x-slotix-role-view'] = rolePreviewHeader;
  }

  return fetch(path, {
    method,
    headers,
    // Keep the same-origin session cookie so an initial request never races
    // session hydration and fails with a bare 401.
    credentials: 'include',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

/**
 * Auth + role-preview headers for requests made outside `apiRequest`, such as the
 * HLS player loading playlists and segments from the stream proxy.
 */
export async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const token = tokenProvider ? await tokenProvider() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (rolePreviewHeader) headers['x-slotix-role-view'] = rolePreviewHeader;
  return headers;
}

/**
 * Fetches an authenticated binary resource (camera snapshot) as a Blob.
 * Returns null for any non-image or failed response so callers can render an
 * honest placeholder instead of a broken image.
 */
export async function apiBlob(path: string): Promise<Blob | null> {
  const res = await performFetch(path, 'GET', undefined, true, false);
  if (!res.ok) return null;
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.startsWith('image/')) return null;
  return res.blob();
}

/**
 * Fetches an image/binary resource and keeps the server's reason on failure.
 * Used by live camera frames so the UI can show "401 Unauthorized — enter the
 * camera sign-in" instead of a generic message.
 */
export async function apiBlobWithError(
  path: string
): Promise<{ blob: Blob } | { error: string }> {
  const res = await performFetch(path, 'GET', undefined, true, false);
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (contentType.includes('application/json')) {
      const data = await res.json().catch(() => null);
      const message = data && typeof data.error === 'string' ? data.error : '';
      if (message) return { error: message };
    }
    return { error: `The server could not capture a frame (HTTP ${res.status}).` };
  }
  if (!contentType.startsWith('image/')) {
    return { error: 'The server did not return an image frame from this camera.' };
  }
  return { blob: await res.blob() };
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    auth?: boolean;
  } = {}
): Promise<T> {
  const { method = 'GET', body, auth = true } = options;

  let res = await performFetch(path, method, body, auth, false);

  // If an authenticated request receives 401 (e.g., clock skew or just-expired ID token),
  // force-refresh the Firebase ID token once before treating the session as expired.
  if (res.status === 401 && auth && forceRefreshTokenProvider) {
    try {
      const refreshedToken = await forceRefreshTokenProvider();
      if (refreshedToken) {
        res = await performFetch(path, method, body, auth, true);
      }
    } catch {
      // Force refresh failed; fall through to standard 401 handling below
    }
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      `Request failed (${res.status})`;

    if (res.status === 401 && auth && unauthorizedSessionHandler && path !== '/api/me') {
      unauthorizedSessionHandler(message);
    }

    throw new ApiError(message, res.status);
  }

  return data as T;
}
