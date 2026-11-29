/**
 * Small, explicit validation helpers. Each returns the cleaned value or
 * throws a ValidationError that the error handler turns into HTTP 400.
 */
export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
    this.expose = true;
  }
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

// Strip ASCII control characters except tab/newline/carriage return.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function text(value, field, { min = 0, max = 255, required = true, multiline = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${field} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string.`);
  let cleaned = value.replace(CONTROL_CHARS, '');
  if (!multiline) cleaned = cleaned.replace(/[\r\n\t]+/g, ' ');
  cleaned = cleaned.trim();
  if (required && cleaned.length < Math.max(1, min)) {
    throw new ValidationError(`${field} must be at least ${Math.max(1, min)} characters.`);
  }
  if (cleaned.length > max) throw new ValidationError(`${field} must be at most ${max} characters.`);
  return cleaned;
}

export function email(value) {
  const v = text(value, 'Email', { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new ValidationError('Email is invalid.');
  return v;
}

export function password(value) {
  if (typeof value !== 'string') throw new ValidationError('Password is required.');
  if (value.length < 10) throw new ValidationError('Password must be at least 10 characters.');
  if (value.length > 256) throw new ValidationError('Password must be at most 256 characters.');
  return value;
}

export function number(value, field, { min = -Infinity, max = Infinity, required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ValidationError(`${field} is required.`);
    return null;
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw new ValidationError(`${field} must be a number.`);
  if (n < min || n > max) throw new ValidationError(`${field} must be between ${min} and ${max}.`);
  return n;
}

export function id(value, field = 'id') {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(404, `${field} not found.`);
  return n;
}

export function oneOf(value, field, allowed) {
  if (!allowed.includes(value)) throw new ValidationError(`${field} must be one of: ${allowed.join(', ')}.`);
  return value;
}

export function httpsUrl(value, field = 'URL') {
  const v = text(value, field, { max: 2048 });
  let url;
  try {
    url = new URL(v);
  } catch {
    throw new ValidationError(`${field} is not a valid URL.`);
  }
  if (url.protocol !== 'https:') throw new ValidationError(`${field} must use https://`);
  if (url.username || url.password) throw new ValidationError(`${field} must not contain credentials.`);
  return url.toString();
}

export function bool(value) {
  return value === true || value === 'true' || value === 1 || value === '1' || value === 'on';
}
