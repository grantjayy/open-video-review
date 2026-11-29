import { Router } from 'express';
import { hashPassword, verifyPassword, dummyPasswordCheck, rateLimit } from '../lib/security.js';
import { createSession, destroySession, requireAuth } from '../lib/auth.js';
import * as v from '../lib/validate.js';

export function authRoutes({ db, config }) {
  const router = Router();
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: config.rateLimit.loginMax, keyPrefix: 'login' });

  const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;

  router.get('/state', (req, res) => {
    const setupRequired = userCount() === 0;
    res.json({
      setupRequired,
      allowRegistration: config.allowRegistration,
      user: req.user || null,
      csrfToken: req.session?.csrfToken || null,
    });
  });

  function createUser(body) {
    const email = v.email(body.email);
    const name = v.text(body.name, 'Name', { max: 100 });
    const password = v.password(body.password);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw new v.HttpError(409, 'An account with this email already exists.');
    }
    const info = db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)')
      .run(email, name, hashPassword(password));
    return { id: Number(info.lastInsertRowid), email, name };
  }

  // First-run setup: only possible while no account exists.
  router.post('/setup', loginLimiter, (req, res) => {
    if (userCount() > 0) throw new v.HttpError(403, 'Setup has already been completed.');
    const user = createUser(req.body || {});
    const { csrfToken } = createSession(db, config, res, user.id);
    res.status(201).json({ user, csrfToken });
  });

  router.post('/register', loginLimiter, (req, res) => {
    if (!config.allowRegistration) throw new v.HttpError(403, 'Registration is disabled on this instance.');
    const user = createUser(req.body || {});
    const { csrfToken } = createSession(db, config, res, user.id);
    res.status(201).json({ user, csrfToken });
  });

  router.post('/login', loginLimiter, (req, res) => {
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const row = email ? db.prepare('SELECT * FROM users WHERE email = ?').get(email) : null;
    const ok = row ? verifyPassword(password, row.password_hash) : dummyPasswordCheck(password);
    if (!ok) throw new v.HttpError(401, 'Invalid email or password.');
    const { csrfToken } = createSession(db, config, res, row.id);
    res.json({ user: { id: row.id, email: row.email, name: row.name }, csrfToken });
  });

  router.post('/logout', requireAuth, (req, res) => {
    destroySession(db, config, req, res);
    res.json({ ok: true });
  });

  router.post('/password', requireAuth, (req, res) => {
    const body = req.body || {};
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!verifyPassword(body.currentPassword || '', row.password_hash)) {
      throw new v.HttpError(400, 'Current password is incorrect.');
    }
    const next = v.password(body.newPassword);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), row.id);
    // Invalidate all other sessions.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(row.id, req.session.id);
    res.json({ ok: true });
  });

  return router;
}
