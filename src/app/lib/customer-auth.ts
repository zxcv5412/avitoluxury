import { decrypt } from './server-auth';

/**
 * Returns the signed-in customer's ID, or null when nobody is signed in.
 *
 * The ID is read only from the `token` cookie, a JWT signed with JWT_SECRET.
 * The `userData` cookie is plain text that anyone can edit in their browser:
 * pages may use it to show a name, but the server must never trust it.
 */
export async function getCustomerId(request: Request): Promise<string | null> {
  const cookieHeader = request.headers.get('cookie') || '';
  const match = cookieHeader.match(/(?:^|;\s*)token=([^;]+)/);
  if (!match) return null;

  const payload = await decrypt(match[1]);
  return typeof payload?.userId === 'string' ? payload.userId : null;
}
