import { h, clear, icon, toast, relativeTime, storage, confirmDialog } from './dom.js';
import { secondsToTimecode, secondsToFrames, formatClock, formatRange, normalizeFps } from './timecode.js';

const SPEEDS = [0.5, 1, 1.5, 2, 2.5, 3, 4];

/**
 * Review workspace: video player with frame-accurate controls, a timeline
 * with comment markers, a timestamped comment composer and a comment list.
 * Shared by the editor project page and the public client review page.
 *
 * @param {object} opts
 * @param {string} opts.src               Video URL.
 * @param {number} opts.fps               Frame rate used for timecode and frame stepping.
 * @param {'editor'|'client'} opts.role
 * @param {boolean} opts.canComment
 * @param {boolean} [opts.requireName]    Ask for the author's name (clients).
 * @param {object[]} opts.comments
 * @param {(payload) => Promise<object>} opts.onCreate
 * @param {(comment, resolved) => Promise<object>} [opts.onResolve]
 * @param {(comment) => Promise<void>} [opts.onDelete]
 */
export function createWorkspace(opts) {
  const fps = normalizeFps(opts.fps);
  const frame = 1 / fps;
  const state = {
    comments: opts.comments || [],
    filter: 'all',
    markIn: null,
    markOut: null,
    showTimecode: storage.get('ovr:timecode') !== 'clock',
    replyTo: null,
  };

  // ---------- Video ----------
  const video = h('video', { preload: 'metadata', playsinline: true, src: opts.src });
  video.setAttribute('playsinline', '');
  const overlayTime = h('div', { class: 'overlay-time', text: '00:00:00:00' });
  const bigPlay = h('button', { class: 'big-play', 'aria-label': 'Play', onclick: () => togglePlay() }, icon('play'));
  const player = h('div', { class: 'player' }, video, overlayTime, bigPlay);
  video.addEventListener('click', () => togglePlay());

  // ---------- Timeline ----------
  const buffered = h('div', { class: 'buffered' });
  const progress = h('div', { class: 'progress' });
  const track = h('div', { class: 'track' }, buffered, progress);
  const playhead = h('div', { class: 'playhead' });
  const markersLayer = h('div');
  const pendingRange = h('div', { class: 'range pending hidden' });
  const hoverTip = h('div', { class: 'hover-tip hidden' });
  const timeline = h('div', {
    class: 'timeline', role: 'slider', tabindex: '0', 'aria-label': 'Seek', 'aria-valuemin': '0',
  }, track, pendingRange, markersLayer, playhead, hoverTip);

  // ---------- Controls ----------
  const playBtn = h('button', { class: 'btn icon', 'aria-label': 'Play (Space)', title: 'Play / pause (Space)', onclick: () => togglePlay() }, icon('play'));
  const prevBtn = h('button', { class: 'btn icon', 'aria-label': 'Previous frame', title: 'Previous frame (←)', onclick: () => stepFrames(-1) }, icon('prevFrame'));
  const nextBtn = h('button', { class: 'btn icon', 'aria-label': 'Next frame', title: 'Next frame (→)', onclick: () => stepFrames(1) }, icon('nextFrame'));
  const tcNow = h('span');
  const tcDur = h('span', { class: 'dur' });
  const tcDisplay = h('span', {
    class: 'tc', title: 'Click to toggle timecode / clock',
    onclick: () => {
      state.showTimecode = !state.showTimecode;
      storage.set('ovr:timecode', state.showTimecode ? 'tc' : 'clock');
      updateTime();
    },
  }, tcNow, ' / ', tcDur);
  // The reviewer's last speed is kept so every video opens at the speed they review at.
  const savedSpeed = Number(storage.get('ovr:speed'));
  const startSpeed = SPEEDS.includes(savedSpeed) ? savedSpeed : 1;
  const speedSelect = h('select', {
    'aria-label': 'Playback speed',
    onchange: (e) => {
      video.playbackRate = Number(e.target.value);
      storage.set('ovr:speed', e.target.value);
    },
  }, SPEEDS.map((s) => h('option', { value: String(s), text: `${s}×`, selected: s === startSpeed })));
  // Loading a source resets playbackRate to defaultPlaybackRate, so set both.
  video.defaultPlaybackRate = startSpeed;
  video.playbackRate = startSpeed;
  const muteBtn = h('button', { class: 'btn icon', 'aria-label': 'Mute', title: 'Mute (M)', onclick: () => { video.muted = !video.muted; } }, icon('volume'));
  const fsBtn = h('button', { class: 'btn icon', 'aria-label': 'Fullscreen', title: 'Fullscreen (F)', onclick: () => toggleFullscreen() }, icon('fullscreen'));
  const fpsLabel = h('span', { class: 'badge hide-sm', text: `${Number(fps.toFixed(3))} fps` });
  const controls = h('div', { class: 'controls' },
    playBtn, prevBtn, nextBtn, tcDisplay, h('span', { class: 'spacer' }), fpsLabel, speedSelect, muteBtn, fsBtn);

  // ---------- Composer ----------
  let composer = null;
  let textarea;
  let nameInput;
  let timeChip;
  let outBtn;
  if (opts.canComment) {
    textarea = h('textarea', {
      placeholder: 'Leave a note at this moment… (Ctrl+Enter to send)', maxlength: '5000', 'aria-label': 'Comment',
    });
    textarea.addEventListener('focus', () => {
      if (state.markIn === null) {
        video.pause();
        state.markIn = video.currentTime;
        updateComposer();
      }
    });
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submit();
      }
      if (e.key === 'Escape') textarea.blur();
    });
    timeChip = h('span', { class: 'time-chip mono' });
    outBtn = h('button', { class: 'btn sm ghost', type: 'button', title: 'Set end of range to current time (O)', onclick: () => setOut() }, 'Set out point');
    const clearBtn = h('button', { class: 'btn sm ghost', type: 'button', title: 'Reset time', onclick: () => resetMarks() }, 'Reset');
    const sendBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => submit() }, 'Add comment');
    if (opts.requireName) {
      nameInput = h('input', {
        type: 'text', placeholder: 'Your name', maxlength: '80', 'aria-label': 'Your name', value: storage.get('ovr:name') || '',
      });
    }
    composer = h('div', { class: 'composer' },
      h('div', { class: 'row' },
        h('div', { class: 'row' }, timeChip, outBtn, clearBtn),
        h('span', { class: 'shortcuts' }, h('kbd', { text: 'I' }), ' in ', h('kbd', { text: 'O' }), ' out ', h('kbd', { text: 'C' }), ' comment')),
      nameInput || null,
      textarea,
      h('div', { class: 'row' },
        h('span', { class: 'shortcuts' }, h('kbd', { text: 'Space' }), ' play ', h('kbd', { text: '← →' }), ' frame ', h('kbd', { text: 'Shift' }), '+', h('kbd', { text: '← →' }), ' 1s'),
        sendBtn));
  }

  // ---------- Comments panel ----------
  const countLabel = h('span', { class: 'muted' });
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  for (const [key, label] of [['all', 'All'], ['open', 'Open'], ['resolved', 'Resolved']]) {
    tabs.append(h('button', {
      type: 'button', role: 'tab', text: label, dataset: { filter: key },
      class: key === state.filter ? 'active' : '',
      onclick: () => {
        state.filter = key;
        for (const b of tabs.children) b.classList.toggle('active', b.dataset.filter === key);
        renderComments();
      },
    }));
  }
  const list = h('div', { class: 'comments-list' });
  const panel = h('aside', { class: 'comments-panel', 'aria-label': 'Comments' },
    h('div', { class: 'comments-head' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', { text: 'Comments' }), countLabel), tabs),
    list);

  const el = h('div', { class: 'workspace' },
    h('div', { class: 'player-col' }, player, timeline, controls, composer),
    panel);

  // ---------- Behaviour ----------
  function fmt(t) {
    return state.showTimecode ? secondsToTimecode(t, fps) : formatClock(t);
  }

  function togglePlay() {
    if (video.paused || video.ended) video.play().catch(() => {});
    else video.pause();
  }

  function seek(t) {
    const d = Number.isFinite(video.duration) ? video.duration : Infinity;
    video.currentTime = Math.min(Math.max(0, t), d);
  }

  function stepFrames(n) {
    video.pause();
    const current = secondsToFrames(video.currentTime, fps);
    // Land slightly inside the target frame so browsers display the right one.
    seek((current + n) / fps + frame * 0.1);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else player.requestFullscreen?.().catch(() => {});
  }

  function updateTime() {
    const t = video.currentTime || 0;
    const d = Number.isFinite(video.duration) ? video.duration : 0;
    tcNow.textContent = fmt(t);
    tcDur.textContent = fmt(d);
    overlayTime.textContent = secondsToTimecode(t, fps);
    const pct = d ? (t / d) * 100 : 0;
    progress.style.width = `${pct}%`;
    playhead.style.left = `${pct}%`;
    timeline.setAttribute('aria-valuemax', String(Math.round(d)));
    timeline.setAttribute('aria-valuenow', String(Math.round(t)));
    timeline.setAttribute('aria-valuetext', secondsToTimecode(t, fps));
    if (opts.canComment && state.markIn === null) updateComposer();
    highlightActive(t);
  }

  function updateBuffered() {
    const d = video.duration;
    if (!Number.isFinite(d) || !video.buffered.length) return;
    buffered.style.width = `${(video.buffered.end(video.buffered.length - 1) / d) * 100}%`;
  }

  function updateComposer() {
    if (!opts.canComment) return;
    const start = state.markIn ?? video.currentTime ?? 0;
    timeChip.textContent = formatRange(start, state.markOut, fps);
    outBtn.textContent = state.markOut !== null ? 'Clear out point' : 'Set out point';
    renderPendingRange();
  }

  function renderPendingRange() {
    const d = video.duration;
    if (state.markIn === null || state.markOut === null || !Number.isFinite(d) || d <= 0) {
      pendingRange.classList.add('hidden');
      return;
    }
    pendingRange.classList.remove('hidden');
    pendingRange.style.left = `${(state.markIn / d) * 100}%`;
    pendingRange.style.width = `${((state.markOut - state.markIn) / d) * 100}%`;
  }

  function setIn() {
    if (!opts.canComment) return;
    state.markIn = video.currentTime;
    if (state.markOut !== null && state.markOut <= state.markIn) state.markOut = null;
    updateComposer();
  }

  function setOut() {
    if (!opts.canComment) return;
    if (state.markOut !== null) {
      state.markOut = null;
    } else {
      if (state.markIn === null) state.markIn = 0;
      const t = video.currentTime;
      if (t <= state.markIn) {
        toast('Move the playhead after the in point to set an out point.', 'error');
        return;
      }
      state.markOut = t;
    }
    updateComposer();
  }

  function resetMarks() {
    state.markIn = null;
    state.markOut = null;
    updateComposer();
  }

  async function submit() {
    const body = textarea.value.trim();
    if (!body) {
      textarea.focus();
      return;
    }
    let authorName;
    if (opts.requireName) {
      authorName = nameInput.value.trim();
      if (!authorName) {
        toast('Please enter your name first.', 'error');
        nameInput.focus();
        return;
      }
      storage.set('ovr:name', authorName);
    }
    const payload = {
      body,
      timeStart: state.markIn ?? video.currentTime ?? 0,
      timeEnd: state.markOut,
      authorName,
    };
    try {
      const comment = await opts.onCreate(payload);
      state.comments.push(comment);
      textarea.value = '';
      textarea.blur();
      resetMarks();
      renderComments();
      toast('Comment added.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function submitReply(parent, input) {
    const body = input.value.trim();
    if (!body) return;
    let authorName;
    if (opts.requireName) {
      authorName = nameInput?.value.trim() || storage.get('ovr:name') || '';
      if (!authorName) {
        toast('Please enter your name in the comment box first.', 'error');
        nameInput?.focus();
        return;
      }
    }
    try {
      const comment = await opts.onCreate({ body, parentId: parent.id, authorName });
      state.comments.push(comment);
      state.replyTo = null;
      renderComments();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // Timeline interaction
  function timeFromEvent(e) {
    const rect = timeline.getBoundingClientRect();
    const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    return ratio * (Number.isFinite(video.duration) ? video.duration : 0);
  }
  let dragging = false;
  timeline.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('marker')) return;
    dragging = true;
    timeline.setPointerCapture(e.pointerId);
    seek(timeFromEvent(e));
  });
  timeline.addEventListener('pointermove', (e) => {
    const t = timeFromEvent(e);
    const rect = timeline.getBoundingClientRect();
    hoverTip.classList.remove('hidden');
    hoverTip.style.left = `${Math.min(Math.max(e.clientX - rect.left, 40), rect.width - 40)}px`;
    hoverTip.textContent = fmt(t);
    if (dragging) seek(t);
  });
  timeline.addEventListener('pointerup', () => { dragging = false; });
  timeline.addEventListener('pointerleave', () => { if (!dragging) hoverTip.classList.add('hidden'); });
  timeline.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      if (e.shiftKey) seek(video.currentTime + dir);
      else stepFrames(dir);
    }
  });

  // Video events
  video.addEventListener('timeupdate', updateTime);
  video.addEventListener('seeked', updateTime);
  video.addEventListener('loadedmetadata', () => {
    updateTime();
    renderMarkers();
  });
  video.addEventListener('progress', updateBuffered);
  video.addEventListener('play', () => {
    player.classList.add('playing');
    clear(playBtn).append(icon('pause'));
    playBtn.setAttribute('aria-label', 'Pause');
    // Keep updating smoothly while playing.
    const tick = () => {
      if (video.paused) return;
      updateTime();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  video.addEventListener('pause', () => {
    player.classList.remove('playing');
    clear(playBtn).append(icon('play'));
    playBtn.setAttribute('aria-label', 'Play');
  });
  video.addEventListener('volumechange', () => {
    clear(muteBtn).append(icon(video.muted ? 'mute' : 'volume'));
  });
  video.addEventListener('error', () => {
    player.replaceChildren(h('div', { class: 'media-error' },
      h('h3', { text: 'This video could not be played.' }),
      h('p', { class: 'muted', text: 'The file may still be processing, use an unsupported codec, or the link may have expired.' })));
  });

  // Keyboard shortcuts
  function onKey(e) {
    const tag = e.target.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.target.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    switch (e.key) {
      case ' ':
      case 'k':
      case 'K':
        e.preventDefault();
        togglePlay();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (e.shiftKey) seek(video.currentTime - 1);
        else stepFrames(-1);
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (e.shiftKey) seek(video.currentTime + 1);
        else stepFrames(1);
        break;
      case 'j':
      case 'J':
        seek(video.currentTime - 5);
        break;
      case 'l':
      case 'L':
        seek(video.currentTime + 5);
        break;
      case 'i':
      case 'I':
        setIn();
        break;
      case 'o':
      case 'O':
        setOut();
        break;
      case 'c':
      case 'C':
        if (textarea) {
          e.preventDefault();
          textarea.focus();
        }
        break;
      case 'm':
      case 'M':
        video.muted = !video.muted;
        break;
      case 'f':
      case 'F':
        toggleFullscreen();
        break;
      default:
    }
  }
  document.addEventListener('keydown', onKey);

  // ---------- Rendering ----------
  function roots() {
    return state.comments.filter((c) => !c.parentId).sort((a, b) => a.timeStart - b.timeStart || a.id - b.id);
  }

  function renderMarkers() {
    clear(markersLayer);
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    roots().forEach((c, i) => {
      if (c.timeEnd != null) {
        markersLayer.append(h('div', {
          class: 'range',
          style: { left: `${(c.timeStart / d) * 100}%`, width: `${((c.timeEnd - c.timeStart) / d) * 100}%` },
        }));
      }
      markersLayer.append(h('button', {
        class: `marker${c.resolved ? ' resolved' : ''}`,
        style: { left: `${Math.min(c.timeStart / d, 1) * 100}%` },
        title: `#${i + 1} ${c.authorName}: ${c.body.slice(0, 80)}`,
        'aria-label': `Comment ${i + 1} at ${secondsToTimecode(c.timeStart, fps)}`,
        dataset: { id: String(c.id) },
        onclick: (e) => {
          e.stopPropagation();
          seek(c.timeStart);
          video.pause();
          list.querySelector(`[data-comment-id="${c.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        },
      }));
    });
  }

  function highlightActive(t) {
    for (const node of list.querySelectorAll('.comment[data-start]')) {
      const start = Number(node.dataset.start);
      const end = node.dataset.end ? Number(node.dataset.end) : null;
      const active = end !== null ? t >= start && t <= end : Math.abs(t - start) < 0.5;
      node.classList.toggle('active', active);
    }
    for (const m of markersLayer.querySelectorAll('.marker')) {
      const node = list.querySelector(`[data-comment-id="${m.dataset.id}"]`);
      m.classList.toggle('active', Boolean(node?.classList.contains('active')));
    }
  }

  function renderComment(c, index) {
    const replies = state.comments.filter((r) => r.parentId === c.id).sort((a, b) => a.id - b.id);
    const actions = h('div', { class: 'actions' });
    if (opts.canComment) {
      actions.append(h('button', {
        class: 'btn sm ghost', type: 'button',
        onclick: () => {
          state.replyTo = state.replyTo === c.id ? null : c.id;
          renderComments();
          list.querySelector(`[data-comment-id="${c.id}"] .reply-form textarea`)?.focus();
        },
      }, icon('reply'), 'Reply'));
    }
    if (opts.onResolve) {
      actions.append(h('button', {
        class: 'btn sm ghost', type: 'button',
        onclick: async () => {
          try {
            const updated = await opts.onResolve(c, !c.resolved);
            Object.assign(c, updated);
            renderComments();
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      }, icon(c.resolved ? 'undo' : 'check'), c.resolved ? 'Reopen' : 'Resolve'));
    }
    if (opts.onDelete) {
      actions.append(h('button', {
        class: 'btn sm ghost danger', type: 'button', 'aria-label': 'Delete comment',
        onclick: async () => {
          if (!(await confirmDialog('Delete comment?', 'This removes the comment and its replies permanently.', { confirmLabel: 'Delete', danger: true }))) return;
          try {
            await opts.onDelete(c);
            state.comments = state.comments.filter((x) => x.id !== c.id && x.parentId !== c.id);
            renderComments();
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      }, icon('trash')));
    }

    let replyForm = null;
    if (state.replyTo === c.id) {
      const input = h('textarea', { placeholder: 'Write a reply…', maxlength: '5000', 'aria-label': 'Reply' });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submitReply(c, input);
        }
      });
      replyForm = h('div', { class: 'reply-form' }, input,
        h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
          h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { state.replyTo = null; renderComments(); } }, 'Cancel'),
          h('button', { class: 'btn sm primary', type: 'button', onclick: () => submitReply(c, input) }, 'Reply')));
    }

    return h('article', {
      class: `comment${c.resolved ? ' resolved' : ''}`,
      dataset: { commentId: String(c.id), start: String(c.timeStart), end: c.timeEnd != null ? String(c.timeEnd) : '' },
    },
    h('div', { class: 'comment-head' },
      h('span', { class: 'num', text: `#${index + 1}` }),
      h('button', {
        class: 'tc-chip', type: 'button', title: 'Jump to this moment',
        text: formatRange(c.timeStart, c.timeEnd, fps),
        onclick: () => { seek(c.timeStart); video.pause(); },
      }),
      c.resolved ? h('span', { class: 'badge status-approved', text: 'Resolved' }) : null,
      h('span', { class: 'when', title: new Date(c.createdAt).toLocaleString(), text: relativeTime(c.createdAt) })),
    h('div', { class: 'comment-head', style: { marginTop: '6px' } },
      h('span', { class: 'author', text: c.authorName }),
      h('span', { class: `badge ${c.authorType}`, text: c.authorType === 'editor' ? 'Editor' : 'Client' })),
    h('p', { class: 'body', text: c.body }),
    replies.length ? h('div', { class: 'replies' }, replies.map((r) => h('div', { class: 'reply' },
      h('div', { class: 'comment-head' },
        h('span', { class: 'author', text: r.authorName }),
        h('span', { class: `badge ${r.authorType}`, text: r.authorType === 'editor' ? 'Editor' : 'Client' }),
        h('span', { class: 'when', text: relativeTime(r.createdAt) })),
      h('p', { class: 'body', text: r.body })))) : null,
    actions.children.length ? actions : null,
    replyForm);
  }

  function renderComments() {
    const all = roots();
    const open = all.filter((c) => !c.resolved).length;
    countLabel.textContent = `${open} open · ${all.length} total`;
    const visible = all.filter((c) => (state.filter === 'all' ? true : state.filter === 'open' ? !c.resolved : c.resolved));
    clear(list);
    if (!visible.length) {
      list.append(h('div', { class: 'empty', style: { padding: '32px 12px' } },
        h('p', { text: all.length ? 'No comments in this view.' : 'No comments yet.' }),
        opts.canComment && !all.length ? h('p', { class: 'hint', text: 'Pause the video at any frame and leave a note.' }) : null));
    }
    for (const c of visible) list.append(renderComment(c, all.indexOf(c)));
    renderMarkers();
    highlightActive(video.currentTime || 0);
  }

  updateTime();
  updateComposer();
  renderComments();

  return {
    el,
    video,
    setComments(comments) {
      state.comments = comments;
      renderComments();
    },
    destroy() {
      document.removeEventListener('keydown', onKey);
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}
