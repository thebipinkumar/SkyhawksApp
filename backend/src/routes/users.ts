import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { getDb, rows, row } from '../db/database.js';
import { authenticate, authorize, AuthRequest } from '../middleware/auth.js';
import { sendWelcomeEmail } from '../utils/email.js';
import { uploadImage, deleteImage } from '../db/cloudinary.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_r, f, cb) => (/^image\//.test(f.mimetype) ? cb(null, true) : cb(new Error('Images only'))),
});

const PROFILE_COLS = `id, name, email, role, phone, bio, avatar_url, batting_style, bowling_style, created_at,
  date_of_birth, jersey_number, jersey_label,
  whites_tshirt_size, whites_lower_size, whites_sleeve,
  colored_tshirt_size, colored_lower_size, colored_sleeve,
  membership_start, membership_end, last_login`;

const VALID_ROLES = ['player', 'manager', 'selector', 'admin', 'account_manager'];
const router = Router();

// Active members list — includes their roles array
router.get('/', authenticate, async (_req: AuthRequest, res: Response) => {
  const db = getDb();
  const usersResult = await db.execute(`SELECT id, name, email, role, phone, avatar_url, created_at, membership_start, membership_end, last_login FROM users WHERE status = 'active' ORDER BY name`);
  const userList = rows(usersResult.rows);

  // Fetch roles for all users in one query
  const rolesResult = await db.execute(`SELECT user_id, role FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE status = 'active')`);
  const rolesMap: Record<number, string[]> = {};
  for (const r of rows(rolesResult.rows)) {
    if (!rolesMap[r.user_id]) rolesMap[r.user_id] = [];
    rolesMap[r.user_id].push(r.role);
  }

  res.json(userList.map(u => ({
    ...u,
    roles: rolesMap[u.id]?.length ? rolesMap[u.id] : [u.role],
  })));
});

// Disabled accounts list (admin only)
router.get('/disabled', authenticate, authorize('admin'), async (_req: AuthRequest, res: Response) => {
  const result = await getDb().execute(`SELECT id, name, email, role, phone, avatar_url, created_at, last_login FROM users WHERE status = 'disabled' ORDER BY name`);
  res.json(rows(result.rows));
});

// Disable an account (admin only) — blocks login and removes the member from every list and mailing
router.patch('/:id/disable', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  if (Number(req.params.id) === req.user!.id) { res.status(400).json({ error: 'You cannot disable your own account' }); return; }
  const db = getDb();
  const user = row((await db.execute({ sql: 'SELECT id, status FROM users WHERE id = ?', args: [req.params.id] })).rows[0]);
  if (!user) { res.status(404).json({ error: 'User not found' }); return; }
  if (user.status !== 'active') { res.status(400).json({ error: 'Only active accounts can be disabled' }); return; }
  await db.execute({ sql: `UPDATE users SET status = 'disabled' WHERE id = ?`, args: [req.params.id] });
  res.json({ message: 'Account disabled' });
});

// Re-enable a disabled account (admin only)
router.patch('/:id/enable', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const user = row((await db.execute({ sql: 'SELECT id, status FROM users WHERE id = ?', args: [req.params.id] })).rows[0]);
  if (!user) { res.status(404).json({ error: 'User not found' }); return; }
  if (user.status !== 'disabled') { res.status(400).json({ error: 'Account is not disabled' }); return; }
  await db.execute({ sql: `UPDATE users SET status = 'active' WHERE id = ?`, args: [req.params.id] });
  res.json({ message: 'Account enabled' });
});

// Pending registrations (manager/admin)
router.get('/pending', authenticate, authorize('manager', 'admin'), async (_req: AuthRequest, res: Response) => {
  const result = await getDb().execute(`SELECT id, name, email, phone, created_at FROM users WHERE status = 'pending' ORDER BY created_at ASC`);
  res.json(rows(result.rows));
});

// Approve a registration — sets status active and assigns 'player' role
router.patch('/:id/approve', authenticate, authorize('manager', 'admin'), async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const user = row((await db.execute({ sql: 'SELECT id, name, email, status, role FROM users WHERE id = ?', args: [req.params.id] })).rows[0]);
  if (!user) { res.status(404).json({ error: 'User not found' }); return; }
  if (user.status !== 'pending') { res.status(400).json({ error: 'User is not pending approval' }); return; }
  await db.execute({
    sql: `UPDATE users SET status='active', membership_start=DATE('now'), membership_end=DATE('now', '+1 year') WHERE id=?`,
    args: [req.params.id],
  });
  // Add default 'player' role to user_roles
  await db.execute({ sql: 'INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?,?)', args: [req.params.id, 'player'] });

  // Send welcome email (non-blocking — don't let email failure break approval)
  try {
    const year = new Date().getFullYear();
    const [feeRes, settingsRes] = await Promise.all([
      db.execute({ sql: `SELECT amount, currency FROM membership_fees WHERE year = ?`, args: [year] }),
      db.execute({ sql: `SELECT contact_email FROM club_settings WHERE id=1`, args: [] }),
    ]);
    const feeRow = row(feeRes.rows[0]);
    const clubCc = (row(settingsRes.rows[0])?.contact_email as string | undefined);
    sendWelcomeEmail(user.email, user.name, year, feeRow?.amount ?? null, feeRow?.currency ?? 'SGD', clubCc).catch(console.error);
  } catch { /* non-critical */ }

  res.json({ message: 'User approved' });
});

// Reject a registration
router.patch('/:id/reject', authenticate, authorize('manager', 'admin'), async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const user = row((await db.execute({ sql: 'SELECT id, status FROM users WHERE id = ?', args: [req.params.id] })).rows[0]);
  if (!user) { res.status(404).json({ error: 'User not found' }); return; }
  if (user.status !== 'pending') { res.status(400).json({ error: 'User is not pending approval' }); return; }
  await db.execute({ sql: `UPDATE users SET status = 'rejected' WHERE id = ?`, args: [req.params.id] });
  res.json({ message: 'User rejected' });
});

// Add a role to a user (admin only)
router.post('/:id/roles/:role', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const { id, role } = req.params;
  if (!VALID_ROLES.includes(role)) { res.status(400).json({ error: 'Invalid role' }); return; }
  if (!(await getDb().execute({ sql: 'SELECT id FROM users WHERE id = ?', args: [id] })).rows[0]) {
    res.status(404).json({ error: 'User not found' }); return;
  }
  await getDb().execute({ sql: 'INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?,?)', args: [id, role] });
  res.json({ message: 'Role added' });
});

// Remove a role from a user (admin only)
router.delete('/:id/roles/:role', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const { id, role } = req.params;
  // Prevent removing the last role
  const remaining = (await getDb().execute({ sql: 'SELECT COUNT(*) as n FROM user_roles WHERE user_id = ?', args: [id] })).rows[0];
  if (Number(remaining[0]) <= 1) { res.status(400).json({ error: 'Cannot remove the last role from a user' }); return; }
  await getDb().execute({ sql: 'DELETE FROM user_roles WHERE user_id = ? AND role = ?', args: [id, role] });
  res.json({ message: 'Role removed' });
});

// Admin update membership expiry date
router.patch('/:id/membership-expiry', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const { membership_end } = req.body;
  if (!membership_end) { res.status(400).json({ error: 'membership_end is required' }); return; }
  await getDb().execute({ sql: `UPDATE users SET membership_end=? WHERE id=?`, args: [membership_end, req.params.id] });
  res.json({ message: 'Membership expiry updated' });
});

// Admin view any member's full profile
router.get('/:id/profile', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const user = row((await db.execute({ sql: `SELECT ${PROFILE_COLS} FROM users WHERE id=?`, args: [req.params.id] })).rows[0]);
  if (!user) { res.status(404).json({ error: 'User not found' }); return; }
  const roleRows = await db.execute({ sql: 'SELECT role FROM user_roles WHERE user_id=?', args: [req.params.id] });
  const roles = rows(roleRows.rows).map((r: any) => r.role as string);
  res.json({ ...user, roles: roles.length > 0 ? roles : [user.role] });
});

// Admin edit any member's profile
router.put('/:id/profile', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const { name, phone, bio, batting_style, bowling_style,
    date_of_birth, jersey_number, jersey_label,
    whites_tshirt_size, whites_lower_size, whites_sleeve,
    colored_tshirt_size, colored_lower_size, colored_sleeve,
    membership_end } = req.body;
  if (!name?.trim()) { res.status(400).json({ error: 'Name is required' }); return; }
  const db = getDb();
  if (!(await db.execute({ sql: 'SELECT id FROM users WHERE id=?', args: [req.params.id] })).rows[0]) {
    res.status(404).json({ error: 'User not found' }); return;
  }

  // Jersey number uniqueness check
  if (jersey_number) {
    const conflict = (await db.execute({
      sql: `SELECT name FROM users WHERE jersey_number = ? AND status = 'active' AND id != ?
            UNION ALL SELECT name FROM merchandise_extras WHERE jersey_number = ?`,
      args: [jersey_number, req.params.id, jersey_number],
    })).rows[0];
    if (conflict) {
      const taken = Object.fromEntries(Object.entries(conflict));
      res.status(409).json({ error: `Jersey number ${jersey_number} is already assigned to ${taken.name}` }); return;
    }
  }

  await db.execute({
    sql: `UPDATE users SET name=?,phone=?,bio=?,batting_style=?,bowling_style=?,
          date_of_birth=?,jersey_number=?,jersey_label=?,
          whites_tshirt_size=?,whites_lower_size=?,whites_sleeve=?,
          colored_tshirt_size=?,colored_lower_size=?,colored_sleeve=?,
          membership_end=?
          WHERE id=?`,
    args: [name.trim(), phone||null, bio||null, batting_style||null, bowling_style||null,
           date_of_birth||null, jersey_number||null, jersey_label||null,
           whites_tshirt_size||null, whites_lower_size||null, whites_sleeve||null,
           colored_tshirt_size||null, colored_lower_size||null, colored_sleeve||null,
           membership_end||null, req.params.id],
  });
  const updated = row((await db.execute({ sql: `SELECT ${PROFILE_COLS} FROM users WHERE id=?`, args: [req.params.id] })).rows[0]);
  res.json(updated);
});

// Admin reset a member's password
router.post('/:id/reset-password', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const { password } = req.body;
  if (!password || password.length < 6) { res.status(400).json({ error: 'Password must be at least 6 characters' }); return; }
  const hash = bcrypt.hashSync(password, 10);
  await getDb().execute({ sql: `UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires = NULL WHERE id = ?`, args: [hash, req.params.id] });
  res.json({ message: 'Password updated' });
});

// Admin upload / replace avatar for any member
router.post('/:id/avatar', authenticate, authorize('admin'), (req: AuthRequest, res: Response) => {
  upload.single('avatar')(req as any, res as any, async (err: any) => {
    if (err) { res.status(400).json({ error: err.message }); return; }
    const file = (req as any).file as Express.Multer.File | undefined;
    if (!file) { res.status(400).json({ error: 'No file uploaded' }); return; }
    const db = getDb();
    // Delete old avatar from Cloudinary if present
    const current = row((await db.execute({ sql: 'SELECT avatar_public_id FROM users WHERE id = ?', args: [req.params.id] })).rows[0]);
    if (current?.avatar_public_id) await deleteImage(current.avatar_public_id);
    // Upload new image
    const { url, publicId } = await uploadImage(file.buffer, 'skyhawks/avatars', `avatar-${req.params.id}`);
    await db.execute({ sql: 'UPDATE users SET avatar_url=?, avatar_public_id=? WHERE id=?', args: [url, publicId, req.params.id] });
    res.json({ avatar_url: url });
  });
});

// Admin remove avatar for any member
router.delete('/:id/avatar', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const current = row((await db.execute({ sql: 'SELECT avatar_public_id FROM users WHERE id = ?', args: [req.params.id] })).rows[0]);
  if (current?.avatar_public_id) await deleteImage(current.avatar_public_id);
  await db.execute({ sql: 'UPDATE users SET avatar_url=NULL, avatar_public_id=NULL WHERE id=?', args: [req.params.id] });
  res.json({ message: 'Avatar removed' });
});

// Delete user (admin only)
router.delete('/:id', authenticate, authorize('admin'), async (req: AuthRequest, res: Response) => {
  const userId  = Number(req.params.id);
  const adminId = req.user!.id;          // reassign club records to the deleting admin

  if (isNaN(userId)) { res.status(400).json({ error: 'Invalid user id' }); return; }
  if (userId === adminId) { res.status(400).json({ error: 'You cannot delete your own account' }); return; }

  const db = getDb();

  // Remove Cloudinary avatar if present
  const userRow = row((await db.execute({ sql: 'SELECT avatar_public_id FROM users WHERE id = ?', args: [userId] })).rows[0]);
  if (userRow?.avatar_public_id) {
    try { await deleteImage(userRow.avatar_public_id as string); } catch { /* non-critical */ }
  }

  // ── 1. Delete personal records ────────────────────────────────────────────
  await db.execute({ sql: 'DELETE FROM match_availability   WHERE player_id = ?', args: [userId] });
  await db.execute({ sql: 'DELETE FROM team_selections      WHERE player_id = ?', args: [userId] });
  await db.execute({ sql: 'DELETE FROM membership_payments  WHERE user_id   = ?', args: [userId] });

  // ── 2. Reassign club records so history is preserved ─────────────────────
  // (created_by / sent_by / selected_by → adminId)
  const reassign = [
    'UPDATE matches              SET created_by  = ? WHERE created_by  = ?',
    'UPDATE team_selections      SET selected_by = ? WHERE selected_by = ?',
    'UPDATE announcements        SET sent_by     = ? WHERE sent_by     = ?',
    'UPDATE custom_announcements SET sent_by     = ? WHERE sent_by     = ?',
    'UPDATE budget_entries       SET created_by  = ? WHERE created_by  = ?',
    'UPDATE banner_images        SET created_by  = ? WHERE created_by  = ?',
    'UPDATE merchandise_extras   SET created_by  = ? WHERE created_by  = ?',
    'UPDATE tournaments          SET created_by  = ? WHERE created_by  = ?',
    'UPDATE membership_fees      SET created_by  = ? WHERE created_by  = ?',
    'UPDATE membership_payments  SET updated_by  = ? WHERE updated_by  = ?',
  ];
  for (const sql of reassign) {
    await db.execute({ sql, args: [adminId, userId] });
  }

  // ── 3. Delete the user (user_roles cascade automatically) ─────────────────
  await db.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [userId] });

  res.json({ message: 'User deleted' });
});

export default router;
