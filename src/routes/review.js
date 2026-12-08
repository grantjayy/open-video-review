import { Router } from 'express';
import { sha256, verifyPassword, sign, unsign, rateLimit } from '../lib/security.js';
import { parseCookies, serializeCookie, appendCookie } from '../lib/http.js';
import { resolveUpload, streamVideo } from '../lib/media.js';
import {
  serializeProject, serializeVersion, serializeComment, listVersions, listComments, insertComment, touchProject,
} from '../lib/store.js';
import * as v from '../lib/validate.js';

const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000;
const INVALID_LINK = 'This review link is invalid or has expired.';

/**
 * Share-link access rules shared by the review API and the server-rendered review page.
 */
export function reviewAccess({ db, config }) {
  const cookieName = (link) => `ovr_review_${link.id}`;

  function isUnlocked(req, link) {
    if (!link.password_hash) return true;
    const payload = unsign(parseCookies(req.headers.cookie)[cookieName(link)], config.sessionSecret);
    if (!payload) return false;
    const [linkId, expires] = payload.split(':').map(Number);
    return linkId === link.id && expires > Date.now();
  }

  /** Resolve the share link from the URL token; enforce revocation, expiry and password. */
  function resolveLink(req, { requireUnlocked = true } = {}) {
    const token = String(req.params.token || '');
    if (token.length < 20 || token.length > 100) throw new v.HttpError(404, INVALID_LINK);
    const link = db.prepare('SELECT * FROM share_links WHERE token_hash = ?').get(sha256(token));
    if (!link || link.revoked || (link.expires_at && link.expires_at < Date.now())) {
      throw new v.HttpError(404, INVALID_LINK);
    }
    if (requireUnlocked && !isUnlocked(req, link)) throw new v.HttpError(401, 'Password required.');
    return link;
  }

  function linkVersion(link, rawId) {
    const version = db.prepare('SELECT * FROM versions WHERE id = ? AND project_id = ?')
      .get(v.id(rawId, 'Version'), link.project_id);
    if (!version) throw new v.HttpError(404, 'Version not found.');
    return version;
  }

  /** What an unlocked reviewer may see about the link's project. */
  function reviewInfo(link) {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(link.project_id);
    const { title, clientName, description, status } = serializeProject(project);
    return {
      requiresPassword: false,
      project: { title, clientName, description, status },
      versions: listVersions(db, project.id).map((ver) => {
        const s = serializeVersion(ver);
        return { id: s.id, label: s.label, fps: s.fps, source: s.source, createdAt: s.createdAt };
      }),
      permissions: { canComment: Boolean(link.can_comment), allowDownload: Boolean(link.allow_download) },
    };
  }

  /**
   * Data for rendering /r/:token directly: the review info, the latest version's comments
   * and its media URL. Null when the page must fall back to the client flow, which shows
   * the error or password view. Password links never get boot data, even when unlocked:
   * the unlock cookie is scoped to /api/review, and nothing about the project may reach
   * the HTML before the password is checked.
   */
  function pageBoot(req) {
    let link;
    try {
      link = resolveLink(req, { requireUnlocked: false });
    } catch (err) {
      if (err instanceof v.HttpError && err.status === 404) return null;
      throw err;
    }
    if (link.password_hash) return null;
    const info = reviewInfo(link);
    const latest = info.versions.at(-1);
    return {
      data: { ...info, comments: latest ? listComments(db, latest.id).map(serializeComment) : [] },
      videoSrc: latest ? `/api/review/${encodeURIComponent(req.params.token)}/versions/${latest.id}/media` : null,
    };
  }

  return { isUnlocked, resolveLink, linkVersion, reviewInfo, pageBoot, cookieName };
}

/**
 * Public, token-based client review API. No account required.
 * Everything is scoped to the project the share link belongs to.
 */
export function reviewRoutes({ db, config, access }) {
  const router = Router();
  const unlockLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: config.rateLimit.loginMax, keyPrefix: 'unlock' });
  const commentLimiter = rateLimit({ windowMs: 60 * 1000, max: config.rateLimit.commentMax, keyPrefix: 'comment' });
  const { isUnlocked, resolveLink, linkVersion, reviewInfo, cookieName } = access;

  router.get('/:token', (req, res) => {
    const link = resolveLink(req, { requireUnlocked: false });
    if (!isUnlocked(req, link)) return res.json({ requiresPassword: true });
    return res.json(reviewInfo(link));
  });

  router.post('/:token/unlock', unlockLimiter, (req, res) => {
    const link = resolveLink(req, { requireUnlocked: false });
    if (!link.password_hash) return res.json({ ok: true });
    if (!verifyPassword((req.body || {}).password || '', link.password_hash)) {
      throw new v.HttpError(401, 'Incorrect password.');
    }
    const value = sign(`${link.id}:${Date.now() + UNLOCK_TTL_MS}`, config.sessionSecret);
    appendCookie(res, serializeCookie(cookieName(link), value, {
      maxAge: UNLOCK_TTL_MS, path: '/api/review', sameSite: 'Strict', secure: config.secureCookies,
    }));
    return res.json({ ok: true });
  });

  router.get('/:token/versions/:versionId/comments', (req, res) => {
    const link = resolveLink(req);
    const version = linkVersion(link, req.params.versionId);
    res.json({ comments: listComments(db, version.id).map(serializeComment) });
  });

  router.post('/:token/versions/:versionId/comments', commentLimiter, (req, res) => {
    const link = resolveLink(req);
    if (!link.can_comment) throw new v.HttpError(403, 'Commenting is disabled for this link.');
    const version = linkVersion(link, req.params.versionId);
    const body = req.body || {};
    const authorName = v.text(body.authorName, 'Your name', { max: 80 });
    const comment = insertComment(db, version, body, { name: authorName, type: 'client', shareLinkId: link.id });
    res.status(201).json({ comment: serializeComment(comment) });
  });

  router.post('/:token/versions/:versionId/decision', commentLimiter, (req, res) => {
    const link = resolveLink(req);
    if (!link.can_comment) throw new v.HttpError(403, 'Feedback is disabled for this link.');
    const version = linkVersion(link, req.params.versionId);
    const body = req.body || {};
    const authorName = v.text(body.authorName, 'Your name', { max: 80 });
    const decision = v.oneOf(body.decision, 'Decision', ['approved', 'changes_requested']);
    const note = v.text(body.note, 'Note', { max: 2000, required: false, multiline: true });
    db.prepare('INSERT INTO decisions (version_id, share_link_id, author_name, decision, note) VALUES (?, ?, ?, ?, ?)')
      .run(version.id, link.id, authorName, decision, note);
    db.prepare('UPDATE projects SET status = ? WHERE id = ?').run(decision, link.project_id);
    touchProject(db, link.project_id);
    res.status(201).json({ ok: true, status: decision });
  });

  router.get('/:token/versions/:versionId/media', (req, res) => {
    const link = resolveLink(req);
    const version = linkVersion(link, req.params.versionId);
    if (version.external_url) return res.redirect(302, version.external_url);
    const download = req.query.download === '1';
    if (download && !link.allow_download) throw new v.HttpError(403, 'Downloads are disabled for this link.');
    const file = resolveUpload(config.uploadDir, version.file_name);
    if (!file) throw new v.HttpError(404, 'Media not found.');
    return streamVideo(req, res, file, { mime: version.mime, download, downloadName: version.original_name });
  });

  return router;
}
