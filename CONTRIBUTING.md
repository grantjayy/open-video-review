# Contributing to Open Video Review

Thanks for your interest in improving Open Video Review! Bug reports, docs fixes, translations and code are all welcome.

## Ground rules

- Be kind — see the [Code of Conduct](CODE_OF_CONDUCT.md).
- **Security issues go through [SECURITY.md](SECURITY.md)**, never public issues.
- Never include real client data, share links, passwords, API keys or private business information in issues, PRs, tests or fixtures. Use `example.com` addresses and fictional names.

## Getting started

```bash
git clone https://github.com/<you>/open-video-review.git
cd open-video-review
npm install
npm run seed      # optional demo data
npm run dev
```

Requirements: Node.js 22.13+ (Node 24 recommended). No other services are needed.

## Workflow

1. Look for an existing issue or open one to discuss larger changes before you start.
2. Fork the repo and create a branch: `feat/range-comments`, `fix/upload-timeout`, `docs/nginx`.
3. Make your change with tests.
4. Run `npm run check` (lint + tests). CI runs the same on Linux, Windows and macOS.
5. Open a pull request using the template. Keep PRs focused — one topic per PR.

### Commit messages

We follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add drawing annotations on frames
fix: keep playhead in sync after seeking on Safari
docs: add Caddy example
```

## Code guidelines

- **Plain JavaScript (ES modules)**, no build step. Keep the frontend framework-free.
- **Keep runtime dependencies minimal.** Adding a dependency needs a good reason in the PR description.
- **Security checklist for every change:**
  - Render user content with `textContent` (use the `h()` helper in `public/js/dom.js`). Never use `innerHTML` with user data.
  - Validate every input with `src/lib/validate.js`.
  - Scope every database query to the current user (`owner_id`) or to the share link's project.
  - Use parameterised SQL only (`db.prepare(...).run(?)`).
  - State-changing editor endpoints must go through `requireAuth` (CSRF check).
- Formatting is enforced by ESLint and `.editorconfig` (2 spaces, LF, semicolons, single quotes).
- Database changes: **append** a new migration to `MIGRATIONS` in `src/db.js`; never edit a released one.

## Tests

- Tests use the built-in `node:test` runner — no extra framework.
- `test/unit.test.js` covers pure helpers; `test/api.test.js` spins up isolated app instances on random ports with temporary data directories.
- Every bug fix should come with a test that fails without the fix.

```bash
npm test
npm run test:coverage
```

## Documentation

Update `README.md`, files in `docs/` and `CHANGELOG.md` (under **Unreleased**) when behaviour changes.

## Releasing (maintainers)

1. Update `CHANGELOG.md` and bump `version` in `package.json`.
2. Tag: `git tag v0.x.y && git push --tags`.
3. Create a GitHub release with the changelog section.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
