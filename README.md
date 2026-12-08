<div align="center">

# 🎬 Open Video Review

**Self-hosted, open-source video review for editors and creative agencies.**
Share a link, let clients pause on any frame and leave timestamped notes — no client accounts, no per-seat pricing.

[![CI](https://github.com/pesenlimedia/open-video-review/actions/workflows/ci.yml/badge.svg)](https://github.com/pesenlimedia/open-video-review/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-7b6cff.svg)](LICENSE)
![Node.js](https://img.shields.io/badge/node-%3E%3D22.13-3ccf91)
![Dependencies](https://img.shields.io/badge/runtime%20deps-1-informational)

[Features](#features) · [Quick start](#quick-start) · [Docs](#documentation) · [Security](#security) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md)

</div>

---

![Client review page with timeline markers and timestamped comments](docs/images/client-review.jpg)

## Why?

Revision rounds by email are painful: *"at around 0:40, the second shot… no, the other one"*. Open Video Review turns vague feedback into **frame-accurate, actionable notes** that editors can tick off one by one — and export straight into their NLE as timeline markers.

It is designed to be **simple to host** (one Node.js process, one SQLite file, one runtime dependency) and **safe to expose** to clients on the internet.

## Features

**For editors**
- 📁 Projects with multiple **versions** (v1, v2, …) — upload MP4 / MOV / WebM or link an HTTPS video URL
- 🔗 **Share links** per project with optional **password**, **expiry date**, **view-only** mode and **download** permission — revocable at any time
- ✅ Resolve / reopen notes, reply to clients, delete comments
- 📤 **Export notes** as CSV (Excel), **EDL markers for DaVinci Resolve**, plain-text checklist or JSON
- 🚦 Project status: *Draft → In review → Changes requested → Approved*
- 👥 Multiple editor accounts; every project is private to its owner

**For clients** (no account needed)
- ▶️ Smooth player with **frame stepping**, timecode display (`HH:MM:SS:FF`) and one-tap speeds from 1× to 4× (remembered per browser)
- 📝 **Timestamped comments** — single frame or **in/out range** — with markers on the timeline
- 💬 Threaded replies, version switcher
- 👍 One-click **Approve** or **Request changes**
- 📱 Phone first — the link opens fast and starts playing; video, controls, speeds and comment box fit on one screen

**Keyboard shortcuts**

| Key | Action |
| --- | --- |
| `Space` / `K` | Play / pause |
| `←` / `→` | Previous / next frame |
| `Shift` + `←` / `→` | Back / forward 1 second |
| `J` / `L` | Back / forward 5 seconds |
| `I` / `O` | Set in / out point for a range comment |
| `C` | Focus the comment box (pauses and stamps the frame) |
| `Enter` / `Shift` + `Enter` | Send comment / new line |
| `>` / `<` | Faster / slower playback |
| `M` / `F` | Mute / fullscreen |

## Quick start

**Requirements:** Node.js **22.13+** (uses the built-in `node:sqlite` module — no native build tools needed).

```bash
git clone https://github.com/pesenlimedia/open-video-review.git
cd open-video-review
npm install
cp .env.example .env          # optional for local development
npm run seed                  # optional: fictional demo data + demo login
npm start
```

Open <http://localhost:3000>. On first start you are asked to create the first editor account (or sign in with the demo account printed by `npm run seed`).

### Docker

```bash
cp .env.example .env
# set SESSION_SECRET in .env (at least 32 random characters)
docker compose up -d
```

See **[docs/INSTALLATION.md](docs/INSTALLATION.md)** for production deployment behind a reverse proxy (Caddy / nginx), HTTPS, backups and upgrades.

## How it works

1. **Create a project** and upload a cut (or paste an HTTPS video URL).
2. Click **Share** → choose password / expiry / permissions → copy the link.
3. The client opens the link, pauses on a frame and writes a note. The note is stored with its exact timecode.
4. You see markers on the timeline, reply, **resolve** each note and upload **v2**.
5. Export notes as **EDL** and import them as markers in DaVinci Resolve (*Timeline → Import → Timeline Markers from EDL*) — or as CSV for spreadsheets.
6. The client clicks **Approve**. Done. 🎉

## Configuration

All settings are environment variables (or a `.env` file). The most important ones:

| Variable | Default | Description |
| --- | --- | --- |
| `SESSION_SECRET` | — | **Required in production.** ≥ 32 random characters. |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Listen address. Use `HOST=0.0.0.0` in containers. |
| `PUBLIC_URL` | derived | Base URL used in generated share links, e.g. `https://review.example.com`. |
| `DATA_DIR` | `./data` | SQLite database and uploaded videos. **Back this up.** |
| `MAX_UPLOAD_MB` | `2048` | Maximum upload size. |
| `SECURE_COOKIES` | `false` | Set `true` behind HTTPS (Secure cookies + HSTS). |
| `TRUST_PROXY` | `false` | Set `true` behind a reverse proxy. |
| `ALLOW_REGISTRATION` | `false` | Allow self-service editor sign-up. |

The full list with explanations is in [`.env.example`](.env.example).

## Documentation

- 📦 [Installation & deployment](docs/INSTALLATION.md)
- 🧩 [Architecture](docs/ARCHITECTURE.md)
- 🔌 [HTTP API reference](docs/API.md)
- 🗺️ [Roadmap](ROADMAP.md)
- 📝 [Changelog](CHANGELOG.md)

## Security

Security is a first-class feature because review links are shared with people outside your organisation:

- Passwords hashed with **scrypt** (per-user salt, constant-time comparison)
- Share-link tokens are 256-bit random values; **only their SHA-256 hash is stored** — a leaked database does not leak working links
- Password-protected links use short-lived, HMAC-signed, `HttpOnly` + `SameSite=Strict` cookies
- **CSRF** protection (per-session token + Origin check), **rate limiting** on login, unlock and comment endpoints
- Strict **Content-Security-Policy**, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (share tokens never leak via Referer), `nosniff`
- Uploads are validated by **magic bytes**, size-limited, stored under random names outside the web root and streamed with authorization checks
- All user content is rendered with `textContent` — **no `innerHTML`** — so stored comments cannot inject scripts
- Every query is scoped to the owner or to the share link's project (no IDOR)
- Share tokens are redacted from request logs; CSV exports are protected against formula injection

Found a vulnerability? Please follow [SECURITY.md](SECURITY.md) — do not open a public issue.

## Development

```bash
npm run dev        # restart on file changes
npm test           # unit + integration tests (node:test)
npm run lint       # ESLint
npm run check      # lint + tests
```

There is no frontend build step: the UI is plain ES modules in [`public/`](public). See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## Tech stack

Node.js · Express 5 · SQLite (`node:sqlite`) · vanilla JavaScript & CSS · `node:test` · GitHub Actions

## License

[MIT](LICENSE) © Pesenli Media and Open Video Review contributors.

The bundled demo clip (`demo/demo-video.mp4`) is a synthetic test pattern generated with FFmpeg and is released under the same license. All demo names and companies are fictional.
