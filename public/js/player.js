import { h, clear, icon, toast, relativeTime, storage, confirmDialog } from './dom.js';
import { secondsToTimecode, secondsToFrames, formatClock, formatRange, normalizeFps } from './timecode.js';

const SPEEDS = [1, 1.5, 2, 2.5, 3, 4];
const SENT_CONFIRM_MS = 1500;

/**
 * Review workspace: video player with frame-accurate controls, a timeline
 * with comment markers, a timestamped comment composer and a comment list.
 * Shared by the editor project page and the public client review page.
 *
 * @param {object} opts
 * @param {string} [opts.src]             Video URL, used when no element is adopted.
 * @param {HTMLVideoElement} [opts.video] Existing video element to adopt. Its src and preload
 *                                        are left alone, so a load that already started continues.
 * @param {number} opts.fps               Frame rate used for timecode and frame stepping.
 * @param {'editor'|'client'} opts.role
 * @param {boolean} opts.canComment
 * @param {boolean} [opts.requireName]    Ask for the author's name (clients).
 * @param {object[]} opts.comments
 * @param {Node[]} [opts.panelFooter]     Nodes shown below the comment list.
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
    // Set when the composer paused a playing video; sending a comment resumes it.
    resumeAfterSend: false,
    // The pointerdown that unlocked sound already acted; its click must not pause or re-mute.
    swallowClick: false,
    savedName: storage.get('ovr:name') || '',
    editingName: false,
  };

  // ---------- Video ----------
  const video = opts.video ?? h('video', { preload: 'metadata', playsinline: true, src: opts.src });
  const soundPill = h('button', { class: 'sound-pill hidden', type: 'button' }, icon('mute'), 'Tap for sound');
  const bigPlay = h('button', { class: 'big-play', 'aria-label': 'Play', onclick: () => togglePlay() }, icon('play'));
  const player = h('div', { class: 'player' }, video, soundPill, bigPlay);
  video.addEventListener('click', () => {
    if (consumeUnlockClick()) return;
    togglePlay();
  });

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
  const playBtn = h('button', { class: 'btn icon', 'aria-label': 'Play', title: 'Play / pause (Space)', onclick: () => togglePlay() }, icon('play'));
  const prevBtn = h('button', { class: 'btn icon', 'aria-label': 'Previous frame', title: 'Previous frame (←)', onclick: () => stepFrames(-1) }, icon('prevFrame'));
  const nextBtn = h('button', { class: 'btn icon', 'aria-label': 'Next frame', title: 'Next frame (→)', onclick: () => stepFrames(1) }, icon('nextFrame'));
  const tcNow = h('span');
  const tcDur = h('span');
  const tcDisplay = h('button', {
    class: 'tc', type: 'button', title: 'Toggle timecode / clock',
    onclick: () => {
      state.showTimecode = !state.showTimecode;
      storage.set('ovr:timecode', state.showTimecode ? 'tc' : 'clock');
      updateTime();
    },
  }, tcNow, h('span', { class: 'dur' }, ' / ', tcDur));
  const muteBtn = h('button', {
    class: 'btn icon', 'aria-label': 'Mute', title: 'Mute (M)',
    onclick: () => {
      if (consumeUnlockClick()) return;
      video.muted = !video.muted;
    },
  }, icon('volume'));
  const fsBtn = h('button', { class: 'btn icon', 'aria-label': 'Fullscreen', title: 'Fullscreen (F)', onclick: () => toggleFullscreen() }, icon('fullscreen'));
  const fpsLabel = h('span', { class: 'badge hide-sm', text: `${Number(fps.toFixed(3))} fps` });
  const controls = h('div', { class: 'controls' },
    playBtn, prevBtn, nextBtn, tcDisplay, h('span', { class: 'spacer' }), fpsLabel, muteBtn, fsBtn);

  const speedButtons = SPEEDS.map((s) => h('button', {
    class: 'speed', type: 'button', text: `${s}×`, 'aria-pressed': 'false', dataset: { speed: String(s) },
    onclick: () => chooseSpeed(s),
  }));
  const speeds = h('div', { class: 'speeds', role: 'group', 'aria-label': 'Playback speed' }, speedButtons);
  const transport = h('div', { class: 'transport' }, controls, speeds);

  // ---------- Composer ----------
  let composer = null;
  let textarea;
  let nameInput;
  let nameToggle;
  let timeChip;
  let sendBtn;
  if (opts.canComment) {
    textarea = h('textarea', {
      rows: '1', placeholder: 'Add a note', maxlength: '5000', 'aria-label': 'Comment', enterkeyhint: 'send',
    });
    textarea.addEventListener('focus', () => {
      if (state.markIn !== null) return;
      state.resumeAfterSend = !video.paused && !video.ended;
      video.pause();
      state.markIn = video.currentTime;
      updateComposer();
    });
    textarea.addEventListener('blur', () => {
      // Leaving an empty composer drops the stamped frame and the resume intent, so the chip
      // follows the playhead again and a later draft resumes only if playing when it started.
      if (textarea.value.trim() || state.markOut !== null) return;
      state.resumeAfterSend = false;
      resetMarks();
    });
    textarea.addEventListener('input', () => fitTextarea(textarea));
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
      if (e.key === 'Escape') textarea.blur();
    });
    timeChip = h('span', { class: 'time-chip mono', 'aria-label': 'Comment time' });
    sendBtn = h('button', { class: 'btn primary send', type: 'button', onclick: () => submit() }, 'Send');
    // Keep focus in the textarea while tapping Send: on phones a blur here closes the
    // keyboard mid-tap, the layout jumps and the click can miss the button.
    sendBtn.addEventListener('pointerdown', (e) => e.preventDefault());
    if (opts.requireName) {
      nameInput = h('input', {
        type: 'text', class: 'name-input', placeholder: 'Name', maxlength: '80', 'aria-label': 'Your name',
        autocomplete: 'name', enterkeyhint: 'next', value: state.savedName,
      });
      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          textarea.focus();
        }
      });
      nameToggle = h('button', {
        class: 'name-toggle', type: 'button',
        onclick: () => {
          state.editingName = true;
          renderName();
          nameInput.focus();
        },
      });
    }
    composer = h('div', { class: 'composer' }, timeChip, nameToggle || null, nameInput || null, textarea, sendBtn);
  }

  // ---------- Comments panel ----------
  const countLabel = h('span', { class: 'muted' });
  // Only the editor resolves comments, so only the editor needs the resolved filter.
  const tabs = opts.onResolve ? h('div', { class: 'tabs', role: 'tablist' }) : null;
  for (const [key, label] of tabs ? [['all', 'All'], ['open', 'Open'], ['resolved', 'Resolved']] : []) {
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
    list,
    opts.panelFooter ? h('div', { class: 'panel-foot' }, opts.panelFooter) : null);

  const el = h('div', { class: 'workspace' },
    h('div', { class: 'player-col' }, player, timeline, transport, composer),
    panel);

  // ---------- Behaviour ----------
  function fmt(t) {
    return state.showTimecode ? secondsToTimecode(t, fps) : formatClock(t);
  }

  function play() {
    return video.play().catch((err) => {
      // AbortError only means a pause or seek interrupted the request.
      if (err.name !== 'AbortError') toast(`Playback failed: ${err.message}`, 'error');
    });
  }

  function togglePlay() {
    if (video.paused || video.ended) play();
    else video.pause();
  }

  /**
   * Browsers block autoplay with sound until the user interacts. Try with sound, then
   * muted with a "Tap for sound" pill; if even muted playback is refused, the big play
   * button stays visible.
   */
  async function autoplay() {
    try {
      await video.play();
      return;
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        console.warn('Autoplay failed:', err);
        return;
      }
    }
    video.muted = true;
    try {
      await video.play();
    } catch (err) {
      video.muted = false;
      console.warn('Muted autoplay failed, waiting for a tap on play:', err);
      return;
    }
    soundPill.classList.remove('hidden');
    document.addEventListener('pointerdown', unlockSound, { capture: true, once: true });
  }

  function unlockSound(e) {
    video.muted = false;
    if (player.contains(e.target) || muteBtn.contains(e.target)) {
      state.swallowClick = true;
      // The flag lives only until this gesture's click, a cancel, or the next gesture.
      const clearFlag = () => { state.swallowClick = false; };
      document.addEventListener('click', clearFlag, { once: true });
      document.addEventListener('pointercancel', clearFlag, { once: true });
      document.addEventListener('pointerdown', clearFlag, { once: true, capture: true });
    }
  }

  function consumeUnlockClick() {
    const swallow = state.swallowClick;
    state.swallowClick = false;
    return swallow;
  }

  function applySpeed(s) {
    // Loading a source resets playbackRate to defaultPlaybackRate, so set both.
    video.defaultPlaybackRate = s;
    video.playbackRate = s;
    // Render now: ratechange arrives a task later and the tap should feel immediate.
    for (const b of speedButtons) {
      const active = Number(b.dataset.speed) === s;
      b.setAttribute('aria-pressed', String(active));
      b.classList.toggle('active', active);
    }
  }

  function chooseSpeed(s) {
    applySpeed(s);
    storage.set('ovr:speed', String(s));
  }

  function stepSpeed(dir) {
    const index = SPEEDS.indexOf(video.playbackRate);
    const next = SPEEDS[Math.min(Math.max((index === -1 ? 0 : index) + dir, 0), SPEEDS.length - 1)];
    chooseSpeed(next);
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
    else player.requestFullscreen?.().catch((err) => toast(`Fullscreen failed: ${err.message}`, 'error'));
  }

  function updateTime() {
    const t = video.currentTime || 0;
    const d = Number.isFinite(video.duration) ? video.duration : 0;
    tcNow.textContent = fmt(t);
    tcDur.textContent = fmt(d);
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
    renderPendingRange();
  }

  function fitTextarea(area) {
    area.style.height = '';
    // scrollHeight excludes the border, and the textarea is border-box sized.
    area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
  }

  function renderName() {
    if (!nameInput) return;
    const editing = state.editingName || !state.savedName;
    nameInput.classList.toggle('hidden', !editing);
    nameToggle.classList.toggle('hidden', editing);
    nameToggle.textContent = `as ${state.savedName}`;
    nameToggle.setAttribute('aria-label', `Commenting as ${state.savedName}. Change name`);
  }

  /** The author name for a new comment or reply, or null after asking for it. */
  function authorName() {
    const typed = nameInput && !nameInput.classList.contains('hidden') ? nameInput.value.trim() : '';
    const name = typed || state.savedName;
    if (name) return name;
    state.editingName = true;
    renderName();
    toast('Please enter your name first.', 'error');
    nameInput.focus();
    return null;
  }

  function rememberName(name) {
    state.savedName = name;
    state.editingName = false;
    storage.set('ovr:name', name);
    renderName();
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

  function confirmSent() {
    sendBtn.classList.add('sent');
    clear(sendBtn).append(icon('check'), 'Sent');
    setTimeout(() => {
      sendBtn.classList.remove('sent');
      clear(sendBtn).append('Send');
    }, SENT_CONFIRM_MS);
  }

  async function submit() {
    const body = textarea.value.trim();
    if (!body) {
      textarea.focus();
      return;
    }
    let name;
    if (opts.requireName) {
      name = authorName();
      if (!name) return;
    }
    const payload = {
      body,
      timeStart: state.markIn ?? video.currentTime ?? 0,
      timeEnd: state.markOut,
      authorName: name,
    };
    try {
      const comment = await opts.onCreate(payload);
      // Read before the blur below: the cleared textarea looks like an abandoned draft and drops the intent.
      const resume = state.resumeAfterSend;
      state.comments.push(comment);
      if (opts.requireName) rememberName(name);
      textarea.value = '';
      fitTextarea(textarea);
      textarea.blur();
      resetMarks();
      renderComments();
      confirmSent();
      if (resume) play();
      state.resumeAfterSend = false;
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function submitReply(parent, input) {
    const body = input.value.trim();
    if (!body) return;
    let name;
    if (opts.requireName) {
      name = authorName();
      if (!name) return;
    }
    try {
      const comment = await opts.onCreate({ body, parentId: parent.id, authorName: name });
      state.comments.push(comment);
      if (opts.requireName) rememberName(name);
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
    state.resumeAfterSend = false;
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
    muteBtn.setAttribute('aria-label', video.muted ? 'Unmute' : 'Mute');
    if (!video.muted) soundPill.classList.add('hidden');
  });
  function showMediaError() {
    player.replaceChildren(h('div', { class: 'media-error' },
      h('h3', { text: 'This video could not be played.' }),
      h('p', { class: 'muted', text: 'The file may still be processing, use an unsupported codec, or the link may have expired.' })));
  }
  video.addEventListener('error', showMediaError);
  // An adopted element may have failed before this script ran.
  if (video.error) showMediaError();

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
      case '>':
        stepSpeed(1);
        break;
      case '<':
        stepSpeed(-1);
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
      const input = h('textarea', { rows: '2', placeholder: 'Write a reply…', maxlength: '5000', 'aria-label': 'Reply', enterkeyhint: 'send' });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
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
    countLabel.textContent = tabs ? `${open} open · ${all.length} total` : String(all.length);
    const visible = all.filter((c) => (state.filter === 'all' ? true : state.filter === 'open' ? !c.resolved : c.resolved));
    clear(list);
    if (!visible.length) {
      list.append(h('div', { class: 'empty', style: { padding: '32px 12px' } },
        h('p', { text: all.length ? 'No comments in this view.' : 'No comments yet.' }),
        opts.canComment && !all.length ? h('p', { class: 'hint', text: 'Tap the comment box: the video pauses and the note is stamped at that frame.' }) : null));
    }
    for (const c of visible) list.append(renderComment(c, all.indexOf(c)));
    renderMarkers();
    highlightActive(video.currentTime || 0);
  }

  const savedSpeed = Number(storage.get('ovr:speed'));
  applySpeed(SPEEDS.includes(savedSpeed) ? savedSpeed : 1);
  renderName();
  updateTime();
  updateComposer();
  renderComments();

  return {
    el,
    video,
    /** Call once the workspace is in the document. */
    autoplay,
    setComments(comments) {
      state.comments = comments;
      renderComments();
    },
    destroy() {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', unlockSound, { capture: true });
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}
