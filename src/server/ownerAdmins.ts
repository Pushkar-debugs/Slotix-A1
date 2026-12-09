/**
 * Emails that are provisioned as platform admins the first time they sign in,
 * whichever sign-in method they use (Firebase/Google or a local account).
 * Extend with the ADMIN_EMAILS environment variable (comma separated).
 */
const DEFAULT_OWNER_ADMIN_EMAILS = ['hvjadhav19@gmail.com'];

export function getOwnerAdminEmails(): Set<string> {
  const configured = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_OWNER_ADMIN_EMAILS, ...configured]);
}

export function isOwnerAdminEmail(email: string): boolean {
  return getOwnerAdminEmails().has(email.trim().toLowerCase());
}
