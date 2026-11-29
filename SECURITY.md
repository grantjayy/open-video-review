# Security Policy

Open Video Review is exposed to people outside your organisation (clients opening review links), so we take security reports seriously.

## Supported versions

| Version | Supported |
| --- | --- |
| latest `0.x` release | ✅ |
| older releases | ❌ — please upgrade |

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Use GitHub's private vulnerability reporting: go to the repository's **Security** tab → **Report a vulnerability**. This creates a private advisory visible only to the maintainers.

Please include:

- a description of the issue and its impact,
- steps to reproduce or a proof of concept,
- affected version / commit,
- any suggested fix.

Do not include real client data, real share links or credentials in your report.

## What to expect

- Acknowledgement within **5 working days**.
- An initial assessment within **10 working days**.
- A fix and coordinated disclosure as soon as reasonably possible. We are happy to credit you in the release notes unless you prefer to stay anonymous.

## Scope

In scope: the code in this repository (server, frontend, scripts, Docker image).

Out of scope: vulnerabilities in your own deployment configuration (e.g. missing HTTPS), denial of service through very large legitimate uploads, social engineering, and issues in third-party dependencies that are already publicly known (please report those upstream).

## Hardening checklist for operators

- Serve over **HTTPS** and set `SECURE_COOKIES=true`.
- Set a strong `SESSION_SECRET` (≥ 32 random characters) and keep `.env` out of version control.
- Create the first editor account immediately after deploying (or via `npm run user:create` before exposing the service).
- Keep `ALLOW_REGISTRATION=false` unless you need open sign-up.
- Set `TRUST_PROXY=true` only when running behind a trusted reverse proxy.
- Use expiring, password-protected share links for sensitive material and revoke links after approval.
- Back up `DATA_DIR` regularly and restrict file-system access to it.
- Keep Node.js and dependencies up to date (Dependabot is configured for this repository).

## Security design summary

See the *Security* section of the [README](README.md#security) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
