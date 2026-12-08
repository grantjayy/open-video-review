# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- The review page (`/r/:token`) ships its data and the `<video>` element in the HTML, so the video request starts while the page parses and the first load makes no API calls.
- Scripts and styles are served under `/a/<build id>/` with a one-year immutable cache and `modulepreload` links; HTML pages are revalidated on every load.
- The review page is laid out for phones first: title, video, timeline, controls, speeds and the comment box fit on the first screen; on tablets and desktops the comments sit in a scrolling side panel.
- Playback starts by itself (muted with a "Tap for sound" pill when the browser requires it).
- Playback speed is a row of one-tap buttons (1× to 4×); `>` and `<` step it. 0.5× was removed.
- The comment box is one row: `Enter` sends, `Shift`+`Enter` adds a line, playback resumes after sending, and the name is asked for inline once.
- New look: near-black surfaces, one amber accent, system fonts.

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
