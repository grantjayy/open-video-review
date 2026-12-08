import path from 'node:path';
import express from 'express';
import { securityHeaders, sameOriginGuard } from './lib/security.js';
import { loadSession } from './lib/auth.js';
import { redactPath } from './lib/http.js';
import { authRoutes } from './routes/auth.js';
import { projectRoutes } from './routes/projects.js';
import { reviewRoutes } from './routes/review.js';

/**
 * Build the Express application. Kept free of side effects (no listen)
 * so tests can create isolated instances.
 */
export function createApp({ config, db, logger = console }) {
  const app = express();
  const publicDir = path.join(config.rootDir, 'public');

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy ? 1 : false);
  app.set('json spaces', 0);

  app.use(securityHeaders(config));

  if (config.logRequests) {
    app.use((req, res, next) => {
      const started = Date.now();
      res.on('finish', () => {
        logger.log(`${req.method} ${redactPath(req.originalUrl)} ${res.statusCode} ${Date.now() - started}ms`);
      });
      next();
    });
  }

  app.get('/healthz', (req, res) => res.json({ status: 'ok' }));

  // API
  const api = express.Router();
  api.use(sameOriginGuard());
  api.use(express.json({ limit: '64kb' }));
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  api.use(loadSession(db));
  api.use('/auth', authRoutes({ db, config }));
  api.use('/review', reviewRoutes({ db, config }));
  api.use(projectRoutes({ db, config }));
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use('/api', api);

  // Pages
  app.get('/r/:token', (req, res) => res.sendFile(path.join(publicDir, 'review.html')));
  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'app.html')));
  // max-age=0 with ETags: each load costs a 304 per file, but an update shows on the next
  // reload. A 1h max-age kept phones on an old player.js for an hour after a release.
  app.use(express.static(publicDir, { index: false, maxAge: 0 }));
  app.use((req, res) => res.status(404).sendFile(path.join(publicDir, '404.html')));

  // Errors: never leak stack traces to clients.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    if (err.type === 'entity.parse.failed') status = 400;
    if (err.type === 'entity.too.large') status = 413;
    const expose = err.expose || status < 500;
    if (status >= 500) logger.error(err);
    if (res.headersSent) return res.end();
    return res.status(status).json({ error: expose ? err.message : 'Internal server error.' });
  });

  return app;
}
