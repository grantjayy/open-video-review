# Architecture

Open Video Review is intentionally small: a single Node.js process serving a JSON API and a static, build-free frontend, with SQLite for storage.

```
┌──────────────────────── Browser ────────────────────────┐
│  app.html  (editor SPA)        review.html (client page)│
│      └── js/app.js                 └── js/review.js     │
│              └──── js/player.js (shared workspace) ──┘  │
│                     js/timecode.js (shared with server) │
└───────────────┬─────────────────────────────────────────┘
                │ fetch / XHR (JSON, raw upload, Range)
┌───────────────▼──────────── Node.js (Express 5) ────────┐
│ securityHeaders → sameOriginGuard → json → loadSession  │
│   /api/auth/*        routes/auth.js                     │
│   /api/review/:token routes/review.js   (public)        │
│   /api/projects …    routes/projects.js (requireAuth)   │
│ lib/: security · auth · media · export · store · validate│
└───────────────┬───────────────────────┬─────────────────┘
                │                       │
        data/open-video-review.db   data/uploads/<random>.mp4
           (node:sqlite, WAL)
```

## Directory layout

```
src/
  server.js          entry point (listen, graceful shutdown)
  app.js             createApp({ config, db }) – no side effects, used by tests
  config.js          env parsing, .env loader, production checks
  db.js              schema migrations (PRAGMA user_version)
  routes/            auth, projects (editor), review (client)
  lib/
    security.js      scrypt, tokens, HMAC signing, rate limiter, headers, origin guard
    auth.js          sessions + CSRF
    media.js         upload streaming, magic-byte sniffing, Range streaming
    export.js        CSV / JSON / EDL / TXT
    store.js         serializers + shared queries
    validate.js      input validation helpers
public/
  app.html, review.html, 404.html
  css/styles.css
  js/  api.js, dom.js, player.js, timecode.js, app.js, review.js
scripts/             seed.js, create-user.js
demo/                seed-data.json, demo-video.mp4 (synthetic)
test/                unit + integration tests (node:test)
```

## Data model

```
users ─┬─< sessions
       └─< projects ─┬─< versions ─┬─< comments (self-referencing parent_id for replies)
                     │             └─< decisions
                     └─< share_links
```

- **Times** are stored as seconds (`REAL`). Timecode is derived from the version's `fps`, so changing the frame rate never corrupts notes.
- **Share links** store `token_hash = sha256(token)` and a 6-character `token_hint` for display.
- **Sessions** store `sha256(token)` and a per-session CSRF token.

## Request flow: client comment

1. Browser `POST /api/review/:token/versions/:vid/comments`.
2. `sameOriginGuard` rejects foreign `Origin`s; rate limiter checks the IP.
3. `resolveLink` hashes the token, loads the link, checks `revoked` / `expires_at` / password cookie.
4. `linkVersion` ensures the version belongs to the link's project.
5. `insertComment` validates and inserts; the project's `updated_at` is touched.

## Design decisions

| Decision | Why |
| --- | --- |
| `node:sqlite` instead of a native driver | Zero native build steps on Windows/macOS/Linux and in CI. |
| Raw `PUT` uploads instead of multipart | No parser dependency, simple streaming with size limit and sniffing. |
| No frontend framework / bundler | Easy to read and contribute to; nothing to compile. |
| `textContent`-only DOM helper | XSS-safe by construction; enforced in code review. |
| Hash share tokens | A leaked DB or backup does not expose working review links. |
| One runtime dependency (Express) | Small attack surface and painless upgrades. |

## Scaling notes

A single instance comfortably serves small teams. The in-memory rate limiter and local file storage assume one process. For multiple instances, put rate limiting in the proxy and move uploads to shared/object storage (see [ROADMAP](../ROADMAP.md)).
