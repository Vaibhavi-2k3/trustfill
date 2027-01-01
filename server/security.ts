import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AuthError, ForbiddenError } from './errors.js';

export type UserRole = 'admin' | 'security_lead' | 'sales_engineer' | 'viewer';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  iat: number;
  exp: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
      reqId?: string;
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET || 'dev-trustfill-jwt-secret-change-in-prod';
const JWT_TTL_SEC = Number(process.env.JWT_TTL_SECONDS || 60 * 60 * 24 * 7);
export const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'whsec_trustfill_hmac_2027';

function b64u(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function b64uDecode(input: string): string {
  const pad = input + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(pad.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const derived = crypto.scryptSync(password, parts[1], 64);
  const expected = Buffer.from(parts[2], 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export interface PasswordCheckResult {
  valid: boolean;
  errors: string[];
  checks: {
    minLength: boolean;
    hasUppercase: boolean;
    hasNumber: boolean;
    hasSymbol: boolean;
  };
}

export function validateEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

/**
 * Enforces TrustFill's password policy:
 * - At least 6 characters
 * - At least 1 uppercase letter (A-Z)
 * - At least 1 number (0-9)
 * - At least 1 allowed symbol (@ or _)
 */
export function validatePasswordPolicy(password: string): PasswordCheckResult {
  const checks = {
    minLength: password.length >= 6,
    hasUppercase: /[A-Z]/.test(password),
    hasNumber: /[0-9]/.test(password),
    hasSymbol: /[@_]/.test(password),
  };
  const errors: string[] = [];
  if (!checks.minLength) errors.push('Password must be at least 6 characters long');
  if (!checks.hasUppercase) errors.push('Password must include at least one uppercase letter (A-Z)');
  if (!checks.hasNumber) errors.push('Password must include at least one number (0-9)');
  if (!checks.hasSymbol) errors.push('Password must include at least one symbol: @ or _');
  return { valid: errors.length === 0, errors, checks };
}

export function signJwt(payload: Omit<AuthTokenPayload, 'iat' | 'exp'>): string {
  const header = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64u(JSON.stringify({ ...payload, iat: now, exp: now + JWT_TTL_SEC }));
  const sig = b64u(crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest());
  return `${header}.${body}.${sig}`;
}

export function verifyJwt(token: string): AuthTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError('Malformed token');
  const [h, b, s] = parts;
  const expected = b64u(crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${b}`).digest());
  const aBuf = Buffer.from(s);
  const eBuf = Buffer.from(expected);
  if (aBuf.length !== eBuf.length || !crypto.timingSafeEqual(aBuf, eBuf)) {
    throw new AuthError('Invalid token signature');
  }
  const decoded = JSON.parse(b64uDecode(b)) as AuthTokenPayload;
  if (decoded.exp < Math.floor(Date.now() / 1000)) throw new AuthError('Token expired');
  return decoded;
}

export function signWebhookPayload(rawPayload: string, secret = WEBHOOK_SECRET): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawPayload).digest('hex')}`;
}

export function verifyWebhookSignature(
  rawPayload: string,
  header: string,
  secret = WEBHOOK_SECRET
): boolean {
  if (!header) return false;
  const expected = signWebhookPayload(rawPayload, secret);
  const a = Buffer.from(expected);
  const b = Buffer.from(header.trim());
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) {
    try {
      req.user = verifyJwt(h.slice(7).trim());
    } catch {
      req.user = undefined;
    }
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) {
    next(new AuthError('Missing Bearer token'));
    return;
  }
  try {
    req.user = verifyJwt(h.slice(7).trim());
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRoles(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AuthError('Sign in required for this action'));
      return;
    }
    if (req.user.role !== 'admin' && !roles.includes(req.user.role)) {
      next(
        new ForbiddenError(
          `Role "${req.user.role}" cannot perform this action. Allowed: ${roles.join(', ')}`
        )
      );
      return;
    }
    next();
  };
}
