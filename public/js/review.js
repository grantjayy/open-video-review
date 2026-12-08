import { api } from './api.js';
import { h, clear, icon, toast, modal, statusBadge, storage } from './dom.js';
import { createWorkspace } from './player.js';

const root = document.getElementById('app');
const token = decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] || '');
const base = `/api/review/${encodeURIComponent(token)}`;
let workspace = null;
let info = null;

/**
 * The server renders the review info, the latest version's comments and its <video>
 * into the page for open links, so the first load needs no API round trips. Read once:
 * after a version switch or an unlock everything comes from the API.
 */
let boot = (() => {
  const node = document.getElementById('boot');
  return node ? JSON.parse(node.textContent) : null;
})();

function mount(...nodes) {
  workspace?.destroy();
  workspace = null;
  clear(root).append(...nodes);
}

function errorView(title, message) {
  mount(h('main', { class: 'auth-wrap' },
    h('div', { class: 'card pad-lg auth-card empty' }, icon('film'), h('h1', { text: title }), h('p', { class: 'muted', text: message }))));
}

function passwordView() {
  const err = h('p', { class: 'form-error', role: 'alert' });
  const input = h('input', { type: 'password', autocomplete: 'current-password', required: true, 'aria-label': 'Password' });
  const submit = h('button', { class: 'btn primary block', type: 'submit' }, 'Open review');
  const form = h('form', { class: 'stack' }, input, err, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      await api(`${base}/unlock`, { method: 'POST', body: { password: input.value } });
      load();
    } catch (ex) {
      err.textContent = ex.message;
      submit.disabled = false;
    }
  });
  mount(h('main', { class: 'auth-wrap' },
    h('div', { class: 'card pad-lg auth-card' },
      h('div', { class: 'row' }, icon('lock'), h('h1', { text: 'Protected review' })),
      h('p', { class: 'muted', style: { marginTop: '6px' }, text: 'Enter the password you received to view this video.' }),
      h('div', { style: { marginTop: '18px' } }, form))));
  input.focus();
}

async function decisionDialog(version, decision, statusSlot) {
  const name = h('input', { type: 'text', maxlength: '80', value: storage.get('ovr:name') || '', placeholder: 'Your name' });
  const note = h('textarea', { maxlength: '2000', placeholder: decision === 'approved' ? 'Optional message for the editor' : 'Summarise what should change (optional)' });
  const err = h('p', { class: 'form-error' });
  const done = await modal({
    title: decision === 'approved' ? `Approve ${version.label}?` : `Request changes on ${version.label}?`,
    body: (close) => {
      const form = h('form', { class: 'stack' },
        h('label', { class: 'field' }, 'Your name', name),
        h('label', { class: 'field' }, 'Message', note),
        err,
        h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => close(false) }, 'Cancel'),
          h('button', { class: `btn ${decision === 'approved' ? 'success' : 'primary'}`, type: 'submit' }, decision === 'approved' ? 'Approve' : 'Request changes')));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`${base}/versions/${version.id}/decision`, { method: 'POST', body: { authorName: name.value, decision, note: note.value } });
          storage.set('ovr:name', name.value.trim());
          close(true);
        } catch (ex) {
          err.textContent = ex.message;
        }
      });
      return form;
    },
  });
  if (done) {
    toast(decision === 'approved' ? 'Thank you! The editor has been notified of your approval.' : 'Thanks! Your change request was sent.', 'success', 5000);
    info.project.status = decision;
    statusSlot.replaceChildren(statusBadge(decision));
  }
}

function titleRow(current) {
  const { project, versions } = info;
  const row = h('header', { class: 'title-row' }, h('h1', { class: 'title', text: project.title, title: project.title }));
  if (versions.length > 1) {
    row.append(h('select', {
      class: 'version-picker', 'aria-label': 'Version',
      onchange: (e) => {
        history.replaceState(null, '', `#v${e.target.value}`);
        showVersion(Number(e.target.value)).catch((err) => toast(err.message, 'error'));
      },
    }, versions.map((v) => h('option', { value: String(v.id), text: v.label, selected: v.id === current.id }))));
  }
  return row;
}

/** Project details and the approval actions, shown below the comment list. */
function panelFooter(current) {
  const { project, permissions } = info;
  const statusSlot = h('span', {}, statusBadge(project.status));
  const actions = h('div', { class: 'row decision-actions' });
  if (permissions.canComment) {
    actions.append(
      h('button', { class: 'btn', onclick: () => decisionDialog(current, 'changes_requested', statusSlot) }, 'Request changes'),
      h('button', { class: 'btn success', onclick: () => decisionDialog(current, 'approved', statusSlot) }, icon('check'), 'Approve'),
    );
  }
  if (permissions.allowDownload && current.source === 'upload') {
    actions.append(h('a', { class: 'btn', href: `${base}/versions/${current.id}/media?download=1` }, icon('download'), 'Download'));
  }
  return [
    actions.children.length ? actions : null,
    h('div', { class: 'project-meta' },
      h('div', { class: 'row' }, statusSlot, project.clientName ? h('span', { class: 'muted', text: project.clientName }) : null),
      project.description ? h('p', { class: 'desc', text: project.description }) : null),
  ];
}

/**
 * Show one version. `preloaded` carries the server-rendered video and comments of the
 * latest version; any other version loads its comments from the API and gets a new video.
 */
async function showVersion(versionId, preloaded = null) {
  const { project, versions, permissions } = info;
  if (!versions.length) {
    errorView(project.title, 'There is no video to review yet. Please check back later.');
    return undefined;
  }
  const current = versions.find((v) => v.id === versionId) || versions[versions.length - 1];
  const adopt = preloaded?.versionId === current.id ? preloaded : null;
  if (preloaded && !adopt) {
    // The server started loading the latest version; stop it before switching away.
    preloaded.video.removeAttribute('src');
    preloaded.video.load();
  }
  let comments = adopt?.comments;
  if (!comments) {
    try {
      ({ comments } = await api(`${base}/versions/${current.id}/comments`));
    } catch (err) {
      if (err.status === 401) return passwordView();
      throw err;
    }
  }

  const next = createWorkspace({
    video: adopt?.video,
    src: `${base}/versions/${current.id}/media`,
    fps: current.fps,
    role: 'client',
    canComment: permissions.canComment,
    requireName: true,
    comments,
    panelFooter: panelFooter(current),
    onCreate: async (payload) => (await api(`${base}/versions/${current.id}/comments`, { method: 'POST', body: payload })).comment,
  });
  mount(h('main', { class: 'review-app' }, titleRow(current), next.el));
  workspace = next;
  workspace.autoplay();
  return undefined;
}

function hashVersion() {
  const id = location.hash.match(/^#v(\d+)$/)?.[1];
  return id ? Number(id) : null;
}

async function load() {
  let preloaded = null;
  if (boot) {
    const { comments, ...rest } = boot;
    boot = null;
    info = rest;
    const latest = info.versions[info.versions.length - 1];
    if (latest) preloaded = { versionId: latest.id, comments, video: document.getElementById('review-video') };
  } else {
    try {
      info = await api(base);
    } catch (err) {
      if (err.status === 404) return errorView('Link unavailable', err.message);
      if (err.status === 429) return errorView('Slow down', err.message);
      return errorView('Something went wrong', 'Please try again in a moment.');
    }
    if (info.requiresPassword) return passwordView();
  }
  document.title = `${info.project.title} · Review`;
  try {
    await showVersion(hashVersion(), preloaded);
  } catch (err) {
    toast(err.message, 'error');
  }
  return undefined;
}

if (!token) errorView('Link unavailable', 'This review link is invalid.');
else load();
