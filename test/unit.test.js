import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  secondsToTimecode, parseTimecode, secondsToFrames, framesToSeconds, formatClock, formatRange, normalizeFps,
} from '../public/js/timecode.js';
import { hashPassword, verifyPassword, sign, unsign, randomToken, createRateLimiter } from '../src/lib/security.js';
import { csvCell, toCsv, toEdl, toJson, toText } from '../src/lib/export.js';
import { sniffVideo, cleanFileName, resolveUpload } from '../src/lib/media.js';
import { parseCookies, serializeCookie, redactPath } from '../src/lib/http.js';
import * as v from '../src/lib/validate.js';
import { readAssets } from '../src/lib/assets.js';
import { fakeMp4 } from './helpers.js';

describe('timecode', () => {
  test('formats seconds as HH:MM:SS:FF', () => {
    assert.equal(secondsToTimecode(0, 25), '00:00:00:00');
    assert.equal(secondsToTimecode(1.04, 25), '00:00:01:01');
    assert.equal(secondsToTimecode(3661.5, 25), '01:01:01:12');
    assert.equal(secondsToTimecode(59.999, 30), '00:00:59:29');
  });

  test('handles fractional frame rates by nominal base', () => {
    assert.equal(secondsToTimecode(1, 29.97), '00:00:00:29');
    assert.equal(secondsToTimecode(10, 23.976), '00:00:09:23');
  });

  test('frames <-> seconds round-trip without float drift', () => {
    for (const fps of [24, 25, 30, 50, 60]) {
      for (const frame of [0, 1, 7, 99, 1234]) {
        assert.equal(secondsToFrames(framesToSeconds(frame, fps), fps), frame);
      }
    }
  });

  test('parses multiple formats', () => {
    assert.equal(parseTimecode('00:00:01:12', 25), 1.48);
    assert.equal(parseTimecode('01:30', 25), 90);
    assert.equal(parseTimecode('1:02:03', 25), 3723);
    assert.equal(parseTimecode('12.5', 25), 12.5);
    assert.equal(parseTimecode(4, 25), 4);
  });

  test('rejects invalid timecodes', () => {
    for (const bad of ['', 'abc', '1:60', '00:00:00:25', '1:2:3:4:5', -1, '00:61:00']) {
      assert.equal(parseTimecode(bad, 25), null, `expected null for ${bad}`);
    }
  });

  test('formatClock and formatRange', () => {
    assert.equal(formatClock(65.25), '1:05.250');
    assert.equal(formatClock(3723), '1:02:03.000');
    assert.equal(formatClock(5, { millis: false }), '0:05');
    assert.equal(formatRange(1, null, 25), '00:00:01:00');
    assert.equal(formatRange(1, 2, 25), '00:00:01:00 → 00:00:02:00');
  });

  test('normalizeFps guards bad input', () => {
    assert.equal(normalizeFps('x'), 25);
    assert.equal(normalizeFps(-5), 25);
    assert.equal(normalizeFps(1000), 240);
  });
});

describe('security', () => {
  test('password hashing and verification', () => {
    const hash = hashPassword('s3cret-password');
    assert.match(hash, /^scrypt\$16384\$8\$1\$/);
    assert.equal(verifyPassword('s3cret-password', hash), true);
    assert.equal(verifyPassword('wrong-password', hash), false);
    assert.equal(verifyPassword('x', 'garbage'), false);
    assert.equal(verifyPassword('x', null), false);
    assert.notEqual(hashPassword('same'), hashPassword('same'), 'salted');
  });

  test('sign/unsign detects tampering', () => {
    const s = sign('42:999', 'secret');
    assert.equal(unsign(s, 'secret'), '42:999');
    assert.equal(unsign(s, 'other'), null);
    assert.equal(unsign(s.replace('42', '43'), 'secret'), null);
    assert.equal(unsign('nodot', 'secret'), null);
    assert.equal(unsign(undefined, 'secret'), null);
  });

  test('random tokens are url-safe and unique', () => {
    const a = randomToken(32);
    assert.match(a, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(a, randomToken(32));
  });

  test('rate limiter blocks after max hits', () => {
    const limit = createRateLimiter({ windowMs: 60_000, max: 2 });
    assert.equal(limit('k').allowed, true);
    assert.equal(limit('k').allowed, true);
    assert.equal(limit('k').allowed, false);
    assert.equal(limit('other').allowed, true);
  });
});

describe('exports', () => {
  const project = { id: 1, title: 'Spot', status: 'in_review' };
  const version = { id: 2, label: 'v1', fps: 25 };
  const comments = [
    { id: 2, parent_id: null, author_name: 'Bob', author_type: 'client', body: '=HYPERLINK("http://evil")', time_start: 5, time_end: null, resolved: 0, created_at: '2026-01-01T00:00:00Z' },
    { id: 1, parent_id: null, author_name: 'Ann', author_type: 'client', body: 'Logo, "earlier"\nplease', time_start: 1, time_end: 2.5, resolved: 1, created_at: '2026-01-01T00:00:00Z' },
    { id: 3, parent_id: 1, author_name: 'Ed', author_type: 'editor', body: 'Done', time_start: 1, time_end: null, resolved: 0, created_at: '2026-01-01T00:00:00Z' },
  ];

  test('csvCell neutralises formulas and quotes', () => {
    assert.equal(csvCell('=1+1'), "'=1+1");
    assert.equal(csvCell('+cmd'), "'+cmd");
    assert.equal(csvCell('@SUM'), "'@SUM");
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell(null), '');
  });

  test('CSV is sorted by time with replies folded in', () => {
    const csv = toCsv({ version, comments });
    assert.equal(csv.charCodeAt(0), 0xfeff, 'starts with a UTF-8 BOM for Excel');
    const lines = csv.slice(1).trim().split('\r\n');
    assert.equal(lines.length, 3); // header + 2 rows (records end with CRLF; the embedded newline is LF)
    assert.match(lines[1], /^1,00:00:01:00,00:00:02:12,1\.000,2\.500,Ann,client,resolved,"Logo, ""earlier""/);
    assert.match(csv, /Ed: Done/);
    assert.match(csv, /'=HYPERLINK/);
  });

  test('EDL contains Resolve marker lines', () => {
    const edl = toEdl({ project, version, comments });
    assert.match(edl, /^TITLE: Spot - v1/);
    assert.match(edl, /001 {2}001 {6}V {5}C {8}00:00:01:00 00:00:02:12/);
    assert.match(edl, /\|C:ResolveColorGreen \|M:Ann: Logo, "earlier" please \|D:38/);
    assert.match(edl, /\|C:ResolveColorRed/);
    assert.doesNotMatch(edl, /\n\s*please/);
  });

  test('JSON and text exports', () => {
    const json = JSON.parse(toJson({ project, version, comments }));
    assert.equal(json.comments.length, 2);
    assert.equal(json.comments[0].replies[0].body, 'Done');
    assert.equal(json.comments[0].timecodeOut, '00:00:02:12');
    const txt = toText({ project, version, comments });
    assert.match(txt, /\[x\] 1\. \[0:01\.000 – 0:02\.500\] Ann/);
    assert.match(txt, /\[ \] 2\. \[0:05\.000\] Bob/);
  });
});

describe('media', () => {
  test('sniffs supported containers', () => {
    assert.equal(sniffVideo(fakeMp4()), 'video/mp4');
    const webm = Buffer.alloc(32);
    webm.set([0x1a, 0x45, 0xdf, 0xa3]);
    assert.equal(sniffVideo(webm), 'video/webm');
    const mov = fakeMp4();
    mov.write('qt  ', 8, 'latin1');
    assert.equal(sniffVideo(mov), 'video/quicktime');
  });

  test('rejects non-video content', () => {
    assert.equal(sniffVideo(Buffer.from('<html><script>alert(1)</script></html>')), null);
    assert.equal(sniffVideo(Buffer.from('%PDF-1.7 aaaaaaaaaaaa')), null);
    assert.equal(sniffVideo(Buffer.alloc(4)), null);
  });

  test('file names are sanitised and uploads cannot escape the directory', () => {
    assert.equal(cleanFileName('../../etc/passwd'), 'passwd');
    assert.equal(cleanFileName('my <cut>.mp4'), 'my _cut_.mp4');
    assert.equal(resolveUpload('/data/uploads', '../secret.mp4'), null);
    assert.equal(resolveUpload('/data/uploads', 'abc.exe'), null);
    assert.ok(resolveUpload('/data/uploads', 'Abc_123-x.mp4'));
  });
});

describe('http + validation helpers', () => {
  test('cookies', () => {
    assert.deepEqual(parseCookies('a=1; b=hello%20world; a=2'), { a: '1', b: 'hello world' });
    const c = serializeCookie('s', 'v', { maxAge: 1000, secure: true });
    assert.match(c, /^s=v; Path=\/; SameSite=Lax; Max-Age=1; HttpOnly; Secure$/);
  });

  test('redacts share tokens from logs', () => {
    assert.equal(redactPath('/r/abcdef123?x=1'), '/r/[redacted]?x=1');
    assert.equal(redactPath('/api/review/tok/versions/1'), '/api/review/[redacted]/versions/1');
  });

  test('validators', () => {
    assert.equal(v.text('  hi\u0000 there ', 'x'), 'hi there');
    assert.equal(v.text('a\nb', 'x'), 'a b');
    assert.equal(v.text('a\nb', 'x', { multiline: true }), 'a\nb');
    assert.throws(() => v.text('', 'x'), /required|at least/);
    assert.throws(() => v.text('abcdef', 'x', { max: 3 }), /at most/);
    assert.equal(v.email(' A@Example.COM '), 'a@example.com');
    assert.throws(() => v.email('nope'), /invalid/);
    assert.throws(() => v.password('short'), /at least 10/);
    assert.equal(v.httpsUrl('https://cdn.example.com/a.mp4'), 'https://cdn.example.com/a.mp4');
    assert.throws(() => v.httpsUrl('http://example.com/a.mp4'), /https/);
    assert.throws(() => v.httpsUrl('javascript:alert(1)'), /https/);
    assert.throws(() => v.httpsUrl('https://user:pw@example.com/a.mp4'), /credentials/);
    assert.throws(() => v.number('abc', 'n'), /number/);
    assert.throws(() => v.id('1; DROP TABLE'), /not found/);
  });
});

describe('public assets', () => {
  function tempPublic(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovr-assets-'));
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
    return dir;
  }

  test('the build id changes whenever any public file changes', (t) => {
    const files = { 'js/a.js': "import { b } from './b.js';\n", 'js/b.js': 'export const b = 1;\n', 'css/s.css': 'a{}' };
    const dir = tempPublic(files);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const first = readAssets(dir).buildId;
    assert.match(first, /^[0-9a-f]{12}$/);
    assert.equal(readAssets(dir).buildId, first, 'stable for the same files');
    fs.writeFileSync(path.join(dir, 'css/s.css'), 'a{color:red}');
    const edited = readAssets(dir).buildId;
    assert.notEqual(edited, first);
    fs.writeFileSync(path.join(dir, 'robots.txt'), 'x');
    assert.notEqual(readAssets(dir).buildId, edited);
  });

  test('module graph follows relative imports and fails loud on a missing module', (t) => {
    const dir = tempPublic({
      'js/page.js': "import { x } from './x.js';\nimport {\n  y,\n} from './y.js';\n",
      'js/x.js': "import { y } from './y.js';\nexport const x = y;\n",
      'js/y.js': "export { x } from './x.js';\nexport const y = 1;\n",
      'js/broken.js': "import { z } from './z.js';\n",
    });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const assets = readAssets(dir);
    assert.deepEqual(assets.moduleGraph('js/page.js'), ['js/page.js', 'js/x.js', 'js/y.js']);
    assert.throws(() => assets.moduleGraph('js/broken.js'), /js\/z\.js.*imported by js\/broken\.js/);
  });
});
