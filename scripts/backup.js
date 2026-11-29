#!/usr/bin/env node
/**
 * Create a consistent copy of the SQLite database while the app is running.
 *
 *   npm run backup                 # -> DATA_DIR/backups/open-video-review-<timestamp>.db
 *   npm run backup -- ./my-backup.db
 *
 * Uploaded videos in DATA_DIR/uploads are plain files: copy them with rsync or
 * your usual backup tool.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadDotEnv, getConfig } from '../src/config.js';

loadDotEnv();
const config = getConfig();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const target = path.resolve(process.argv[2] || path.join(config.dataDir, 'backups', `open-video-review-${stamp}.db`));

if (!fs.existsSync(config.dbFile)) {
  console.error(`Database not found at ${config.dbFile}`);
  process.exit(1);
}
if (fs.existsSync(target)) {
  console.error(`Refusing to overwrite existing file ${target}`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(target), { recursive: true });
const db = new DatabaseSync(config.dbFile);
db.prepare('VACUUM INTO ?').run(target);
db.close();
console.log(`Backup written to ${target}`);
