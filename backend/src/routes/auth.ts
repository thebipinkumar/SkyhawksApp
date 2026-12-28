import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { getDb, row, rows } from '../db/database.js';
import { signToken, authenticate, AuthRequest, disabledAccountMessage, signEmailVerifiedToken, isEmailVerifiedToken, hashVerificationCode } from '../middleware/auth.js';
import { sendPasswordResetEmail, sendNewMemberNotification, sendVerificationCodeEmail } from '../utils/email.js';

const router = Router();

// ── Email verification (OTP) for registration ────────────────────────────────
const CODE_TTL_MS      = 10 * 60 * 1000;
const RESEND_GAP_MS    = 60 * 1000;
const SEND_WINDOW_MS   = 60 * 60 * 1000;
const MAX_SENDS        = 3;      // per email per hour
const MAX_ATTEMPTS     = 5;      // wrong guesses per code
const IP_MAX_SENDS     = 10;     // per IP per hour
const _ipSends = new Map<string, { start: number; n: number }>();

function clientIp(req: Request): string {
  return (String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.ip || 'unknown';
}

async function verificationEnabled(): Promise<boolean> {
  const s = row((await getDb().execute('SELECT email_verification_enabled FROM club_settings WHERE id = 1')).rows[0]);
  return !!s?.email_verification_enabled;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.post('/send-verification', async (req: Request, res: Response) => {
  if (!(await verificationEnabled())) { res.status(400).json({ error: 'Email verification is not enabled' }); return; }
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) { res.status(400).json({ error: 'Please enter a valid email address' }); return; }

  const now = Date.now();
  const ip = clientIp(req);
  const ipRec = _ipSends.get(ip);
  if (ipRec && now - ipRec.start < SEND_WINDOW_MS) {
    if (ipRec.n >= IP_MAX_SENDS) { res.status(429).json({ error: 'Too many requests. Please try again later.' }); return; }
    ipRec.n++;
  } else {
    _ipSends.set(ip, { start: now, n: 1 });
  }

  const db = getDb();
  const existing = row((await db.execute({ sql: 'SELECT * FROM email_verifications WHERE email = ?', args: [email] })).rows[0]);
  let windowStart = now, sendCount = 1;
  if (existing) {
    const wait = Number(existing.last_sent_at) + RESEND_GAP_MS - now;
    if (wait > 0) { res.status(429).json({ error: `Please wait ${Math.ceil(wait / 1000)} seconds before requesting another code`, retry_after: Math.ceil(wait / 1000) }); return; }
    if (now - Number(existing.window_start) < SEND_WINDOW_MS) {
      if (Number(existing.send_count) >= MAX_SENDS) { res.status(429).json({ error: 'Too many codes requested for this email. Please try again in an hour.' }); return; }
      windowStart = Number(existing.window_start);
      sendCount = Number(existing.send_count) + 1;
    }
  }

  const code = String(crypto.randomInt(100000, 1000000));
  await db.execute({
    sql: `INSERT INTO email_verifications (email, code_hash, expires_at, attempts, last_sent_at, window_start, send_count)
          VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0,
            last_sent_at=excluded.last_sent_at, window_start=excluded.window_start, send_count=excluded.send_count`,
    args: [email, hashVerificationCode(email, code), now + CODE_TTL_MS, 0, now, windowStart, sendCount],
  });
  try { await sendVerificationCodeEmail(email, code); }
  catch (err) {
    console.error('Verification email error:', err);
    res.status(502).json({ error: 'Could not send the verification email. Please try again.' }); return;
  }
  // Same answer whether or not the address is already registered
  res.json({ message: 'Verification code sent', expires_in: CODE_TTL_MS / 1000, resend_in: RESEND_GAP_MS / 1000 });
});

router.post('/verify-email', async (req: Request, res: Response) => {
  if (!(await verificationEnabled())) { res.status(400).json({ error: 'Email verification is not enabled' }); return; }
  const email = String(req.body.email || '').trim().toLowerCase();
  const code  = String(req.body.code  || '').trim();
  if (!email || !/^\d{6}$/.test(code)) { res.status(400).json({ error: 'Enter the 6-digit code' }); return; }

  const db = getDb();
  const rec = row((await db.execute({ sql: 'SELECT * FROM email_verifications WHERE email = ?', args: [email] })).rows[0]);
  if (!rec) { res.status(400).json({ error: 'No active code for this email. Please request a new one.', code: 'CODE_EXPIRED' }); return; }
  if (Date.now() > Number(rec.expires_at)) {
    await db.execute({ sql: 'DELETE FROM email_verifications WHERE email = ?', args: [email] });
    res.status(400).json({ error: 'Code expired. Please request a new one.', code: 'CODE_EXPIRED' }); return;
  }

  const given = Buffer.from(hashVerificationCode(email, code), 'hex');
  const want  = Buffer.from(String(rec.code_hash), 'hex');
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    const attempts = Number(rec.attempts) + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await db.execute({ sql: 'DELETE FROM email_verifications WHERE email = ?', args: [email] });
      res.status(400).json({ error: 'Too many incorrect attempts. Please request a new code.', code: 'CODE_EXPIRED' }); return;
    }
    await db.execute({ sql: 'UPDATE email_verifications SET attempts = ? WHERE email = ?', args: [attempts, email] });
    const left = MAX_ATTEMPTS - attempts;
    res.status(400).json({ error: `Incorrect code. ${left} attempt${left !== 1 ? 's' : ''} left.` }); return;
  }

  await db.execute({ sql: 'DELETE FROM email_verifications WHERE email = ?', args: [email] });
  res.json({ verified: true, verification_token: signEmailVerifiedToken(email) });
});

router.post('/register', async (req: Request, res: Response) => {
  const { name, email, password, phone, date_of_birth, jersey_number, jersey_label,
    whites_tshirt_size, whites_lower_size, whites_sleeve,
    colored_tshirt_size, colored_lower_size, colored_sleeve } = req.body;
  if (!name || !email || !password) { res.status(400).json({ error: 'Name, email and password are required' }); return; }
  if (password.length < 6) { res.status(400).json({ error: 'Password must be at least 6 characters' }); return; }
  if (await verificationEnabled() && !isEmailVerifiedToken(req.body.verification_token, String(email).trim().toLowerCase())) {
    res.status(400).json({ error: 'Please verify your email address first', code: 'EMAIL_NOT_VERIFIED' }); return;
  }
  const db = getDb();
  const existing = row((await db.execute({ sql: 'SELECT id FROM users WHERE email = ?', args: [email.toLowerCase()] })).rows[0]);
  if (existing) { res.status(409).json({ error: 'Email already registered' }); return; }
  const hash = bcrypt.hashSync(password, 10);
  await db.execute({
    sql: `INSERT INTO users (name, email, password_hash, role, phone, status,
            date_of_birth, jersey_number, jersey_label,
            whites_tshirt_size, whites_lower_size, whites_sleeve,
            colored_tshirt_size, colored_lower_size, colored_sleeve)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [name, email.toLowerCase(), hash, 'player', phone||null, 'pending',
           date_of_birth||null, jersey_number||null, jersey_label||null,
           whites_tshirt_size||null, whites_lower_size||null, whites_sleeve||null,
           colored_tshirt_size||null, colored_lower_size||null, colored_sleeve||null],
  });
  res.status(201).json({ pending: true, message: 'Registration submitted! A manager or admin will review your request. You will be able to log in once approved.' });

  // Notify all active admins and managers — non-blocking so registration is never delayed
  (async () => {
    try {
      const adminRes = await db.execute({
        sql: `SELECT DISTINCT u.email FROM users u
              JOIN user_roles ur ON ur.user_id = u.id
              WHERE u.status = 'active'
                AND ur.role IN ('admin', 'manager')
                AND u.email IS NOT NULL`,
        args: [],
      });
      const adminEmails = rows(adminRes.rows).map((r: any) => r.email as string).filter(Boolean);
      await sendNewMemberNotification(adminEmails, { name, email: email.toLowerCase(), phone: phone || null });
    } catch (err) { console.error('New member notification error:', err); }
  })();
});

router.post('/login', async (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) { res.status(400).json({ error: 'Email and password are required' }); return; }
  const db = getDb();
  const user = row((await db.execute({ sql: 'SELECT * FROM users WHERE email = ?', args: [email.toLowerCase()] })).rows[0]);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) { res.status(401).json({ error: 'Invalid email or password' }); return; }
  if (user.status === 'pending') { res.status(403).json({ error: 'Your account is awaiting approval from a manager or admin.' }); return; }
  if (user.status === 'disabled') { res.status(403).json({ error: await disabledAccountMessage(), code: 'ACCOUNT_DISABLED' }); return; }
  if (user.status === 'rejected') { res.status(403).json({ error: 'Your registration was not approved. Please contact the club admin.' }); return; }

  // Fetch all roles for this user
  const roleRows = await db.execute({ sql: 'SELECT role FROM user_roles WHERE user_id = ?', args: [user.id] });
  const userRoles = rows(roleRows.rows).map(r => r.role as string);
  // Fall back to legacy role column if user_roles is empty
  const roles = userRoles.length > 0 ? userRoles : [user.role];

  const token = signToken({ id: user.id, email: user.email, roles, name: user.name });

  // Record last login — non-blocking; a failure must not prevent the login response
  try {
    await db.execute({ sql: 'UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?', args: [user.id] });
  } catch (err) { console.error('Failed to update last_login:', err); }

  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role, roles, avatar_url: user.avatar_url ?? null, membership_end: user.membership_end ?? null } });
});

router.get('/me', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const user = row((await db.execute({ sql: 'SELECT id, name, email, role, phone, bio, avatar_url, batting_style, bowling_style, created_at, membership_start, membership_end, last_login FROM users WHERE id = ?', args: [req.user!.id] })).rows[0]);
  const roleRows = await db.execute({ sql: 'SELECT role FROM user_roles WHERE user_id = ?', args: [req.user!.id] });
  const roles = rows(roleRows.rows).map(r => r.role as string);
  res.json({ ...user, roles: roles.length > 0 ? roles : [user.role] });
});

router.post('/forgot-password', async (req: Request, res: Response) => {
  const { email } = req.body;
  if (!email) { res.status(400).json({ error: 'Email is required' }); return; }
  const db = getDb();
  const user = row((await db.execute({ sql: `SELECT id, name, email, status FROM users WHERE email = ?`, args: [email.toLowerCase()] })).rows[0]);
  // Always respond OK to avoid user enumeration
  if (!user || user.status !== 'active') { res.json({ message: 'If that email is registered, a reset link has been sent.' }); return; }

  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hour
  await db.execute({ sql: `UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?`, args: [token, expires, user.id] });

  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
  await sendPasswordResetEmail(user.email, user.name, `${frontendUrl}/reset-password?token=${token}`);
  res.json({ message: 'If that email is registered, a reset link has been sent.' });
});

router.post('/reset-password', async (req: Request, res: Response) => {
  const { token, password } = req.body;
  if (!token || !password) { res.status(400).json({ error: 'Token and new password are required' }); return; }
  if (password.length < 6) { res.status(400).json({ error: 'Password must be at least 6 characters' }); return; }
  const db = getDb();
  const user = row((await db.execute({ sql: `SELECT id, reset_token_expires FROM users WHERE reset_token = ?`, args: [token] })).rows[0]);
  if (!user) { res.status(400).json({ error: 'Invalid or expired reset link' }); return; }
  if (new Date(user.reset_token_expires) < new Date()) { res.status(400).json({ error: 'Reset link has expired. Please request a new one.' }); return; }

  const hash = bcrypt.hashSync(password, 10);
  await db.execute({ sql: `UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires = NULL WHERE id = ?`, args: [hash, user.id] });
  res.json({ message: 'Password reset successfully. You can now log in.' });
});

export default router;
