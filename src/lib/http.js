/** Parse the Cookie header into an object (no dependency). */
export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key || key in out) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

/** Serialize a Set-Cookie value with safe defaults. */
export function serializeCookie(name, value, { maxAge, path = '/', httpOnly = true, sameSite = 'Lax', secure = false } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (maxAge !== undefined) {
    parts.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
    if (maxAge <= 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function appendCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', [cookie]);
  else res.setHeader('Set-Cookie', [...(Array.isArray(prev) ? prev : [prev]), cookie]);
}

/** Hide secrets (share tokens) from logs. */
export function redactPath(url) {
  return url
    .replace(/\/r\/[^/?#]+/, '/r/[redacted]')
    .replace(/\/api\/review\/[^/?#]+/, '/api/review/[redacted]');
}

/** Build the public base URL for links, preferring configuration. */
export function baseUrl(req, config) {
  if (config.publicUrl) return config.publicUrl;
  return `${req.protocol}://${req.get('host')}`;
}
