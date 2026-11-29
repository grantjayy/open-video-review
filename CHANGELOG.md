# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-11-29

### Added

- Editor accounts with first-run setup, optional self-registration and CLI user creation.
- Projects with multiple versions: video upload (MP4, MOV, WebM) or HTTPS video links.
- Review workspace: frame stepping, SMPTE timecode / clock display, playback speed, fullscreen, keyboard shortcuts.
- Timestamped single-frame and in/out range comments with timeline markers, replies and resolve / reopen.
- Share links with optional password, expiry, view-only mode and download permission; revocation.
- Client approval and change requests that update the project status.
- Exports: CSV, EDL markers (DaVinci Resolve), plain-text checklist and JSON.
- Security: scrypt password hashing, hashed share and session tokens, CSRF tokens, Origin checks, strict CSP and security headers, rate limiting, magic-byte upload validation, path-traversal safe storage.
- Fictional demo data (`npm run seed`) with a synthetic demo clip.
- Database backup script (`npm run backup`).
- Docker image and docker compose file.
- Automated tests (`node:test`), GitHub Actions CI, CodeQL and Dependabot.

[Unreleased]: https://github.com/pesenlimedia/open-video-review/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/pesenlimedia/open-video-review/releases/tag/v0.1.0
