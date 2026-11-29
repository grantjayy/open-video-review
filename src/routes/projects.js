import fs from 'node:fs';
import { Router } from 'express';
import { requireAuth } from '../lib/auth.js';
import { hashPassword, randomToken, sha256 } from '../lib/security.js';
import { saveUpload, resolveUpload, streamVideo, cleanFileName } from '../lib/media.js';
import { baseUrl } from '../lib/http.js';
import { toCsv, toJson, toEdl, toText } from '../lib/export.js';
import {
  serializeProject, serializeVersion, serializeComment, serializeShareLink,
  listVersions, listComments, insertComment, touchProject,
} from '../lib/store.js';
import * as v from '../lib/validate.js';

const STATUSES = ['draft', 'in_review', 'changes_requested', 'approved'];

export function projectRoutes({ db, config }) {
  const router = Router();
  router.use(['/projects', '/versions', '/comments', '/share-links'], requireAuth);

  // --- ownership helpers: every lookup is scoped to the current user ---
  function ownedProject(req, rawId) {
    const project = db.prepare('SELECT * FROM projects WHERE id = ? AND owner_id = ?').get(v.id(rawId, 'Project'), req.user.id);
    if (!project) throw new v.HttpError(404, 'Project not found.');
    return project;
  }
  function ownedVersion(req, rawId) {
    const version = db.prepare(`
      SELECT ver.* FROM versions ver JOIN projects p ON p.id = ver.project_id
      WHERE ver.id = ? AND p.owner_id = ?`).get(v.id(rawId, 'Version'), req.user.id);
    if (!version) throw new v.HttpError(404, 'Version not found.');
    return version;
  }
  function ownedComment(req, rawId) {
    const comment = db.prepare(`
      SELECT c.*, ver.project_id FROM comments c
      JOIN versions ver ON ver.id = c.version_id
      JOIN projects p ON p.id = ver.project_id
      WHERE c.id = ? AND p.owner_id = ?`).get(v.id(rawId, 'Comment'), req.user.id);
    if (!comment) throw new v.HttpError(404, 'Comment not found.');
    return comment;
  }
  function removeFiles(versions) {
    for (const ver of versions) {
      const file = ver.file_name && resolveUpload(config.uploadDir, ver.file_name);
      if (file) fs.rmSync(file, { force: true });
    }
  }

  // --- projects ---
  router.get('/projects', (req, res) => {
    const rows = db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM versions WHERE project_id = p.id) AS version_count,
        (SELECT COUNT(*) FROM comments c JOIN versions ver ON ver.id = c.version_id
           WHERE ver.project_id = p.id AND c.parent_id IS NULL AND c.resolved = 0) AS open_comments,
        (SELECT COUNT(*) FROM comments c JOIN versions ver ON ver.id = c.version_id
           WHERE ver.project_id = p.id AND c.parent_id IS NULL) AS total_comments,
        (SELECT label FROM versions WHERE project_id = p.id ORDER BY id DESC LIMIT 1) AS latest_version
      FROM projects p WHERE p.owner_id = ? ORDER BY p.updated_at DESC`).all(req.user.id);
    res.json({
      projects: rows.map((p) => ({
        ...serializeProject(p),
        versionCount: p.version_count,
        openComments: p.open_comments,
        totalComments: p.total_comments,
        latestVersion: p.latest_version,
      })),
    });
  });

  router.post('/projects', (req, res) => {
    const body = req.body || {};
    const title = v.text(body.title, 'Title', { max: 160 });
    const clientName = v.text(body.clientName, 'Client name', { max: 160, required: false });
    const description = v.text(body.description, 'Description', { max: 4000, required: false, multiline: true });
    const info = db.prepare('INSERT INTO projects (owner_id, title, client_name, description) VALUES (?, ?, ?, ?)')
      .run(req.user.id, title, clientName, description);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ project: serializeProject(project) });
  });

  router.get('/projects/:id', (req, res) => {
    const project = ownedProject(req, req.params.id);
    const versions = listVersions(db, project.id);
    const links = db.prepare('SELECT * FROM share_links WHERE project_id = ? ORDER BY id DESC').all(project.id);
    const decisions = db.prepare(`
      SELECT d.*, ver.label AS version_label FROM decisions d JOIN versions ver ON ver.id = d.version_id
      WHERE ver.project_id = ? ORDER BY d.id DESC LIMIT 50`).all(project.id);
    res.json({
      project: serializeProject(project),
      versions: versions.map(serializeVersion),
      shareLinks: links.map(serializeShareLink),
      decisions: decisions.map((d) => ({
        id: d.id, versionId: d.version_id, versionLabel: d.version_label, authorName: d.author_name,
        decision: d.decision, note: d.note, createdAt: d.created_at,
      })),
    });
  });

  router.patch('/projects/:id', (req, res) => {
    const project = ownedProject(req, req.params.id);
    const body = req.body || {};
    const next = {
      title: body.title !== undefined ? v.text(body.title, 'Title', { max: 160 }) : project.title,
      client_name: body.clientName !== undefined ? v.text(body.clientName, 'Client name', { max: 160, required: false }) : project.client_name,
      description: body.description !== undefined
        ? v.text(body.description, 'Description', { max: 4000, required: false, multiline: true })
        : project.description,
      status: body.status !== undefined ? v.oneOf(body.status, 'Status', STATUSES) : project.status,
    };
    db.prepare(`UPDATE projects SET title = ?, client_name = ?, description = ?, status = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .run(next.title, next.client_name, next.description, next.status, project.id);
    res.json({ project: serializeProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id)) });
  });

  router.delete('/projects/:id', (req, res) => {
    const project = ownedProject(req, req.params.id);
    const versions = listVersions(db, project.id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
    removeFiles(versions);
    res.json({ ok: true });
  });

  // --- versions ---
  router.put('/projects/:id/versions/upload', async (req, res) => {
    const project = ownedProject(req, req.params.id);
    const label = v.text(req.query.label, 'Label', { max: 80 });
    const fps = v.number(req.query.fps ?? 25, 'Frame rate', { min: 1, max: 240 });
    const originalName = cleanFileName(req.query.filename);
    const saved = await saveUpload(req, { uploadDir: config.uploadDir, maxBytes: config.maxUploadBytes });
    const info = db.prepare(`INSERT INTO versions (project_id, label, file_name, original_name, mime, size, fps)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(project.id, label, saved.fileName, originalName, saved.mime, saved.size, fps);
    touchProject(db, project.id);
    res.status(201).json({ version: serializeVersion(db.prepare('SELECT * FROM versions WHERE id = ?').get(info.lastInsertRowid)) });
  });

  router.post('/projects/:id/versions', (req, res) => {
    const project = ownedProject(req, req.params.id);
    const body = req.body || {};
    const label = v.text(body.label, 'Label', { max: 80 });
    const externalUrl = v.httpsUrl(body.externalUrl, 'Video URL');
    const fps = v.number(body.fps ?? 25, 'Frame rate', { min: 1, max: 240 });
    const info = db.prepare('INSERT INTO versions (project_id, label, external_url, fps) VALUES (?, ?, ?, ?)')
      .run(project.id, label, externalUrl, fps);
    touchProject(db, project.id);
    res.status(201).json({ version: serializeVersion(db.prepare('SELECT * FROM versions WHERE id = ?').get(info.lastInsertRowid)) });
  });

  router.patch('/versions/:id', (req, res) => {
    const version = ownedVersion(req, req.params.id);
    const body = req.body || {};
    const label = body.label !== undefined ? v.text(body.label, 'Label', { max: 80 }) : version.label;
    const fps = body.fps !== undefined ? v.number(body.fps, 'Frame rate', { min: 1, max: 240 }) : version.fps;
    db.prepare('UPDATE versions SET label = ?, fps = ? WHERE id = ?').run(label, fps, version.id);
    res.json({ version: serializeVersion(db.prepare('SELECT * FROM versions WHERE id = ?').get(version.id)) });
  });

  router.delete('/versions/:id', (req, res) => {
    const version = ownedVersion(req, req.params.id);
    db.prepare('DELETE FROM versions WHERE id = ?').run(version.id);
    removeFiles([version]);
    touchProject(db, version.project_id);
    res.json({ ok: true });
  });

  router.get('/versions/:id/media', (req, res) => {
    const version = ownedVersion(req, req.params.id);
    if (version.external_url) return res.redirect(302, version.external_url);
    const file = resolveUpload(config.uploadDir, version.file_name);
    if (!file) throw new v.HttpError(404, 'Media not found.');
    return streamVideo(req, res, file, {
      mime: version.mime, download: req.query.download === '1', downloadName: version.original_name,
    });
  });

  // --- comments ---
  router.get('/versions/:id/comments', (req, res) => {
    const version = ownedVersion(req, req.params.id);
    res.json({ comments: listComments(db, version.id).map(serializeComment) });
  });

  router.post('/versions/:id/comments', (req, res) => {
    const version = ownedVersion(req, req.params.id);
    const comment = insertComment(db, version, req.body || {}, {
      name: req.user.name, type: 'editor', userId: req.user.id,
    });
    res.status(201).json({ comment: serializeComment(comment) });
  });

  router.patch('/comments/:id', (req, res) => {
    const comment = ownedComment(req, req.params.id);
    const body = req.body || {};
    const resolved = body.resolved !== undefined ? (v.bool(body.resolved) ? 1 : 0) : comment.resolved;
    let text = comment.body;
    if (body.body !== undefined) {
      if (comment.author_type !== 'editor' || comment.author_user_id !== req.user.id) {
        throw new v.HttpError(403, 'You can only edit your own comments.');
      }
      text = v.text(body.body, 'Comment', { max: 5000, multiline: true });
    }
    db.prepare(`UPDATE comments SET resolved = ?, body = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .run(resolved, text, comment.id);
    touchProject(db, comment.project_id);
    res.json({ comment: serializeComment(db.prepare('SELECT * FROM comments WHERE id = ?').get(comment.id)) });
  });

  router.delete('/comments/:id', (req, res) => {
    const comment = ownedComment(req, req.params.id);
    db.prepare('DELETE FROM comments WHERE id = ?').run(comment.id);
    res.json({ ok: true });
  });

  // --- exports ---
  const FORMATS = {
    csv: { fn: toCsv, type: 'text/csv; charset=utf-8', ext: 'csv' },
    json: { fn: toJson, type: 'application/json; charset=utf-8', ext: 'json' },
    edl: { fn: toEdl, type: 'text/plain; charset=utf-8', ext: 'edl' },
    txt: { fn: toText, type: 'text/plain; charset=utf-8', ext: 'txt' },
  };
  router.get('/versions/:id/export', (req, res) => {
    const version = ownedVersion(req, req.params.id);
    const format = FORMATS[req.query.format || 'csv'];
    if (!format) throw new v.ValidationError('Format must be one of: csv, json, edl, txt.');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(version.project_id);
    const comments = listComments(db, version.id);
    const slug = `${project.title}-${version.label}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'review';
    res.setHeader('Content-Type', format.type);
    res.setHeader('Content-Disposition', `attachment; filename="${slug}-notes.${format.ext}"`);
    res.send(format.fn({ project, version, comments }));
  });

  // --- share links ---
  router.post('/projects/:id/share-links', (req, res) => {
    const project = ownedProject(req, req.params.id);
    const body = req.body || {};
    const label = v.text(body.label, 'Label', { max: 80, required: false }) || 'Client link';
    const password = body.password ? v.password(body.password) : null;
    const expiresInDays = v.number(body.expiresInDays, 'Expiry', { min: 1, max: 365, required: false });
    const token = randomToken(32);
    const info = db.prepare(`INSERT INTO share_links
      (project_id, label, token_hash, token_hint, password_hash, allow_download, can_comment, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      project.id, label, sha256(token), token.slice(0, 6),
      password ? hashPassword(password) : null,
      v.bool(body.allowDownload) ? 1 : 0,
      body.canComment === undefined || v.bool(body.canComment) ? 1 : 0,
      expiresInDays ? Date.now() + expiresInDays * 86_400_000 : null,
    );
    const link = db.prepare('SELECT * FROM share_links WHERE id = ?').get(info.lastInsertRowid);
    // The full URL is only returned once; only its hash is stored.
    res.status(201).json({ shareLink: serializeShareLink(link), url: `${baseUrl(req, config)}/r/${token}` });
  });

  router.delete('/share-links/:id', (req, res) => {
    const link = db.prepare(`SELECT l.* FROM share_links l JOIN projects p ON p.id = l.project_id
      WHERE l.id = ? AND p.owner_id = ?`).get(v.id(req.params.id, 'Share link'), req.user.id);
    if (!link) throw new v.HttpError(404, 'Share link not found.');
    db.prepare('UPDATE share_links SET revoked = 1 WHERE id = ?').run(link.id);
    res.json({ ok: true });
  });

  return router;
}
