import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomToken } from './security.js';
import { HttpError } from './validate.js';

export const ALLOWED_MIME = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

/**
 * Identify a video container from its first bytes. We never trust the
 * client-supplied Content-Type or file extension alone.
 */
export function sniffVideo(buf) {
  if (!buf || buf.length < 12) return null;
  // EBML header -> Matroska / WebM
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm';
  // ISO BMFF: size(4) + 'ftyp'
  if (buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  // Older QuickTime files may start with other atoms
  const atom = buf.toString('latin1', 4, 8);
  if (['moov', 'mdat', 'wide', 'free', 'skip'].includes(atom)) return 'video/quicktime';
  return null;
}

/** Safe, display-only version of an uploaded file name. */
export function cleanFileName(name) {
  const base = path.basename(String(name || 'video')).replace(/[^\w.\- ()]+/g, '_').slice(0, 120);
  return base || 'video';
}

/**
 * Stream a raw request body to disk with a hard size limit and content
 * sniffing. Returns { fileName, size, mime }.
 */
export async function saveUpload(req, { uploadDir, maxBytes }) {
  const declared = Number(req.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, `File is too large. Maximum is ${Math.floor(maxBytes / 1048576)} MB.`);
  }
  fs.mkdirSync(uploadDir, { recursive: true });
  const tmpName = `.upload-${randomToken(12)}`;
  const tmpPath = path.join(uploadDir, tmpName);
  let size = 0;
  let head = Buffer.alloc(0);

  const guard = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) {
        cb(new HttpError(413, `File is too large. Maximum is ${Math.floor(maxBytes / 1048576)} MB.`));
        return;
      }
      if (head.length < 64) head = Buffer.concat([head, chunk.subarray(0, 64 - head.length)]);
      cb(null, chunk);
    },
  });

  try {
    await pipeline(req, guard, fs.createWriteStream(tmpPath, { flags: 'wx' }));
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Upload failed or was interrupted.');
  }

  if (size === 0) {
    fs.rmSync(tmpPath, { force: true });
    throw new HttpError(400, 'Uploaded file is empty.');
  }
  const mime = sniffVideo(head);
  if (!mime) {
    fs.rmSync(tmpPath, { force: true });
    throw new HttpError(415, 'Unsupported file. Please upload an MP4, MOV or WebM video.');
  }
  const fileName = `${randomToken(18)}${ALLOWED_MIME[mime]}`;
  fs.renameSync(tmpPath, path.join(uploadDir, fileName));
  return { fileName, size, mime };
}

/** Resolve a stored file name inside the upload dir (path traversal safe). */
export function resolveUpload(uploadDir, fileName) {
  if (!/^[\w-]+\.(mp4|webm|mov)$/.test(fileName || '')) return null;
  const dir = path.resolve(uploadDir);
  const full = path.resolve(dir, fileName);
  return full.startsWith(dir + path.sep) ? full : null;
}

/** Stream a video file with HTTP Range support (needed for seeking). */
export function streamVideo(req, res, filePath, { mime, download = false, downloadName = 'video' } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return res.status(404).json({ error: 'Media not found.' });
  }
  const total = stat.size;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
  const safeName = cleanFileName(downloadName).replace(/"/g, '');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${safeName}"`);

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (match[1] === '' && match[2] === '')) {
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.status(416).end();
    }
    let start;
    let end;
    if (match[1] === '') {
      const suffix = Number(match[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? total - 1 : Math.min(Number(match[2]), total - 1);
    }
    if (start > end || start >= total) {
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.status(416).end();
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }
  res.setHeader('Content-Length', String(total));
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(filePath).pipe(res);
}
