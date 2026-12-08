import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, client, setupEditor, fakeMp4, PASSWORD } from './helpers.js';

async function createProjectWithVersion(editor, title = 'Spot') {
  const { data: { project } } = await editor.post('/api/projects', { json: { title, clientName: 'ACME' } });
  const up = await editor.put(`/api/projects/${project.id}/versions/upload?label=v1&fps=25&filename=cut.mp4`, {
    body: fakeMp4(8192), headers: { 'Content-Type': 'video/mp4' },
  });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  return { project, version: up.data.version };
}

async function createLink(editor, projectId, body = {}) {
  const res = await editor.post(`/api/projects/${projectId}/share-links`, { json: body });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const token = res.data.url.split('/r/')[1];
  return { ...res.data, token };
}

describe('API', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(async () => { await srv.close(); });

  test('health check and security headers', async () => {
    const res = await fetch(`${srv.base}/healthz`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('serves the app shell, review page and 404 page', async () => {
    const app = await fetch(`${srv.base}/`);
    assert.equal(app.status, 200);
    assert.match(await app.text(), /js\/app\.js/);
    const review = await fetch(`${srv.base}/r/some-token`);
    assert.match(await review.text(), /js\/review\.js/);
    const missing = await fetch(`${srv.base}/does-not-exist`);
    assert.equal(missing.status, 404);
    const apiMissing = await fetch(`${srv.base}/api/nope`);
    assert.equal(apiMissing.status, 404);
    assert.deepEqual(await apiMissing.json(), { error: 'Not found.' });
  });

  describe('authentication', () => {
    let editor;

    test('first-run setup creates the first account only once', async () => {
      const anon = client(srv.base);
      const state = await anon.get('/api/auth/state');
      assert.equal(state.data.setupRequired, true);
      assert.equal(state.data.user, null);

      editor = await setupEditor(srv.base);
      const again = await client(srv.base).post('/api/auth/setup', { json: { email: 'x@example.com', name: 'X', password: PASSWORD } });
      assert.equal(again.status, 403);

      const state2 = await editor.get('/api/auth/state');
      assert.equal(state2.data.setupRequired, false);
      assert.equal(state2.data.user.email, 'editor@example.com');
      assert.ok(state2.data.csrfToken);
    });

    test('session cookie is HttpOnly and SameSite', async () => {
      const res = await fetch(`${srv.base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'editor@example.com', password: PASSWORD }),
      });
      const cookie = res.headers.getSetCookie().join(';');
      assert.match(cookie, /ovr_session=/);
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Lax/);
    });

    test('login rejects wrong credentials with a generic error', async () => {
      const c = client(srv.base);
      const wrongPw = await c.post('/api/auth/login', { json: { email: 'editor@example.com', password: 'wrong-password' } });
      const noUser = await c.post('/api/auth/login', { json: { email: 'nobody@example.com', password: 'wrong-password' } });
      assert.equal(wrongPw.status, 401);
      assert.equal(noUser.status, 401);
      assert.equal(wrongPw.data.error, noUser.data.error);
    });

    test('registration is disabled by default', async () => {
      const res = await client(srv.base).post('/api/auth/register', { json: { email: 'new@example.com', name: 'N', password: PASSWORD } });
      assert.equal(res.status, 403);
    });

    test('protected routes need a session', async () => {
      const res = await client(srv.base).get('/api/projects');
      assert.equal(res.status, 401);
    });

    test('state-changing requests need a valid CSRF token', async () => {
      const noToken = await editor.post('/api/projects', { json: { title: 'X' }, headers: { 'X-CSRF-Token': '' } });
      assert.equal(noToken.status, 403);
      const badToken = await editor.post('/api/projects', { json: { title: 'X' }, headers: { 'X-CSRF-Token': 'forged' } });
      assert.equal(badToken.status, 403);
    });

    test('cross-origin writes are rejected', async () => {
      const res = await editor.post('/api/projects', { json: { title: 'X' }, headers: { Origin: 'https://evil.example' } });
      assert.equal(res.status, 403);
    });

    test('invalid JSON returns 400, not 500', async () => {
      const res = await editor.post('/api/projects', { body: '{nope', headers: { 'Content-Type': 'application/json' } });
      assert.equal(res.status, 400);
    });

    test('password change invalidates other sessions', async () => {
      const second = client(srv.base);
      await second.post('/api/auth/login', { json: { email: 'editor@example.com', password: PASSWORD } });
      assert.equal((await second.get('/api/projects')).status, 200);
      const bad = await editor.post('/api/auth/password', { json: { currentPassword: 'nope', newPassword: 'another-long-password' } });
      assert.equal(bad.status, 400);
      const ok = await editor.post('/api/auth/password', { json: { currentPassword: PASSWORD, newPassword: 'another-long-password' } });
      assert.equal(ok.status, 200);
      assert.equal((await second.get('/api/projects')).status, 401);
      assert.equal((await editor.get('/api/projects')).status, 200);
      // change back for later tests
      await editor.post('/api/auth/password', { json: { currentPassword: 'another-long-password', newPassword: PASSWORD } });
    });

    test('logout destroys the session', async () => {
      const c = client(srv.base);
      await c.post('/api/auth/login', { json: { email: 'editor@example.com', password: PASSWORD } });
      assert.equal((await c.post('/api/auth/logout')).status, 200);
      assert.equal((await c.get('/api/projects')).status, 401);
    });
  });

  describe('projects, versions and comments', () => {
    let editor;
    let project;
    let version;

    before(async () => {
      editor = client(srv.base);
      await editor.post('/api/auth/login', { json: { email: 'editor@example.com', password: PASSWORD } });
    });

    test('create, list, update a project', async () => {
      const bad = await editor.post('/api/projects', { json: { title: '' } });
      assert.equal(bad.status, 400);
      const res = await editor.post('/api/projects', { json: { title: '  Launch spot  ', clientName: 'ACME', description: 'Line 1\nLine 2' } });
      assert.equal(res.status, 201);
      project = res.data.project;
      assert.equal(project.title, 'Launch spot');
      assert.equal(project.description, 'Line 1\nLine 2');
      assert.equal(project.status, 'in_review');

      const list = await editor.get('/api/projects');
      assert.ok(list.data.projects.some((p) => p.id === project.id));

      const upd = await editor.patch(`/api/projects/${project.id}`, { json: { status: 'approved' } });
      assert.equal(upd.data.project.status, 'approved');
      const badStatus = await editor.patch(`/api/projects/${project.id}`, { json: { status: 'hacked' } });
      assert.equal(badStatus.status, 400);
    });

    test('upload validates content by sniffing bytes', async () => {
      const html = await editor.put(`/api/projects/${project.id}/versions/upload?label=v1&fps=25&filename=x.mp4`, {
        body: Buffer.from('<html><script>alert(1)</script></html>'.padEnd(200, ' ')), headers: { 'Content-Type': 'video/mp4' },
      });
      assert.equal(html.status, 415);
      const empty = await editor.put(`/api/projects/${project.id}/versions/upload?label=v1&fps=25`, { body: Buffer.alloc(0) });
      assert.equal(empty.status, 400);
      const noLabel = await editor.put(`/api/projects/${project.id}/versions/upload?fps=25`, { body: fakeMp4() });
      assert.equal(noLabel.status, 400);
      // no orphaned temp files
      const files = fs.readdirSync(srv.config.uploadDir);
      assert.equal(files.filter((f) => f.startsWith('.upload-')).length, 0);
    });

    test('upload a version and stream it with range requests', async () => {
      const buf = fakeMp4(10_000);
      const res = await editor.put(`/api/projects/${project.id}/versions/upload?label=v1&fps=29.97&filename=../../my cut.mp4`, {
        body: buf, headers: { 'Content-Type': 'video/mp4' },
      });
      assert.equal(res.status, 201);
      version = res.data.version;
      assert.equal(version.mime, 'video/mp4');
      assert.equal(version.size, 10_000);
      assert.equal(version.fps, 29.97);
      assert.equal(version.originalName, 'my cut.mp4');
      assert.equal(version.fileName, undefined, 'storage name is never exposed');

      const full = await editor.get(`/api/versions/${version.id}/media`, { raw: true });
      assert.equal(full.status, 200);
      assert.equal(full.headers.get('accept-ranges'), 'bytes');
      assert.equal(Buffer.from(await full.res.arrayBuffer()).length, 10_000);

      const part = await editor.get(`/api/versions/${version.id}/media`, { raw: true, headers: { Range: 'bytes=100-199' } });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get('content-range'), 'bytes 100-199/10000');
      const bytes = Buffer.from(await part.res.arrayBuffer());
      assert.deepEqual(bytes, buf.subarray(100, 200));

      const suffix = await editor.get(`/api/versions/${version.id}/media`, { raw: true, headers: { Range: 'bytes=-10' } });
      assert.equal(suffix.headers.get('content-range'), 'bytes 9990-9999/10000');
      await suffix.res.arrayBuffer();

      const bad = await editor.get(`/api/versions/${version.id}/media`, { raw: true, headers: { Range: 'bytes=20000-' } });
      assert.equal(bad.status, 416);
    });

    test('upload size limit is enforced', async () => {
      const small = await startServer({ maxUploadMb: 1 });
      try {
        const ed = await setupEditor(small.base);
        const { data: { project: p } } = await ed.post('/api/projects', { json: { title: 'Big' } });
        const res = await ed.put(`/api/projects/${p.id}/versions/upload?label=v1`, { body: fakeMp4(1024 * 1024 + 10) });
        assert.equal(res.status, 413);
      } finally {
        await small.close();
      }
    });

    test('external URL versions must be https', async () => {
      const bad = await editor.post(`/api/projects/${project.id}/versions`, { json: { label: 'ext', externalUrl: 'javascript:alert(1)' } });
      assert.equal(bad.status, 400);
      const http = await editor.post(`/api/projects/${project.id}/versions`, { json: { label: 'ext', externalUrl: 'http://cdn.example.com/a.mp4' } });
      assert.equal(http.status, 400);
      const ok = await editor.post(`/api/projects/${project.id}/versions`, { json: { label: 'ext', externalUrl: 'https://cdn.example.com/a.mp4', fps: 24 } });
      assert.equal(ok.status, 201);
      assert.equal(ok.data.version.source, 'external');
      const media = await editor.get(`/api/versions/${ok.data.version.id}/media`);
      assert.equal(media.status, 302);
      assert.equal(media.headers.get('location'), 'https://cdn.example.com/a.mp4');
      const del = await editor.del(`/api/versions/${ok.data.version.id}`);
      assert.equal(del.status, 200);
    });

    test('editor comments, replies, resolve and delete', async () => {
      const c1 = await editor.post(`/api/versions/${version.id}/comments`, { json: { body: 'Fix color here', timeStart: 4.2, timeEnd: 6 } });
      assert.equal(c1.status, 201);
      assert.equal(c1.data.comment.authorType, 'editor');
      assert.equal(c1.data.comment.timeEnd, 6);

      const reply = await editor.post(`/api/versions/${version.id}/comments`, { json: { body: 'Done', parentId: c1.data.comment.id } });
      assert.equal(reply.status, 201);
      assert.equal(reply.data.comment.timeStart, 4.2, 'replies inherit timestamp');

      const nested = await editor.post(`/api/versions/${version.id}/comments`, { json: { body: 'x', parentId: reply.data.comment.id } });
      assert.equal(nested.status, 400);

      const invalidTime = await editor.post(`/api/versions/${version.id}/comments`, { json: { body: 'x', timeStart: -1 } });
      assert.equal(invalidTime.status, 400);
      const tooLong = await editor.post(`/api/versions/${version.id}/comments`, { json: { body: 'x'.repeat(5001), timeStart: 1 } });
      assert.equal(tooLong.status, 400);

      const endBeforeStart = await editor.post(`/api/versions/${version.id}/comments`, { json: { body: 'range', timeStart: 5, timeEnd: 2 } });
      assert.equal(endBeforeStart.data.comment.timeEnd, null);

      const resolved = await editor.patch(`/api/comments/${c1.data.comment.id}`, { json: { resolved: true } });
      assert.equal(resolved.data.comment.resolved, true);
      const edited = await editor.patch(`/api/comments/${c1.data.comment.id}`, { json: { body: 'Fix colour here' } });
      assert.equal(edited.data.comment.body, 'Fix colour here');

      const list = await editor.get(`/api/versions/${version.id}/comments`);
      assert.equal(list.data.comments.length, 3);

      const del = await editor.del(`/api/comments/${endBeforeStart.data.comment.id}`);
      assert.equal(del.status, 200);
    });

    test('exports in all formats', async () => {
      for (const [format, type, pattern] of [
        ['csv', 'text/csv', /Timecode In/],
        ['json', 'application/json', /"generator": "Open Video Review"/],
        ['edl', 'text/plain', /FCM: NON-DROP FRAME/],
        ['txt', 'text/plain', /Fix colour here/],
      ]) {
        const res = await editor.get(`/api/versions/${version.id}/export?format=${format}`, { raw: true });
        assert.equal(res.status, 200, format);
        assert.match(res.headers.get('content-type'), new RegExp(type));
        assert.match(res.headers.get('content-disposition'), new RegExp(`launch-spot-v1-notes\\.${format}`));
        assert.match(await res.res.text(), pattern);
      }
      const bad = await editor.get(`/api/versions/${version.id}/export?format=exe`);
      assert.equal(bad.status, 400);
    });

    test('users cannot access each other\'s data', async () => {
      const otherSrvUser = client(srv.base);
      // Create a second account directly (registration is disabled).
      const { hashPassword } = await import('../src/lib/security.js');
      srv.db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)').run('other@example.com', 'Other', hashPassword(PASSWORD));
      await otherSrvUser.post('/api/auth/login', { json: { email: 'other@example.com', password: PASSWORD } });

      assert.equal((await otherSrvUser.get(`/api/projects/${project.id}`)).status, 404);
      assert.equal((await otherSrvUser.patch(`/api/projects/${project.id}`, { json: { title: 'pwned' } })).status, 404);
      assert.equal((await otherSrvUser.get(`/api/versions/${version.id}/media`)).status, 404);
      assert.equal((await otherSrvUser.get(`/api/versions/${version.id}/comments`)).status, 404);
      assert.equal((await otherSrvUser.post(`/api/versions/${version.id}/comments`, { json: { body: 'x', timeStart: 1 } })).status, 404);
      assert.equal((await otherSrvUser.get(`/api/versions/${version.id}/export`)).status, 404);
      assert.equal((await otherSrvUser.post(`/api/projects/${project.id}/share-links`, { json: {} })).status, 404);
      assert.equal((await otherSrvUser.del(`/api/projects/${project.id}`)).status, 404);
      const list = await otherSrvUser.get('/api/projects');
      assert.equal(list.data.projects.length, 0);
    });

    test('deleting a project removes its files', async () => {
      const { project: p, version: ver } = await createProjectWithVersion(editor, 'Temp');
      const before = fs.readdirSync(srv.config.uploadDir).length;
      assert.equal((await editor.del(`/api/projects/${p.id}`)).status, 200);
      assert.equal(fs.readdirSync(srv.config.uploadDir).length, before - 1);
      assert.equal((await editor.get(`/api/versions/${ver.id}/media`)).status, 404);
    });
  });

  describe('client review via share links', () => {
    let editor;
    let project;
    let version;

    before(async () => {
      editor = client(srv.base);
      await editor.post('/api/auth/login', { json: { email: 'editor@example.com', password: PASSWORD } });
      ({ project, version } = await createProjectWithVersion(editor, 'Client review'));
    });

    test('share link is returned once and only its hash is stored', async () => {
      const link = await createLink(editor, project.id, { label: 'For ACME' });
      assert.match(link.url, /\/r\/[A-Za-z0-9_-]{43}$/);
      const row = srv.db.prepare('SELECT * FROM share_links WHERE id = ?').get(link.shareLink.id);
      assert.notEqual(row.token_hash, link.token);
      assert.equal(row.token_hash.length, 64);
      const detail = await editor.get(`/api/projects/${project.id}`);
      assert.equal(JSON.stringify(detail.data).includes(link.token), false);
    });

    test('client can view, comment and decide without an account', async () => {
      const link = await createLink(editor, project.id);
      const anon = client(srv.base);
      const info = await anon.get(`/api/review/${link.token}`);
      assert.equal(info.status, 200);
      assert.equal(info.data.project.title, 'Client review');
      assert.equal(info.data.versions.length, 1);
      assert.equal(info.data.permissions.canComment, true);
      assert.equal(info.data.permissions.allowDownload, false);
      assert.equal(info.data.project.id, undefined, 'internal ids not leaked');

      const xss = '<img src=x onerror=alert(1)>';
      const comment = await anon.post(`/api/review/${link.token}/versions/${version.id}/comments`, {
        json: { authorName: 'Client Carla', body: xss, timeStart: 2.5 },
      });
      assert.equal(comment.status, 201);
      assert.equal(comment.data.comment.authorType, 'client');
      assert.equal(comment.data.comment.body, xss, 'stored verbatim; UI renders as text');

      const noName = await anon.post(`/api/review/${link.token}/versions/${version.id}/comments`, { json: { body: 'x', timeStart: 1 } });
      assert.equal(noName.status, 400);

      const list = await anon.get(`/api/review/${link.token}/versions/${version.id}/comments`);
      assert.equal(list.data.comments.length, 1);

      const media = await anon.get(`/api/review/${link.token}/versions/${version.id}/media`, { raw: true, headers: { Range: 'bytes=0-9' } });
      assert.equal(media.status, 206);
      await media.res.arrayBuffer();

      const dl = await anon.get(`/api/review/${link.token}/versions/${version.id}/media?download=1`);
      assert.equal(dl.status, 403);

      const decision = await anon.post(`/api/review/${link.token}/versions/${version.id}/decision`, {
        json: { authorName: 'Client Carla', decision: 'changes_requested', note: 'See notes' },
      });
      assert.equal(decision.status, 201);
      const detail = await editor.get(`/api/projects/${project.id}`);
      assert.equal(detail.data.project.status, 'changes_requested');
      assert.equal(detail.data.decisions[0].authorName, 'Client Carla');

      const badDecision = await anon.post(`/api/review/${link.token}/versions/${version.id}/decision`, { json: { authorName: 'C', decision: 'delete_all' } });
      assert.equal(badDecision.status, 400);
    });

    test('client cannot resolve or delete comments (no editor routes)', async () => {
      const link = await createLink(editor, project.id);
      const anon = client(srv.base);
      const { data } = await anon.get(`/api/review/${link.token}/versions/${version.id}/comments`);
      const id = data.comments[0].id;
      assert.equal((await anon.patch(`/api/comments/${id}`, { json: { resolved: true } })).status, 401);
      assert.equal((await anon.del(`/api/comments/${id}`)).status, 401);
    });

    test('share links are scoped to their own project', async () => {
      const link = await createLink(editor, project.id);
      const other = await createProjectWithVersion(editor, 'Other project');
      const anon = client(srv.base);
      assert.equal((await anon.get(`/api/review/${link.token}/versions/${other.version.id}/comments`)).status, 404);
      assert.equal((await anon.get(`/api/review/${link.token}/versions/${other.version.id}/media`)).status, 404);
      assert.equal((await anon.post(`/api/review/${link.token}/versions/${other.version.id}/comments`, { json: { authorName: 'x', body: 'x', timeStart: 1 } })).status, 404);
    });

    test('download permission', async () => {
      const link = await createLink(editor, project.id, { allowDownload: true });
      const res = await client(srv.base).get(`/api/review/${link.token}/versions/${version.id}/media?download=1`, { raw: true });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-disposition'), /^attachment; filename="cut\.mp4"/);
      await res.res.arrayBuffer();
    });

    test('view-only links cannot comment', async () => {
      const link = await createLink(editor, project.id, { canComment: false });
      const anon = client(srv.base);
      const info = await anon.get(`/api/review/${link.token}`);
      assert.equal(info.data.permissions.canComment, false);
      const res = await anon.post(`/api/review/${link.token}/versions/${version.id}/comments`, { json: { authorName: 'x', body: 'x', timeStart: 1 } });
      assert.equal(res.status, 403);
    });

    test('password-protected links', async () => {
      const short = await editor.post(`/api/projects/${project.id}/share-links`, { json: { password: 'short' } });
      assert.equal(short.status, 400);
      const link = await createLink(editor, project.id, { password: 'client-secret-123' });
      const anon = client(srv.base);
      const locked = await anon.get(`/api/review/${link.token}`);
      assert.deepEqual(locked.data, { requiresPassword: true }, 'nothing leaks before unlock');
      assert.equal((await anon.get(`/api/review/${link.token}/versions/${version.id}/comments`)).status, 401);
      assert.equal((await anon.get(`/api/review/${link.token}/versions/${version.id}/media`)).status, 401);

      const wrong = await anon.post(`/api/review/${link.token}/unlock`, { json: { password: 'nope' } });
      assert.equal(wrong.status, 401);
      const ok = await anon.post(`/api/review/${link.token}/unlock`, { json: { password: 'client-secret-123' } });
      assert.equal(ok.status, 200);
      const cookie = ok.headers.getSetCookie()[0];
      assert.match(cookie, /SameSite=Strict/);
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /Path=\/api\/review/);

      const unlocked = await anon.get(`/api/review/${link.token}`);
      assert.equal(unlocked.data.requiresPassword, false);
      assert.equal((await anon.get(`/api/review/${link.token}/versions/${version.id}/comments`)).status, 200);

      // A tampered cookie is rejected
      const forger = client(srv.base);
      forger.jar.set(`ovr_review_${link.shareLink.id}`, encodeURIComponent(`${link.shareLink.id}:9999999999999.fakesig`));
      assert.deepEqual((await forger.get(`/api/review/${link.token}`)).data, { requiresPassword: true });
    });

    test('revoked, expired and unknown links are rejected uniformly', async () => {
      const link = await createLink(editor, project.id);
      const anon = client(srv.base);
      assert.equal((await anon.get(`/api/review/${link.token}`)).status, 200);
      assert.equal((await editor.del(`/api/share-links/${link.shareLink.id}`)).status, 200);
      const revoked = await anon.get(`/api/review/${link.token}`);
      assert.equal(revoked.status, 404);

      const exp = await createLink(editor, project.id, { expiresInDays: 1 });
      srv.db.prepare('UPDATE share_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, exp.shareLink.id);
      const expired = await anon.get(`/api/review/${exp.token}`);
      assert.equal(expired.status, 404);

      const unknown = await anon.get(`/api/review/${'x'.repeat(43)}`);
      assert.equal(unknown.status, 404);
      assert.equal(revoked.data.error, unknown.data.error);
      assert.equal(expired.data.error, unknown.data.error);

      const detail = await editor.get(`/api/projects/${project.id}`);
      const l = detail.data.shareLinks.find((x) => x.id === link.shareLink.id);
      assert.equal(l.revoked, true);
    });

    describe('review page boot data', () => {
      const BOOT_OPEN = '<script type="application/json" id="boot">';

      function readBoot(html) {
        const start = html.indexOf(BOOT_OPEN);
        if (start === -1) return null;
        return JSON.parse(html.slice(start + BOOT_OPEN.length, html.indexOf('</script>', start)));
      }

      async function page(token) {
        const res = await fetch(`${srv.base}/r/${token}`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /text\/html/);
        return res.text();
      }

      test('a valid link renders the review info, latest comments and the video in the HTML', async () => {
        const { project: p, version: v1 } = await createProjectWithVersion(editor, 'Boot spot');
        const up = await editor.put(`/api/projects/${p.id}/versions/upload?label=v2&fps=30&filename=cut2.mp4`, {
          body: fakeMp4(8192), headers: { 'Content-Type': 'video/mp4' },
        });
        const v2 = up.data.version;
        const link = await createLink(editor, p.id);
        const anon = client(srv.base);
        const post = (versionId, body) => anon.post(`/api/review/${link.token}/versions/${versionId}/comments`, {
          json: { authorName: 'Grant', body, timeStart: 1.5 },
        });
        await post(v1.id, 'old version note');
        await post(v2.id, 'latest version note');

        const html = await page(link.token);
        const boot = readBoot(html);
        const { comments, ...info } = boot;
        assert.deepEqual(info, (await anon.get(`/api/review/${link.token}`)).data, 'same shape as GET /api/review/:token');
        assert.equal(info.project.title, 'Boot spot');
        assert.deepEqual(info.versions.map((x) => x.id), [v1.id, v2.id]);
        assert.deepEqual(comments.map((c) => [c.versionId, c.body, c.authorName, c.timeStart]), [[v2.id, 'latest version note', 'Grant', 1.5]]);

        const video = html.match(/<video\b[^>]*>/g);
        assert.equal(video.length, 1);
        assert.match(video[0], new RegExp(` src="/api/review/${link.token}/versions/${v2.id}/media"`));
        assert.match(video[0], / preload="auto"/);
        assert.match(video[0], / playsinline\b/);
      });

      test('a comment body cannot end the boot script', async () => {
        const body = '</script><script>alert(1)</script>\u2028\u2029<!-- $\' $& end';
        const link = await createLink(editor, project.id);
        const created = await client(srv.base).post(`/api/review/${link.token}/versions/${version.id}/comments`, {
          json: { authorName: 'Grant', body, timeStart: 3 },
        });
        assert.equal(created.status, 201);

        const html = await page(link.token);
        assert.equal(html.match(/<script\b/g).length, 2, 'only the boot data and the module script');
        assert.equal(html.match(/id="boot"/g).length, 1);
        assert.ok(readBoot(html).comments.some((c) => c.body === body), 'the stored body survives verbatim');
      });

      test('a password-protected link renders no project data', async () => {
        const secretTitle = 'Secret launch cut';
        const { project: p, version: ver } = await createProjectWithVersion(editor, secretTitle);
        const open = await createLink(editor, p.id);
        await client(srv.base).post(`/api/review/${open.token}/versions/${ver.id}/comments`, {
          json: { authorName: 'Grant', body: 'secret comment text', timeStart: 1 },
        });
        const locked = await createLink(editor, p.id, { password: 'client-secret-123' });

        // The open link to the same project proves the page would carry this data if it were allowed.
        const openHtml = await page(open.token);
        assert.equal(readBoot(openHtml).project.title, secretTitle);
        assert.ok(openHtml.includes('secret comment text'));
        assert.match(openHtml, /<video\b/);

        const html = await page(locked.token);
        assert.equal(readBoot(html), null);
        assert.equal(html.includes(secretTitle), false);
        assert.equal(html.includes('secret comment text'), false);
        assert.equal(/<video\b/.test(html), false);
        assert.match(html, /js\/review\.js/, 'the client flow still loads and shows the password view');
      });

      test('an invalid or revoked link renders no boot data', async () => {
        const link = await createLink(editor, project.id);
        assert.ok(readBoot(await page(link.token)));
        assert.equal((await editor.del(`/api/share-links/${link.shareLink.id}`)).status, 200);
        assert.equal(readBoot(await page(link.token)), null);
        assert.equal(readBoot(await page('x'.repeat(43))), null);
        assert.equal(readBoot(await page('short')), null);
      });

      test('an expired link renders no project data', async () => {
        const title = 'Expired launch cut';
        const { project: p } = await createProjectWithVersion(editor, title);
        const link = await createLink(editor, p.id, { expiresInDays: 1 });
        const before = await page(link.token);
        assert.equal(readBoot(before).project.title, title);

        srv.db.prepare('UPDATE share_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, link.shareLink.id);
        const html = await page(link.token);
        assert.equal(readBoot(html), null);
        assert.equal(html.includes(title), false);
        assert.equal(/<video\b/.test(html), false);
      });
    });
  });
});

describe('asset caching', () => {
  let srv;
  before(async () => { srv = await startServer({ env: 'production' }); });
  after(async () => { await srv.close(); });

  function assetPaths(html) {
    return [...html.matchAll(/(?:href|src)="(\/a\/[^"]+)"/g)].map((m) => m[1]);
  }

  test('pages are revalidated and reference build-id assets with module preloads', async () => {
    for (const [url, entry, graph] of [
      ['/', 'app.js', ['api.js', 'dom.js', 'player.js', 'timecode.js']],
      ['/r/some-token-that-is-long-enough', 'review.js', ['api.js', 'dom.js', 'player.js', 'timecode.js']],
    ]) {
      const res = await fetch(srv.base + url);
      assert.equal(res.headers.get('cache-control'), 'no-cache', url);
      const html = await res.text();
      const paths = assetPaths(html);
      const prefix = paths[0].match(/^\/a\/[0-9a-f]+\//)[0];
      assert.ok(paths.every((p) => p.startsWith(prefix)), 'one build id per page');
      assert.ok(paths.includes(`${prefix}css/styles.css`));
      assert.match(html, new RegExp(`<script type="module" src="${prefix}js/${entry}"></script>`));
      for (const mod of graph) {
        assert.match(html, new RegExp(`<link rel="modulepreload" href="${prefix}js/${mod}">`), `${url} preloads ${mod}`);
      }
      assert.equal(html.includes('?v='), false);
    }
  });

  test('current build-id assets are immutable and old build ids get the current file uncached', async () => {
    const html = await (await fetch(`${srv.base}/`)).text();
    const prefix = assetPaths(html)[0].match(/^\/a\/[0-9a-f]+\//)[0];
    const current = await fetch(`${srv.base}${prefix}js/player.js`);
    assert.equal(current.status, 200);
    assert.equal(current.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(current.headers.get('content-type'), /javascript/);
    const body = await current.text();

    const css = await fetch(`${srv.base}${prefix}css/styles.css`);
    assert.equal(css.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    await css.arrayBuffer();

    const stale = await fetch(`${srv.base}/a/0000000000ff/js/player.js`);
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('cache-control'), 'no-cache');
    assert.equal(await stale.text(), body);

    assert.equal((await fetch(`${srv.base}${prefix}js/missing.js`)).status, 404);
    assert.equal((await fetch(`${srv.base}${prefix}robots.txt`)).status, 404, 'only js and css live under the build id');
  });
});

describe('rate limiting', () => {
  test('login attempts are limited per IP', async () => {
    const srv = await startServer({ loginMax: 3 });
    try {
      const c = client(srv.base);
      const statuses = [];
      for (let i = 0; i < 5; i += 1) {
        statuses.push((await c.post('/api/auth/login', { json: { email: 'a@example.com', password: 'whatever-pw' } })).status);
      }
      assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
    } finally {
      await srv.close();
    }
  });
});

describe('configuration', () => {
  test('production requires a strong SESSION_SECRET', async () => {
    const { getConfig } = await import('../src/config.js');
    const prev = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    try {
      assert.throws(() => getConfig({ env: 'production' }), /SESSION_SECRET must be set/);
      assert.throws(() => getConfig({ env: 'production', sessionSecret: 'short' }), /at least 32/);
      assert.ok(getConfig({ env: 'development' }).ephemeralSecret);
    } finally {
      if (prev !== undefined) process.env.SESSION_SECRET = prev;
    }
  });

  test('registration can be enabled', async () => {
    const srv = await startServer({ allowRegistration: true });
    try {
      await setupEditor(srv.base);
      const res = await client(srv.base).post('/api/auth/register', { json: { email: 'b@example.com', name: 'B', password: PASSWORD } });
      assert.equal(res.status, 201);
      const dup = await client(srv.base).post('/api/auth/register', { json: { email: 'B@example.com', name: 'B', password: PASSWORD } });
      assert.equal(dup.status, 409);
    } finally {
      await srv.close();
    }
  });
});

describe('demo seed', () => {
  test('creates fictional demo data and share links', async () => {
    const srv = await startServer();
    try {
      const { seed } = await import('../scripts/seed.js');
      const result = seed({ config: srv.config, db: srv.db, password: PASSWORD, log: () => {} });
      assert.equal(result.links.length, 2);
      const again = seed({ config: srv.config, db: srv.db, password: PASSWORD, log: () => {} });
      assert.equal(again, null, 'idempotent without --reset');

      const c = client(srv.base);
      await c.post('/api/auth/login', { json: { email: 'demo@example.com', password: PASSWORD } });
      const { data } = await c.get('/api/projects');
      assert.equal(data.projects.length, 2);
      const review = await client(srv.base).get(`/api/review/${result.links[0].token}`);
      assert.equal(review.data.versions.length, 2);
      assert.ok(fs.existsSync(path.join(srv.config.uploadDir)));

      const reset = seed({ config: srv.config, db: srv.db, password: PASSWORD, reset: true, log: () => {} });
      assert.ok(reset);
      assert.equal(fs.readdirSync(srv.config.uploadDir).length, 3, 'old demo files removed on reset');
    } finally {
      await srv.close();
    }
  });
});
