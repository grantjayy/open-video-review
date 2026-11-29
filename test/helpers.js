import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';

/** Minimal valid-looking MP4 header (ftyp box) followed by filler bytes. */
export function fakeMp4(size = 4096) {
  const buf = Buffer.alloc(size, 0);
  buf.writeUInt32BE(24, 0);
  buf.write('ftypisom', 4, 'latin1');
  buf.write('isomiso2avc1mp41', 8 + 4, 'latin1');
  return buf;
}

/**
 * Start an isolated app instance on a random port with a temporary data dir.
 */
export async function startServer(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovr-test-'));
  const config = getConfig({
    dataDir,
    env: 'test',
    sessionSecret: 'test-secret-test-secret-test-secret-0123',
    logRequests: false,
    loginMax: 1000,
    commentMax: 1000,
    ...overrides,
  });
  const db = openDatabase(config.dbFile);
  const app = createApp({ config, db, logger: { log() {}, error() {} } });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    config,
    db,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * A tiny cookie-aware HTTP client around fetch.
 */
export function client(base) {
  const jar = new Map();
  let csrf = null;
  async function request(method, url, { json, body, headers = {}, raw = false } = {}) {
    const h = { ...headers };
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (csrf && !['GET', 'HEAD'].includes(method) && !('X-CSRF-Token' in h)) h['X-CSRF-Token'] = csrf;
    let payload = body;
    if (json !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(json);
    }
    const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      const name = pair.slice(0, idx);
      const value = pair.slice(idx + 1);
      if (value === '' || /Max-Age=0/i.test(c)) jar.delete(name);
      else jar.set(name, value);
    }
    let data = null;
    if (!raw && (res.headers.get('content-type') || '').includes('application/json')) data = await res.json();
    if (data?.csrfToken) csrf = data.csrfToken;
    return { status: res.status, headers: res.headers, data, res };
  }
  return {
    jar,
    get csrf() { return csrf; },
    set csrf(v) { csrf = v; },
    get: (url, o) => request('GET', url, o),
    post: (url, o) => request('POST', url, o),
    put: (url, o) => request('PUT', url, o),
    patch: (url, o) => request('PATCH', url, o),
    del: (url, o) => request('DELETE', url, o),
  };
}

export const PASSWORD = 'correct-horse-battery';

export async function setupEditor(base, { email = 'editor@example.com', name = 'Test Editor' } = {}) {
  const c = client(base);
  const res = await c.post('/api/auth/setup', { json: { email, name, password: PASSWORD } });
  if (res.status !== 201) throw new Error(`setup failed: ${res.status} ${JSON.stringify(res.data)}`);
  return c;
}
