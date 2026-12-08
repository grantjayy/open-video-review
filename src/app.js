import path from 'node:path';
import express from 'express';
import { securityHeaders, sameOriginGuard } from './lib/security.js';
import { loadSession } from './lib/auth.js';
import { redactPath } from './lib/http.js';
import { authRoutes } from './routes/auth.js';
import { projectRoutes } from './routes/projects.js';
import { reviewAccess, reviewRoutes } from './routes/review.js';
import { readAssets } from './lib/assets.js';
import { createPages } from './lib/pages.js';

const IMMUTABLE_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Build the Express application. Kept free of side effects (no listen)
 * so tests can create isolated instances.
 */
export function createApp({ config, db, logger = console }) {
  const app = express();
  const publicDir = path.join(config.rootDir, 'public');
  const assets = readAssets(publicDir);
  const pages = createPages({ publicDir, assets });
  const review = reviewAccess({ db, config });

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
  api.use('/review', reviewRoutes({ db, config, access: review }));
  api.use(projectRoutes({ db, config }));
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use('/api', api);

  // Pages: always revalidated, so a release reaches phones on the next load.
  const sendPage = (res, html) => res.set('Cache-Control', 'no-cache').type('html').send(html);
  app.get('/r/:token', (req, res) => sendPage(res, pages.review(review.pageBoot(req))));
  app.get('/', (req, res) => sendPage(res, pages.app));

  // Scripts and styles live under /a/<buildId>/ so they can be cached for a year with no
  // revalidation: any change under public/ changes the build id and with it every URL.
  // Relative module imports resolve under the same prefix.
  app.get('/a/:buildId/*file', (req, res, next) => {
    if (!['js', 'css'].includes(req.params.file[0])) return next();
    // A page loaded just before a restart still asks for the old build id. It gets the
    // current file, uncached, so it keeps working and the old URL never pins a stale copy.
    const options = req.params.buildId === assets.buildId
      ? { root: publicDir, maxAge: IMMUTABLE_MS, immutable: true }
      : { root: publicDir, cacheControl: false, headers: { 'Cache-Control': 'no-cache' } };
    return res.sendFile(req.params.file.join('/'), options, (err) => {
      if (err) next(err.status === 404 ? undefined : err);
    });
  });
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
