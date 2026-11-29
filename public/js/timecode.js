/**
 * Timecode helpers shared by the browser UI and the Node.js server.
 * Pure functions, no DOM or Node APIs.
 */

const pad = (n, len = 2) => String(Math.trunc(n)).padStart(len, '0');

/** Clamp and sanitize a frame rate. */
export function normalizeFps(fps) {
  const n = Number(fps);
  if (!Number.isFinite(n) || n <= 0) return 25;
  return Math.min(Math.max(n, 1), 240);
}

/** Convert seconds to a frame index (floor, robust to float error). */
export function secondsToFrames(seconds, fps) {
  const f = normalizeFps(fps);
  return Math.floor(Math.max(0, Number(seconds) || 0) * f + 1e-6);
}

/** Convert a frame index back to seconds (start of that frame). */
export function framesToSeconds(frames, fps) {
  return Math.max(0, Math.trunc(frames)) / normalizeFps(fps);
}

/**
 * SMPTE-style non-drop-frame timecode HH:MM:SS:FF.
 * Fractional rates (23.976, 29.97) are rounded to their nominal base.
 */
export function secondsToTimecode(seconds, fps) {
  const base = Math.round(normalizeFps(fps));
  const totalFrames = secondsToFrames(seconds, normalizeFps(fps));
  const frames = totalFrames % base;
  const totalSeconds = Math.floor(totalFrames / base);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(frames)}`;
}

/** Parse HH:MM:SS:FF, HH:MM:SS(.ms), MM:SS(.ms) or plain seconds. */
export function parseTimecode(input, fps) {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? input : null;
  const str = String(input ?? '').trim();
  if (!str) return null;
  if (/^\d+(\.\d+)?$/.test(str)) return Number(str);
  const parts = str.split(':');
  if (parts.length < 2 || parts.length > 4 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  const nums = parts.map(Number);
  if (parts.length === 4) {
    const [h, m, s, f] = nums;
    const base = Math.round(normalizeFps(fps));
    if (m >= 60 || s >= 60 || f >= base) return null;
    return h * 3600 + m * 60 + s + f / base;
  }
  if (parts.length === 3) {
    const [h, m, s] = nums;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  const [m, s] = nums;
  if (s >= 60) return null;
  return m * 60 + s;
}

/** Human friendly clock, e.g. 1:05.250 or 1:02:03.000 */
export function formatClock(seconds, { millis = true } = {}) {
  const safe = Math.max(0, Number(seconds) || 0);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const head = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  return millis ? `${head}.${pad(ms, 3)}` : head;
}

/** Format a comment's time range for display. */
export function formatRange(start, end, fps) {
  const a = secondsToTimecode(start, fps);
  return end != null && end > start ? `${a} → ${secondsToTimecode(end, fps)}` : a;
}
