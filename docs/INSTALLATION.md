# Installation & deployment

This guide covers local development, a production install with Node.js, Docker, reverse proxies, backups and upgrades.

- [Requirements](#requirements)
- [Local development](#local-development)
- [Production with Node.js](#production-with-nodejs)
- [Production with Docker](#production-with-docker)
- [Reverse proxy & HTTPS](#reverse-proxy--https)
- [Creating accounts](#creating-accounts)
- [Demo data](#demo-data)
- [Backups](#backups)
- [Upgrading](#upgrading)
- [Troubleshooting](#troubleshooting)

## Requirements

| | Minimum | Notes |
| --- | --- | --- |
| Node.js | 22.13 | Uses the built-in `node:sqlite` module. Node 24 LTS recommended. |
| Disk | depends on videos | Uploaded files are stored as-is in `DATA_DIR/uploads`. |
| RAM | ~100 MB | Uploads and playback are streamed, never buffered in memory. |

No database server, no native compilation, no FFmpeg required.

## Local development

```bash
git clone https://github.com/pesenlimedia/open-video-review.git
cd open-video-review
npm install
npm run seed     # optional – creates fictional demo projects and prints a login
npm run dev      # http://localhost:3000, restarts on changes
```

Without a `SESSION_SECRET`, a random secret is generated on each start (you will be signed out after restarts). That is fine for development.

## Production with Node.js

1. **Install** on the server:

   ```bash
   git clone https://github.com/pesenlimedia/open-video-review.git /opt/open-video-review
   cd /opt/open-video-review
   npm ci --omit=dev
   cp .env.example .env
   ```

2. **Configure** `.env`:

   ```ini
   NODE_ENV=production
   HOST=127.0.0.1
   PORT=3000
   PUBLIC_URL=https://review.example.com
   SESSION_SECRET=<output of the command below>
   SECURE_COOKIES=true
   TRUST_PROXY=true
   DATA_DIR=/var/lib/open-video-review
   ```

   Generate a secret:

   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```

3. **Run as a service** (systemd example, `/etc/systemd/system/open-video-review.service`):

   ```ini
   [Unit]
   Description=Open Video Review
   After=network.target

   [Service]
   Type=simple
   User=ovr
   WorkingDirectory=/opt/open-video-review
   ExecStart=/usr/bin/node src/server.js
   Restart=on-failure
   NoNewPrivileges=true
   ProtectSystem=strict
   ReadWritePaths=/var/lib/open-video-review
   PrivateTmp=true

   [Install]
   WantedBy=multi-user.target
   ```

   ```bash
   sudo useradd --system --home /var/lib/open-video-review --create-home ovr
   sudo systemctl daemon-reload
   sudo systemctl enable --now open-video-review
   ```

4. Open `https://review.example.com` and create the first editor account on the setup screen. **Do this immediately after deploying**: until the first account exists, anyone who can reach the instance could claim it. Alternatively, create the account from the CLI before exposing the service (see [Creating accounts](#creating-accounts)).

## Production with Docker

```bash
cp .env.example .env
# Edit .env: set SESSION_SECRET, PUBLIC_URL, SECURE_COOKIES=true, TRUST_PROXY=true
docker compose up -d --build
docker compose logs -f
```

Data is stored in the named volume `ovr-data` (`/app/data` in the container). The image runs as the unprivileged `node` user and includes a health check (`/healthz`).

Create an account from the CLI inside the container:

```bash
docker compose exec -e OVR_PASSWORD='a-long-password' open-video-review \
  node scripts/create-user.js --email you@example.com --name "Your Name"
```

## Reverse proxy & HTTPS

Always serve Open Video Review over HTTPS in production. Allow large request bodies for uploads and disable request buffering so uploads stream straight to the app.

**Caddy** (automatic HTTPS):

```caddyfile
review.example.com {
    request_body {
        max_size 2GB
    }
    reverse_proxy 127.0.0.1:3000
}
```

**nginx**:

```nginx
server {
    listen 443 ssl http2;
    server_name review.example.com;

    # ssl_certificate / ssl_certificate_key …

    client_max_body_size 2g;
    proxy_request_buffering off;
    proxy_read_timeout 3600s;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

With a proxy in front, set `TRUST_PROXY=true` so rate limiting uses the real client IP, and `SECURE_COOKIES=true`.

## Creating accounts

- **Setup screen:** the very first account can be created in the browser.
- **CLI** (works any time, password is prompted without echo or read from `OVR_PASSWORD`):

  ```bash
  npm run user:create -- --email editor@example.com --name "Editor Name"
  ```

- **Self-registration:** set `ALLOW_REGISTRATION=true` (off by default).

## Demo data

```bash
npm run seed            # creates demo@example.com with fictional projects
npm run seed -- --reset # recreate the demo data
```

The password comes from `DEMO_PASSWORD` or is generated and printed once, together with demo client links. Seeding is refused when `NODE_ENV=production` unless `--force` is passed. All demo content is fictional; the demo clip is a synthetic FFmpeg test pattern.

## Backups

Everything lives in `DATA_DIR`:

```
data/
├── open-video-review.db       # SQLite database (WAL mode)
├── open-video-review.db-wal
└── uploads/                   # video files with random names
```

Create a consistent copy of the database while the app keeps running (uses SQLite's `VACUUM INTO`), then copy the video files:

```bash
npm run backup                              # -> data/backups/open-video-review-<timestamp>.db
npm run backup -- /backups/ovr-latest.db    # custom target (never overwrites)
rsync -a data/uploads/ /backups/ovr-uploads/
```

To restore, stop the app, replace `open-video-review.db` (delete any `-wal`/`-shm` files) and copy `uploads/` back.

## Upgrading

```bash
git pull
npm ci --omit=dev
sudo systemctl restart open-video-review   # or: docker compose up -d --build
```

Database migrations run automatically on start. Read the [CHANGELOG](../CHANGELOG.md) before upgrading across minor versions and back up `DATA_DIR` first.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `SESSION_SECRET must be set in production` | Set a 32+ character `SESSION_SECRET`. |
| Signed out after every restart | Set `SESSION_SECRET` (a random one is used otherwise). |
| `413 File is too large` | Increase `MAX_UPLOAD_MB` **and** your proxy's body size limit. |
| Video does not play | The browser must support the codec. Use H.264/AAC MP4 for maximum compatibility; ProRes `.mov` files do not play in most browsers. |
| Share links point to `localhost` | Set `PUBLIC_URL`. |
| Everyone shares one rate limit | Set `TRUST_PROXY=true` behind a proxy. |
| `ExperimentalWarning: SQLite` | Harmless on Node 22; the module is stable in newer releases. |
