import { api } from './api.js';
import { h, clear, icon, toast, modal, statusBadge, storage } from './dom.js';
import { createWorkspace } from './player.js?v=2';

const root = document.getElementById('app');
const token = decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] || '');
const base = `/api/review/${encodeURIComponent(token)}`;
let workspace = null;
let info = null;

function topbar(extra) {
  return h('header', { class: 'topbar' },
    h('span', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('film')), 'Open Video Review'),
    h('span', { class: 'spacer' }), extra || null);
}

function mount(...nodes) {
  workspace?.destroy();
  workspace = null;
  clear(root).append(...nodes, h('footer', { class: 'footer', text: 'Powered by Open Video Review — open-source video feedback' }));
}

function errorView(title, message) {
  mount(topbar(), h('main', { class: 'auth-wrap' },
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
  mount(topbar(), h('main', { class: 'auth-wrap' },
    h('div', { class: 'card pad-lg auth-card' },
      h('div', { class: 'row' }, icon('lock'), h('h1', { text: 'Protected review' })),
      h('p', { class: 'muted', style: { marginTop: '6px' }, text: 'Enter the password you received to view this video.' }),
      h('div', { style: { marginTop: '18px' } }, form))));
  input.focus();
}

async function decisionDialog(version, decision) {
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
    render(version.id);
  }
}

async function render(versionId) {
  const { project, versions, permissions } = info;
  if (!versions.length) {
    errorView(project.title, 'There is no video to review yet. Please check back later.');
    return;
  }
  const current = versions.find((v) => v.id === Number(versionId)) || versions[versions.length - 1];
  let comments;
  try {
    ({ comments } = await api(`${base}/versions/${current.id}/comments`));
  } catch (err) {
    if (err.status === 401) return passwordView();
    throw err;
  }

  const actions = h('div', { class: 'row' });
  if (permissions.allowDownload && current.source === 'upload') {
    actions.append(h('a', { class: 'btn', href: `${base}/versions/${current.id}/media?download=1` }, icon('download'), 'Download'));
  }
  if (permissions.canComment) {
    actions.append(
      h('button', { class: 'btn', onclick: () => decisionDialog(current, 'changes_requested') }, 'Request changes'),
      h('button', { class: 'btn success', onclick: () => decisionDialog(current, 'approved') }, icon('check'), 'Approve'),
    );
  }

  const head = h('div', { class: 'review-head' },
    h('div', {},
      h('div', { class: 'row' }, h('h1', { text: project.title }), statusBadge(project.status)),
      project.clientName ? h('p', { class: 'muted', text: project.clientName }) : null,
      project.description ? h('p', { class: 'desc', text: project.description }) : null),
    actions);

  const versionBar = versions.length > 1 ? h('div', { class: 'version-bar', style: { marginBottom: '14px' } },
    h('span', { class: 'muted', text: 'Version:' }),
    versions.map((v) => h('button', {
      class: `version-pill${v.id === current.id ? ' active' : ''}`, text: v.label,
      onclick: () => {
        history.replaceState(null, '', `#v${v.id}`);
        render(v.id);
      },
    }))) : null;

  const help = permissions.canComment
    ? h('div', { class: 'banner', style: { marginBottom: '14px' } }, h('span', { text: 'Pause the video at the exact moment, type your note and press “Add comment”. Your note is saved with the timecode so the editor sees exactly what you mean.' }))
    : null;

  const main = h('main', { class: 'container wide' }, head, versionBar, help);
  mount(topbar(), main);
  workspace = createWorkspace({
    src: `${base}/versions/${current.id}/media`,
    fps: current.fps,
    role: 'client',
    canComment: permissions.canComment,
    requireName: true,
    comments,
    onCreate: async (payload) => (await api(`${base}/versions/${current.id}/comments`, { method: 'POST', body: payload })).comment,
  });
  main.append(workspace.el);
  return undefined;
}

async function load() {
  try {
    info = await api(base);
  } catch (err) {
    if (err.status === 404) return errorView('Link unavailable', err.message);
    if (err.status === 429) return errorView('Slow down', err.message);
    return errorView('Something went wrong', 'Please try again in a moment.');
  }
  if (info.requiresPassword) return passwordView();
  document.title = `${info.project.title} · Review`;
  const hashVersion = location.hash.match(/^#v(\d+)$/)?.[1];
  try {
    await render(hashVersion);
  } catch (err) {
    toast(err.message, 'error');
  }
  return undefined;
}

if (!token) errorView('Link unavailable', 'This review link is invalid.');
else load();
