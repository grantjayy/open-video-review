import fs from 'node:fs';
import { loadDotEnv, getConfig } from './config.js';
import { openDatabase } from './db.js';
import { createApp } from './app.js';

loadDotEnv();
const config = getConfig();
fs.mkdirSync(config.uploadDir, { recursive: true });
const db = openDatabase(config.dbFile);
const app = createApp({ config, db });

const server = app.listen(config.port, config.host, () => {
  const url = config.publicUrl || `http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`;
  console.log(`Open Video Review is running at ${url}`);
  if (config.ephemeralSecret) {
    console.warn('Warning: SESSION_SECRET is not set. A temporary secret is used; sessions reset on restart.');
  }
});

// Long uploads must not be cut off by the default request timeout.
server.requestTimeout = 0;
server.headersTimeout = 60_000;

function shutdown(signal) {
  console.log(`${signal} received, shutting down…`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
