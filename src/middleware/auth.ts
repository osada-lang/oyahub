import * as crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

const COOKIE_NAME = 'oyahub_admin_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24時間

function getSigningSecret(): string {
  return process.env.SESSION_SECRET || process.env.CRON_SECRET || process.env.ADMIN_PASSWORD || 'oyahub-fallback-secret';
}

export function getAdminId(): string {
  return process.env.ADMIN_ID || '';
}

export function getAdminPassword(): string {
  return process.env.ADMIN_PASSWORD || '';
}

function safeCompare(aStr: string, bStr: string): boolean {
  if (!aStr || !bStr) return false;
  const a = Buffer.from(aStr, 'utf8');
  const b = Buffer.from(bStr, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const key = part.slice(0, idx).trim();
      const val = decodeURIComponent(part.slice(idx + 1).trim());
      cookies[key] = val;
    }
  });
  return cookies;
}

export function createSessionToken(adminId: string): string {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = `${adminId}:${expiresAt}`;
  const signature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('hex');
  return `${payload}.${signature}`;
}

export function verifySessionToken(token: string | undefined): { valid: boolean; adminId?: string } {
  if (!token) return { valid: false };
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx === -1) return { valid: false };

  const payload = token.slice(0, dotIdx);
  const signature = token.slice(dotIdx + 1);
  const colonIdx = payload.lastIndexOf(':');
  if (colonIdx === -1) return { valid: false };

  const adminId = payload.slice(0, colonIdx);
  const expiresStr = payload.slice(colonIdx + 1);
  if (!adminId || !expiresStr) return { valid: false };

  const expiresAt = parseInt(expiresStr, 10);
  if (isNaN(expiresAt) || Date.now() > expiresAt) return { valid: false };

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('hex');

  try {
    const isSigMatch = crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expectedSig, 'hex')
    );
    if (!isSigMatch) return { valid: false };
    return { valid: true, adminId };
  } catch {
    return { valid: false };
  }
}

export function verifyAdminCredentials(inputId: string, inputPassword: string): boolean {
  const expectedId = getAdminId();
  const expectedPassword = getAdminPassword();
  if (!expectedId || !expectedPassword) return false;

  const idMatch = safeCompare(inputId.trim(), expectedId.trim());
  const pwMatch = safeCompare(inputPassword, expectedPassword);
  return idMatch && pwMatch;
}

export function setAdminSessionCookie(req: Request, res: Response, adminId: string) {
  const token = createSessionToken(adminId);
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearAdminSessionCookie(res: Response) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

export function getAuthenticatedAdmin(req: Request): { authenticated: boolean; adminId?: string } {
  const cookies = parseCookies(req.headers.cookie);
  const res = verifySessionToken(cookies[COOKIE_NAME]);
  return { authenticated: res.valid, adminId: res.adminId };
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction) {
  if (!getAdminId() || !getAdminPassword()) {
    return res.status(503).json({
      error: 'サーバー側に ADMIN_ID / ADMIN_PASSWORD が設定されていないため、管理APIはロックされています。',
    });
  }

  const auth = getAuthenticatedAdmin(req);
  if (!auth.authenticated) {
    return res.status(401).json({ error: '認証が必要です。ログインしてください。' });
  }

  next();
}
