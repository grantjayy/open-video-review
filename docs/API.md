# HTTP API reference

All endpoints live under `/api`, accept and return JSON (except uploads, media and exports) and send `Cache-Control: no-store`. Errors look like `{ "error": "Human readable message" }`.

## Authentication model

| Area | Auth | CSRF |
| --- | --- | --- |
| `/api/auth/*` | session cookie `ovr_session` (HttpOnly, SameSite=Lax) | `X-CSRF-Token` on logout / password change |
| Editor endpoints | session cookie | **`X-CSRF-Token` header required** on every non-GET request |
| `/api/review/:token/*` | share-link token in the URL (+ unlock cookie if password-protected) | Origin check |

The CSRF token is returned by `GET /api/auth/state`, `POST /api/auth/login`, `/setup` and `/register`. All non-GET requests with a foreign `Origin` header are rejected.

## Auth

| Method & path | Body | Notes |
| --- | --- | --- |
| `GET /api/auth/state` | – | `{ setupRequired, allowRegistration, user, csrfToken }` |
| `POST /api/auth/setup` | `{ email, name, password }` | Only while no account exists. |
| `POST /api/auth/register` | `{ email, name, password }` | Only with `ALLOW_REGISTRATION=true`. |
| `POST /api/auth/login` | `{ email, password }` | Rate limited. |
| `POST /api/auth/logout` | – | |
| `POST /api/auth/password` | `{ currentPassword, newPassword }` | Signs out all other sessions. |

Passwords must be 10–256 characters.

## Projects

| Method & path | Body / query | Response |
| --- | --- | --- |
| `GET /api/projects` | – | `{ projects: [...] }` incl. `versionCount`, `openComments`, `totalComments`, `latestVersion` |
| `POST /api/projects` | `{ title, clientName?, description? }` | `201 { project }` |
| `GET /api/projects/:id` | – | `{ project, versions, shareLinks, decisions }` |
| `PATCH /api/projects/:id` | any of `title, clientName, description, status` | `{ project }` |
| `DELETE /api/projects/:id` | – | Deletes versions, files, comments and links. |

`status` ∈ `draft`, `in_review`, `changes_requested`, `approved`.

## Versions

| Method & path | Body / query | Notes |
| --- | --- | --- |
| `PUT /api/projects/:id/versions/upload?label=v2&fps=25&filename=cut.mp4` | raw video bytes | MP4 / MOV / WebM, verified by magic bytes. `201 { version }` |
| `POST /api/projects/:id/versions` | `{ label, externalUrl, fps? }` | `externalUrl` must be `https://`. |
| `PATCH /api/versions/:id` | `{ label?, fps? }` | |
| `DELETE /api/versions/:id` | – | Removes the file and comments. |
| `GET /api/versions/:id/media` | `?download=1` | Supports `Range`. External versions redirect (302). |

Example upload with curl:

```bash
curl -X PUT "https://review.example.com/api/projects/1/versions/upload?label=v2&fps=25&filename=cut.mp4" \
  -H "Content-Type: video/mp4" -H "X-CSRF-Token: $CSRF" -b "ovr_session=$SESSION" \
  --data-binary @cut.mp4
```

## Comments

| Method & path | Body | Notes |
| --- | --- | --- |
| `GET /api/versions/:id/comments` | – | Sorted by time. |
| `POST /api/versions/:id/comments` | `{ body, timeStart, timeEnd? }` or `{ body, parentId }` | Replies inherit the parent's time; one level of nesting. |
| `PATCH /api/comments/:id` | `{ resolved?, body? }` | `body` only for your own editor comments. |
| `DELETE /api/comments/:id` | – | Also deletes replies. |

Comment object:

```json
{
  "id": 7, "versionId": 3, "parentId": null,
  "authorName": "Alex", "authorType": "client",
  "body": "Logo earlier please", "timeStart": 1.2, "timeEnd": null,
  "resolved": false, "createdAt": "2026-11-29T10:00:00.000Z", "updatedAt": "…"
}
```

## Exports

`GET /api/versions/:id/export?format=csv|json|edl|txt` → file download.

- **csv** — UTF-8 with BOM, formula-injection safe
- **edl** — CMX3600 with `|C:… |M:… |D:…` marker metadata (DaVinci Resolve)
- **txt** — checklist
- **json** — structured, includes replies

## Share links

| Method & path | Body | Notes |
| --- | --- | --- |
| `POST /api/projects/:id/share-links` | `{ label?, password?, expiresInDays?, canComment?, allowDownload? }` | `201 { shareLink, url }` — **`url` is only returned here.** |
| `DELETE /api/share-links/:id` | – | Revokes the link. |

## Public review API

`:token` is the secret part of the share URL (`/r/:token`). Invalid, revoked and expired links all return the same `404`.

| Method & path | Body | Notes |
| --- | --- | --- |
| `GET /api/review/:token` | – | `{ requiresPassword: true }` or `{ requiresPassword: false, project, versions, permissions }` |
| `POST /api/review/:token/unlock` | `{ password }` | Sets a 12 h signed cookie. Rate limited. |
| `GET /api/review/:token/versions/:vid/comments` | – | |
| `POST /api/review/:token/versions/:vid/comments` | `{ authorName, body, timeStart, timeEnd? }` or `{ authorName, body, parentId }` | Requires `canComment`. Rate limited. |
| `POST /api/review/:token/versions/:vid/decision` | `{ authorName, decision, note? }` | `decision` ∈ `approved`, `changes_requested`; updates project status. |
| `GET /api/review/:token/versions/:vid/media` | `?download=1` | Download requires `allowDownload`. |

## Health

`GET /healthz` → `{ "status": "ok" }`
