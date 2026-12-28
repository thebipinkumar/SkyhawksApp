import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { getDb, row } from '../db/database.js';

const JWT_SECRET = process.env.JWT_SECRET || 'skyhawks-secret-key-2024';

export interface AuthRequest extends Request {
  user?: { id: number; email: string; roles: string[]; name: string };
}

export async function disabledAccountMessage(): Promise<string> {
  let contact = 'the club official email';
  try {
    const s = row((await getDb().execute('SELECT contact_email FROM club_settings WHERE id = 1')).rows[0]);
    if (s?.contact_email) contact = s.contact_email as string;
  } catch { /* fall back to generic text */ }
  return `Your account has been disabled and you cannot log in. To request re-enabling, please send an email to ${contact}.`;
}

export async function authenticate(req: AuthRequest, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) { res.status(401).json({ error: 'Authentication required' }); return; }
  try {
    const payload = jwt.verify(token, JWT_SECRET) as any;
    // A disabled account must lose access immediately, not when its token expires
    const account = row((await getDb().execute({ sql: 'SELECT status FROM users WHERE id = ?', args: [payload.id] })).rows[0]);
    if (!account) { res.status(401).json({ error: 'Invalid or expired token' }); return; }
    if (account.status === 'disabled') {
      res.status(403).json({ error: await disabledAccountMessage(), code: 'ACCOUNT_DISABLED' }); return;
    }
    // Support both old tokens (role: string) and new tokens (roles: string[])
    req.user = {
      id: payload.id,
      email: payload.email,
      name: payload.name,
      roles: Array.isArray(payload.roles) ? payload.roles : [payload.role].filter(Boolean),
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function authorize(...roles: string[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !req.user.roles.some(r => roles.includes(r))) {
      res.status(403).json({ error: 'Insufficient permissions' }); return;
    }
    next();
  };
}

export function signEmailVerifiedToken(email: string) {
  return jwt.sign({ email, purpose: 'email_verified' }, JWT_SECRET, { expiresIn: '30m' });
}

export function isEmailVerifiedToken(token: unknown, email: string): boolean {
  if (typeof token !== 'string') return false;
  try {
    const p = jwt.verify(token, JWT_SECRET) as any;
    return p.purpose === 'email_verified' && p.email === email;
  } catch { return false; }
}

export function hashVerificationCode(email: string, code: string) {
  return crypto.createHmac('sha256', JWT_SECRET).update(`${email}:${code}`).digest('hex');
}

export function signToken(payload: { id: number; email: string; roles: string[]; name: string }) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '24h' });
}
