import { randomToken, sha256, safeEqual } from './security.js';
import { parseCookies, serializeCookie, appendCookie } from './http.js';

export const SESSION_COOKIE = 'ovr_session';

export function createSession(db, config, res, userId) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const expiresAt = Date.now() + config.sessionTtlMs;
  db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, csrf, expiresAt);
  // Opportunistic cleanup of expired sessions.
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  appendCookie(res, serializeCookie(SESSION_COOKIE, token, {
    maxAge: config.sessionTtlMs, secure: config.secureCookies, sameSite: 'Lax',
  }));
  return { csrfToken: csrf };
}

export function destroySession(db, config, req, res) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  appendCookie(res, serializeCookie(SESSION_COOKIE, '', { maxAge: 0, secure: config.secureCookies }));
}

/** Attach req.user / req.session when a valid session cookie is present. */
export function loadSession(db) {
  const stmt = db.prepare(`
    SELECT s.id AS session_id, s.csrf_token, s.expires_at, u.id, u.email, u.name
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`);
  return (req, res, next) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) {
      const row = stmt.get(sha256(token), Date.now());
      if (row) {
        req.user = { id: row.id, email: row.email, name: row.name };
        req.session = { id: row.session_id, csrfToken: row.csrf_token };
      }
    }
    next();
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Require a logged-in editor; enforce CSRF token on state-changing requests. */
export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  if (!SAFE_METHODS.has(req.method)) {
    const header = req.get('x-csrf-token') || '';
    if (!header || !safeEqual(header, req.session.csrfToken)) {
      return res.status(403).json({ error: 'Invalid or missing CSRF token.' });
    }
  }
  return next();
}
