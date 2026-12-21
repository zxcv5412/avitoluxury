import { NextResponse } from 'next/server';
import { verifyAdminToken } from './server-auth';

/**
 * Reads the admin JWT from the Authorization header ("Bearer <token>")
 * or, failing that, from the admin_token cookie that the admin panel sets
 * on login. Returns true only when the token verifies and carries role=admin.
 */
export async function isAdminRequest(request: Request): Promise<boolean> {
  const authHeader = request.headers.get('authorization') || '';
  let token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!token || token === 'null' || token === 'undefined') {
    const cookieHeader = request.headers.get('cookie') || '';
    const match = cookieHeader.match(/(?:^|;\s*)admin_token=([^;]+)/);
    token = match ? decodeURIComponent(match[1]) : '';
  }

  if (!token) return false;
  return verifyAdminToken(token);
}

/**
 * Returns a 401 response when the request is not from a verified admin,
 * or null when the caller may continue.
 *
 *   const denied = await requireAdmin(request);
 *   if (denied) return denied;
 */
export async function requireAdmin(request: Request): Promise<NextResponse | null> {
  if (await isAdminRequest(request)) return null;
  return NextResponse.json(
    { success: false, error: 'Admin authentication required' },
    { status: 401 }
  );
}
