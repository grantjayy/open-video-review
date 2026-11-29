#!/usr/bin/env node
/**
 * Seed the database with fictional demo data.
 *
 *   npm run seed            # create demo data (skips if the demo user exists)
 *   npm run seed -- --reset # delete the demo user's data and recreate it
 *
 * The demo password is read from DEMO_PASSWORD or generated randomly and
 * printed once. Refuses to run with NODE_ENV=production unless --force.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv, getConfig } from '../src/config.js';
import { openDatabase, transaction } from '../src/db.js';
import { hashPassword, randomToken, sha256 } from '../src/lib/security.js';

export function seed({ config, db, password, reset = false, log = console.log }) {
  const data = JSON.parse(fs.readFileSync(path.join(config.rootDir, 'demo', 'seed-data.json'), 'utf8'));
  const demoVideo = path.join(config.rootDir, 'demo', 'demo-video.mp4');

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(data.user.email);
  if (existing && !reset) {
    log(`Demo user ${data.user.email} already exists. Use --reset to recreate the demo data.`);
    return null;
  }

  fs.mkdirSync(config.uploadDir, { recursive: true });

  const result = transaction(db, () => {
    if (existing) {
      const files = db.prepare(`SELECT ver.file_name FROM versions ver JOIN projects p ON p.id = ver.project_id
        WHERE p.owner_id = ? AND ver.file_name IS NOT NULL`).all(existing.id);
      for (const f of files) fs.rmSync(path.join(config.uploadDir, f.file_name), { force: true });
      db.prepare('DELETE FROM users WHERE id = ?').run(existing.id);
    }

    const userId = Number(db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)')
      .run(data.user.email, data.user.name, hashPassword(password)).lastInsertRowid);

    const links = [];
    for (const p of data.projects) {
      const projectId = Number(db.prepare('INSERT INTO projects (owner_id, title, client_name, description, status) VALUES (?, ?, ?, ?, ?)')
        .run(userId, p.title, p.clientName, p.description, p.status).lastInsertRowid);

      for (const v of p.versions) {
        const fileName = `${randomToken(18)}.mp4`;
        fs.copyFileSync(demoVideo, path.join(config.uploadDir, fileName));
        const size = fs.statSync(demoVideo).size;
        const versionId = Number(db.prepare(`INSERT INTO versions (project_id, label, file_name, original_name, mime, size, fps)
          VALUES (?, ?, ?, ?, 'video/mp4', ?, ?)`).run(projectId, v.label, fileName, 'demo-video.mp4', size, v.fps).lastInsertRowid);

        for (const c of v.comments) {
          const commentId = Number(db.prepare(`INSERT INTO comments (version_id, author_name, author_type, author_user_id, body, time_start, time_end, resolved)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(versionId, c.author, c.role, c.role === 'editor' ? userId : null,
            c.body, c.start, c.end ?? null, c.resolved ? 1 : 0).lastInsertRowid);
          for (const r of c.replies || []) {
            db.prepare(`INSERT INTO comments (version_id, parent_id, author_name, author_type, author_user_id, body, time_start)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(versionId, commentId, r.author, r.role, r.role === 'editor' ? userId : null, r.body, c.start);
          }
        }
        if (v.decision) {
          db.prepare('INSERT INTO decisions (version_id, author_name, decision, note) VALUES (?, ?, ?, ?)')
            .run(versionId, v.decision.author, v.decision.decision, v.decision.note);
        }
      }

      const token = randomToken(32);
      db.prepare(`INSERT INTO share_links (project_id, label, token_hash, token_hint, allow_download, can_comment)
        VALUES (?, 'Demo client link', ?, ?, 1, 1)`).run(projectId, sha256(token), token.slice(0, 6));
      links.push({ title: p.title, token });
    }
    return { userId, links, email: data.user.email };
  });

  return result;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  loadDotEnv();
  const args = new Set(process.argv.slice(2));
  const config = getConfig();
  if (config.env === 'production' && !args.has('--force')) {
    console.error('Refusing to seed demo data in production. Pass --force if you really want this.');
    process.exit(1);
  }
  const password = process.env.DEMO_PASSWORD || randomToken(12);
  const db = openDatabase(config.dbFile);
  const result = seed({ config, db, password, reset: args.has('--reset') });
  db.close();
  if (result) {
    const base = config.publicUrl || `http://localhost:${config.port}`;
    console.log('\nDemo data created ✔\n');
    console.log(`  Sign in at ${base}`);
    console.log(`  Email:    ${result.email}`);
    console.log(`  Password: ${process.env.DEMO_PASSWORD ? '(value of DEMO_PASSWORD)' : password}`);
    console.log('\n  Client review links (shown only now):');
    for (const l of result.links) console.log(`  - ${l.title}\n    ${base}/r/${l.token}`);
    console.log('');
  }
}
