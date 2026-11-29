# Roadmap

This roadmap shows the direction of the project. It is not a promise of dates — priorities shift with community feedback. Have an idea? Open a [feature request](https://github.com/pesenlimedia/open-video-review/issues/new/choose).

Legend: ✅ done · 🚧 in progress · 🗓️ planned · 💡 exploring

## v0.1 — Foundation ✅

- ✅ Projects, versions (upload or HTTPS link), multi-user editor accounts
- ✅ Frame-accurate player: frame stepping, SMPTE timecode, speed control, keyboard shortcuts
- ✅ Timestamped and range comments, replies, resolve / reopen
- ✅ Share links with password, expiry, view-only and download permissions; revocation
- ✅ Client approval / change requests with project status
- ✅ Exports: CSV, DaVinci Resolve EDL markers, TXT checklist, JSON
- ✅ Security baseline: scrypt, hashed tokens, CSRF, CSP, rate limiting, magic-byte upload validation
- ✅ Docker image, CI (Linux / Windows / macOS), CodeQL, Dependabot

## v0.2 — Better feedback 🗓️

- 🗓️ **Drawing annotations** on frames (arrows, boxes, freehand) stored with the comment
- 🗓️ **Email notifications** for new comments and approvals (SMTP, opt-in, digest mode)
- 🗓️ Clients can edit / delete their own comments for a short time window
- 🗓️ Comment attachments (reference images)
- 🗓️ Side-by-side **version compare** with synced playback
- 🗓️ Thumbnails / poster frames for projects and comments (optional FFmpeg)

## v0.3 — Team & workflow 🗓️

- 🗓️ **Workspaces / teams** with roles (owner, editor, viewer) and shared projects
- 🗓️ Activity log per project
- 🗓️ Webhooks (new comment, approved) for Slack, Discord, n8n, Zapier
- 🗓️ Premiere Pro marker export (XML) and Final Cut Pro (FCPXML)
- 🗓️ Per-project branding (logo, accent colour) on the client page
- 🗓️ **Internationalisation (i18n)** — English and Turkish first, community translations welcome

## v0.4 — Scale & media 💡

- 💡 S3-compatible object storage for uploads (MinIO, R2, S3) with signed URLs
- 💡 Automatic proxy transcoding (H.264 / HLS) for large or unsupported files
- 💡 Resumable uploads (tus protocol)
- 💡 PostgreSQL support for larger multi-instance deployments
- 💡 Audio waveform on the timeline

## Ongoing

- Accessibility (WCAG 2.2 AA) audits
- Performance on low-end mobile devices
- Security reviews and dependency updates
- Documentation and deployment recipes (Coolify, CapRover, Kubernetes)

## Non-goals

- A full online video editor
- Hosting/CDN service — Open Video Review stays self-hosted and simple
