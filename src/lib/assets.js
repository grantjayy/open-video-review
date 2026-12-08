import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Static `import … from './x.js'` and `export … from './x.js'`. The frontend only uses
// relative static imports; a bare or dynamic import would not be preloaded.
const RELATIVE_IMPORT = /\b(?:import|export)\b[^'"]*?\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/g;

function listFiles(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
    // Code-unit order, not localeCompare: the build id must not depend on the host locale.
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) => {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      return entry.isDirectory() ? listFiles(dir, child) : [child];
    });
}

/**
 * Read the public folder once at startup.
 *
 * `buildId` is a short sha256 over every file path and its bytes, so any change under
 * public/ yields new asset URLs. That is what makes the year-long immutable cache safe.
 * `moduleGraph(entry)` lists the entry module and every module it reaches through
 * relative imports, in a stable order, for `<link rel="modulepreload">`.
 */
export function readAssets(publicDir) {
  const hash = crypto.createHash('sha256');
  for (const rel of listFiles(publicDir)) {
    hash.update(rel).update('\0').update(fs.readFileSync(path.join(publicDir, rel))).update('\0');
  }

  function moduleGraph(entry) {
    const seen = new Set([entry]);
    const queue = [entry];
    while (queue.length) {
      const current = queue.shift();
      const source = fs.readFileSync(path.join(publicDir, current), 'utf8');
      for (const [, specifier] of source.matchAll(RELATIVE_IMPORT)) {
        const target = path.posix.join(path.posix.dirname(current), specifier);
        if (seen.has(target)) continue;
        if (!fs.existsSync(path.join(publicDir, target))) {
          throw new Error(`Module ${target} imported by ${current} does not exist under ${publicDir}.`);
        }
        seen.add(target);
        queue.push(target);
      }
    }
    return [...seen];
  }

  return { buildId: hash.digest('hex').slice(0, 12), moduleGraph };
}
