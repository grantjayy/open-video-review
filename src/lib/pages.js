import fs from 'node:fs';
import path from 'node:path';

// `<` stops a comment body from closing the script element; U+2028 and U+2029 are
// escaped so the payload stays valid if anyone ever evaluates it as JavaScript.
function scriptSafeJson(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function escapeAttribute(value) {
  return String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Render the HTML pages from their templates in public/ once at startup.
 *
 * Templates use `{{assets}}` for the build-id path prefix and `{{modulepreload}}` for
 * the page's module graph; review.html also has a `{{boot}}` slot filled per request.
 */
export function createPages({ publicDir, assets }) {
  const prefix = `/a/${assets.buildId}`;

  function render(file, entry) {
    const preloads = assets.moduleGraph(`js/${entry}`)
      .map((mod) => `<link rel="modulepreload" href="${prefix}/${mod}">`)
      .join('\n  ');
    return fs.readFileSync(path.join(publicDir, file), 'utf8')
      .replaceAll('{{assets}}', prefix)
      .replace('{{modulepreload}}', () => preloads);
  }

  const app = render('app.html', 'app.js');
  const review = render('review.html', 'review.js');
  if (!review.includes('{{boot}}')) throw new Error('public/review.html is missing the {{boot}} slot.');

  /**
   * The video sits in its layout slot in the HTML so the media request starts while
   * the page parses; review.js adopts this element instead of creating its own.
   */
  function bootMarkup({ data, videoSrc }) {
    const video = videoSrc
      ? `<main class="review-app"><header class="title-row"></header><div class="workspace"><div class="player-col"><div class="player">`
        + `<video id="review-video" src="${escapeAttribute(videoSrc)}" preload="auto" playsinline></video>`
        + '</div></div></div></main>'
      : '';
    return `<script type="application/json" id="boot">${scriptSafeJson(data)}</script>${video}`;
  }

  return {
    app,
    // A replacer function, not a string: `$&` or `$'` in a comment body must not be expanded.
    review: (boot) => review.replace('{{boot}}', () => (boot ? bootMarkup(boot) : '')),
  };
}
