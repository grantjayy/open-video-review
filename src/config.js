import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Minimal .env loader (no dependency). Existing process.env values win.
 * Supports KEY=value, quoted values and # comments.
 */
export function loadDotEnv(file = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Build the runtime configuration. `overrides` is used by tests.
 */
export function getConfig(overrides = {}) {
  const env = process.env;
  const dataDir = path.resolve(ROOT_DIR, overrides.dataDir ?? env.DATA_DIR ?? './data');
  const config = {
    rootDir: ROOT_DIR,
    env: overrides.env ?? env.NODE_ENV ?? 'development',
    host: overrides.host ?? env.HOST ?? '127.0.0.1',
    port: overrides.port ?? int(env.PORT, 3000),
    publicUrl: (overrides.publicUrl ?? env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
    dataDir,
    uploadDir: path.join(dataDir, 'uploads'),
    dbFile: overrides.dbFile ?? path.join(dataDir, 'open-video-review.db'),
    sessionSecret: overrides.sessionSecret ?? env.SESSION_SECRET ?? '',
    secureCookies: overrides.secureCookies ?? bool(env.SECURE_COOKIES, false),
    trustProxy: overrides.trustProxy ?? bool(env.TRUST_PROXY, false),
    allowRegistration: overrides.allowRegistration ?? bool(env.ALLOW_REGISTRATION, false),
    maxUploadBytes: (overrides.maxUploadMb ?? int(env.MAX_UPLOAD_MB, 2048)) * 1024 * 1024,
    sessionTtlMs: (overrides.sessionTtlDays ?? int(env.SESSION_TTL_DAYS, 14)) * 24 * 60 * 60 * 1000,
    rateLimit: {
      loginMax: overrides.loginMax ?? int(env.RATE_LIMIT_LOGIN_MAX, 10),
      commentMax: overrides.commentMax ?? int(env.RATE_LIMIT_COMMENT_MAX, 30),
    },
    logRequests: overrides.logRequests ?? bool(env.LOG_REQUESTS, true),
  };

  if (!config.sessionSecret) {
    if (config.env === 'production') {
      throw new Error('SESSION_SECRET must be set in production (use at least 32 random characters).');
    }
    // Development fallback: random per process, sessions reset on restart.
    config.sessionSecret = cryptoRandom();
    config.ephemeralSecret = true;
  } else if (config.sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters long.');
  }

  return config;
}

function cryptoRandom() {
  // Lazy import to keep this module dependency-free at top level.
  return globalThis.crypto.getRandomValues(new Uint8Array(32)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
}
