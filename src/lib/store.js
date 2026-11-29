import { HttpError, text, number, id as parseId } from './validate.js';

/** Public representation of a version (never exposes storage file names). */
export function serializeVersion(v) {
  return {
    id: v.id,
    projectId: v.project_id,
    label: v.label,
    source: v.external_url ? 'external' : 'upload',
    externalUrl: v.external_url || null,
    originalName: v.original_name || null,
    mime: v.mime || null,
    size: v.size,
    fps: v.fps,
    createdAt: v.created_at,
  };
}

export function serializeComment(c) {
  return {
    id: c.id,
    versionId: c.version_id,
    parentId: c.parent_id,
    authorName: c.author_name,
    authorType: c.author_type,
    body: c.body,
    timeStart: c.time_start,
    timeEnd: c.time_end,
    resolved: Boolean(c.resolved),
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  };
}

export function serializeProject(p) {
  return {
    id: p.id,
    title: p.title,
    clientName: p.client_name,
    description: p.description,
    status: p.status,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

export function serializeShareLink(l) {
  return {
    id: l.id,
    label: l.label,
    tokenHint: l.token_hint,
    hasPassword: Boolean(l.password_hash),
    allowDownload: Boolean(l.allow_download),
    canComment: Boolean(l.can_comment),
    expiresAt: l.expires_at ? new Date(l.expires_at).toISOString() : null,
    revoked: Boolean(l.revoked),
    expired: Boolean(l.expires_at && l.expires_at < Date.now()),
    createdAt: l.created_at,
  };
}

export function listVersions(db, projectId) {
  return db.prepare('SELECT * FROM versions WHERE project_id = ? ORDER BY id ASC').all(projectId);
}

export function listComments(db, versionId) {
  return db.prepare('SELECT * FROM comments WHERE version_id = ? ORDER BY time_start ASC, id ASC').all(versionId);
}

export function touchProject(db, projectId) {
  db.prepare("UPDATE projects SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(projectId);
}

/**
 * Validate and insert a comment. Shared by editors and clients.
 */
export function insertComment(db, version, input, author) {
  const body = text(input.body, 'Comment', { max: 5000, multiline: true });
  let parentId = null;
  let timeStart;
  let timeEnd = null;

  if (input.parentId !== undefined && input.parentId !== null && input.parentId !== '') {
    parentId = parseId(input.parentId, 'Parent comment');
    const parent = db.prepare('SELECT * FROM comments WHERE id = ? AND version_id = ?').get(parentId, version.id);
    if (!parent) throw new HttpError(404, 'Parent comment not found.');
    if (parent.parent_id) throw new HttpError(400, 'Replies cannot be nested more than one level.');
    timeStart = parent.time_start; // replies inherit the parent's timestamp
  } else {
    timeStart = number(input.timeStart, 'Start time', { min: 0, max: 86400 });
    timeEnd = number(input.timeEnd, 'End time', { min: 0, max: 86400, required: false });
    if (timeEnd !== null && timeEnd <= timeStart) timeEnd = null;
  }

  const info = db.prepare(`
    INSERT INTO comments (version_id, parent_id, author_name, author_type, author_user_id, share_link_id, body, time_start, time_end)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(version.id, parentId, author.name, author.type, author.userId ?? null, author.shareLinkId ?? null, body, timeStart, timeEnd);
  touchProject(db, version.project_id);
  return db.prepare('SELECT * FROM comments WHERE id = ?').get(info.lastInsertRowid);
}
