import { api, setCsrfToken, uploadFile } from './api.js';
import {
  h, clear, icon, toast, modal, confirmDialog, relativeTime, formatBytes, statusBadge, STATUS_LABELS,
} from './dom.js';
import { createWorkspace } from './player.js?v=2';

const root = document.getElementById('app');
const session = { user: null, setupRequired: false, allowRegistration: false };
let workspace = null;

const FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

// ---------- Shell ----------
function topbar() {
  return h('header', { class: 'topbar' },
    h('a', { class: 'brand', href: '#/' }, h('span', { class: 'brand-mark' }, icon('film')), 'Open Video Review'),
    h('span', { class: 'spacer' }),
    session.user ? h('span', { class: 'user', text: session.user.name }) : null,
    session.user ? h('button', { class: 'btn ghost sm', onclick: () => changePassword() }, icon('settings'), h('span', { class: 'hide-sm', text: 'Account' })) : null,
    session.user ? h('button', { class: 'btn ghost sm', onclick: logout }, icon('logout'), 'Sign out') : null);
}

function mount(...nodes) {
  workspace?.destroy();
  workspace = null;
  clear(root).append(topbar(), ...nodes);
}

// ---------- Auth ----------
function authView(mode) {
  const isSetup = mode === 'setup';
  const isRegister = mode === 'register';
  const error = h('p', { class: 'form-error', role: 'alert' });
  const fields = [];
  if (isSetup || isRegister) fields.push(h('label', { class: 'field' }, 'Name', h('input', { name: 'name', type: 'text', required: true, autocomplete: 'name', maxlength: '100' })));
  fields.push(h('label', { class: 'field' }, 'Email', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'email' })));
  fields.push(h('label', { class: 'field' }, 'Password', h('input', {
    name: 'password', type: 'password', required: true, minlength: isSetup || isRegister ? '10' : null,
    autocomplete: isSetup || isRegister ? 'new-password' : 'current-password',
  })));
  const submit = h('button', { class: 'btn primary block', type: 'submit' }, isSetup ? 'Create admin account' : isRegister ? 'Create account' : 'Sign in');
  const form = h('form', { class: 'stack', novalidate: true }, ...fields, error, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    const data = Object.fromEntries(new FormData(form));
    try {
      const path = isSetup ? '/api/auth/setup' : isRegister ? '/api/auth/register' : '/api/auth/login';
      const res = await api(path, { method: 'POST', body: data });
      session.user = res.user;
      session.setupRequired = false;
      setCsrfToken(res.csrfToken);
      location.hash = '#/';
      route();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  let footer = null;
  if (!isSetup && session.allowRegistration) {
    footer = h('p', { class: 'muted', style: { marginTop: '16px', textAlign: 'center' } },
      isRegister ? 'Already have an account? ' : 'No account yet? ',
      h('a', { href: isRegister ? '#/login' : '#/register', text: isRegister ? 'Sign in' : 'Create one' }));
  }

  mount(h('main', { class: 'auth-wrap' },
    h('div', { class: 'card pad-lg auth-card' },
      h('h1', { text: isSetup ? 'Welcome 👋' : isRegister ? 'Create account' : 'Sign in' }),
      h('p', { class: 'muted', text: isSetup
        ? 'Create the first editor account for this Open Video Review instance.'
        : 'Review videos with your clients, frame by frame.' }),
      form, footer)));
  form.querySelector('input')?.focus();
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } finally {
    session.user = null;
    setCsrfToken(null);
    location.hash = '#/login';
    route();
  }
}

async function changePassword() {
  const err = h('p', { class: 'form-error' });
  const current = h('input', { type: 'password', autocomplete: 'current-password' });
  const next = h('input', { type: 'password', autocomplete: 'new-password', minlength: '10' });
  const ok = await modal({
    title: 'Change password',
    body: (close) => {
      const form = h('form', { class: 'stack' },
        h('label', { class: 'field' }, 'Current password', current),
        h('label', { class: 'field' }, 'New password (min. 10 characters)', next),
        err,
        h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => close(false) }, 'Cancel'),
          h('button', { class: 'btn primary', type: 'submit' }, 'Update password')));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/auth/password', { method: 'POST', body: { currentPassword: current.value, newPassword: next.value } });
          close(true);
        } catch (ex) {
          err.textContent = ex.message;
        }
      });
      return form;
    },
  });
  if (ok) toast('Password updated. Other sessions were signed out.', 'success');
}

// ---------- Projects list ----------
async function projectsView() {
  const grid = h('div', { class: 'grid cards' });
  mount(h('main', { class: 'container' },
    h('div', { class: 'page-head' },
      h('div', {}, h('h1', { text: 'Projects' }), h('p', { class: 'sub', text: 'Upload cuts, share a review link and collect timestamped notes.' })),
      h('button', { class: 'btn primary', onclick: newProject }, icon('plus'), 'New project')),
    grid));

  const { projects } = await api('/api/projects');
  if (!projects.length) {
    grid.replaceWith(h('div', { class: 'card empty' },
      icon('film'),
      h('h2', { text: 'No projects yet' }),
      h('p', { text: 'Create your first project, upload a cut and send the review link to your client.' }),
      h('div', { style: { marginTop: '16px' } }, h('button', { class: 'btn primary', onclick: newProject }, icon('plus'), 'New project'))));
    return;
  }
  for (const p of projects) {
    grid.append(h('a', { class: 'card project-card', href: `#/projects/${p.id}` },
      h('div', { class: 'thumb' }, icon('film')),
      h('div', { class: 'row', style: { justifyContent: 'space-between' } },
        h('h2', { text: p.title }), statusBadge(p.status)),
      p.clientName ? h('p', { class: 'muted', text: p.clientName }) : null,
      h('div', { class: 'meta' },
        h('span', { text: p.latestVersion ? `Latest: ${p.latestVersion}` : 'No versions' }),
        h('span', { text: `${p.openComments} open / ${p.totalComments} notes` }),
        h('span', { text: `Updated ${relativeTime(p.updatedAt)}` }))));
  }
}

async function projectForm({ title, submitLabel, initial = {} }) {
  const err = h('p', { class: 'form-error' });
  const inputs = {
    title: h('input', { type: 'text', maxlength: '160', required: true, value: initial.title || '', placeholder: 'e.g. Spring campaign – 30s spot' }),
    clientName: h('input', { type: 'text', maxlength: '160', value: initial.clientName || '', placeholder: 'e.g. Example Brand Co.' }),
    description: h('textarea', { maxlength: '4000', placeholder: 'Notes for your client (optional)' }),
  };
  inputs.description.value = initial.description || '';
  return modal({
    title,
    body: (close) => {
      const form = h('form', { class: 'stack' },
        h('label', { class: 'field' }, 'Project title', inputs.title),
        h('label', { class: 'field' }, 'Client', inputs.clientName),
        h('label', { class: 'field' }, 'Description', inputs.description),
        err,
        h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => close(null) }, 'Cancel'),
          h('button', { class: 'btn primary', type: 'submit' }, submitLabel)));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!inputs.title.value.trim()) {
          err.textContent = 'Title is required.';
          return;
        }
        close({ title: inputs.title.value, clientName: inputs.clientName.value, description: inputs.description.value });
      });
      setTimeout(() => inputs.title.focus(), 0);
      return form;
    },
  });
}

async function newProject() {
  const data = await projectForm({ title: 'New project', submitLabel: 'Create project' });
  if (!data) return;
  try {
    const { project } = await api('/api/projects', { method: 'POST', body: data });
    location.hash = `#/projects/${project.id}`;
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------- Project detail ----------
async function projectView(projectId, versionId) {
  let data;
  try {
    data = await api(`/api/projects/${projectId}`);
  } catch (err) {
    if (err.status === 404) {
      mount(h('main', { class: 'container' }, h('div', { class: 'card empty' }, h('h2', { text: 'Project not found' }), h('a', { href: '#/', text: 'Back to projects' }))));
      return;
    }
    throw err;
  }
  const { project, versions, shareLinks, decisions } = data;
  const current = versions.find((v) => String(v.id) === String(versionId)) || versions[versions.length - 1] || null;

  const statusSelect = h('select', {
    'aria-label': 'Project status', style: { width: 'auto' },
    onchange: async (e) => {
      try {
        await api(`/api/projects/${project.id}`, { method: 'PATCH', body: { status: e.target.value } });
        toast('Status updated.', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    },
  }, Object.entries(STATUS_LABELS).map(([value, label]) => h('option', { value, text: label, selected: value === project.status })));

  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('a', { href: '#/', class: 'muted row', style: { gap: '6px', marginBottom: '8px' } }, icon('back'), 'Projects'),
      h('h1', { text: project.title }),
      h('p', { class: 'sub', text: [project.clientName, project.description].filter(Boolean).join(' — ') || 'No description' })),
    h('div', { class: 'row' },
      statusSelect,
      h('button', { class: 'btn', onclick: () => editProject(project) }, icon('settings'), 'Edit'),
      h('button', { class: 'btn', disabled: !versions.length, onclick: () => shareDialog(project) }, icon('link'), 'Share'),
      h('button', { class: 'btn primary', onclick: () => uploadDialog(project, versions) }, icon('upload'), 'New version')));

  const versionBar = h('div', { class: 'version-bar' },
    versions.map((v) => h('button', {
      class: `version-pill${current && v.id === current.id ? ' active' : ''}`, text: v.label,
      onclick: () => { location.hash = `#/projects/${project.id}/v/${v.id}`; },
    })),
    current ? h('span', { class: 'spacer', style: { flex: 1 } }) : null,
    current ? h('button', { class: 'btn sm', onclick: () => exportDialog(current) }, icon('download'), 'Export notes') : null);

  const main = h('main', { class: 'container wide' }, head);

  if (!current) {
    main.append(h('div', { class: 'card empty' },
      icon('upload'),
      h('h2', { text: 'Upload your first cut' }),
      h('p', { text: 'MP4, MOV or WebM. You can also link a video hosted elsewhere over HTTPS.' }),
      h('div', { style: { marginTop: '16px' } }, h('button', { class: 'btn primary', onclick: () => uploadDialog(project, versions) }, icon('upload'), 'Upload video'))));
    mount(main);
    return;
  }

  main.append(versionBar, h('div', { style: { height: '14px' } }));
  const { comments } = await api(`/api/versions/${current.id}/comments`);
  mount(main);

  workspace = createWorkspace({
    src: `/api/versions/${current.id}/media`,
    fps: current.fps,
    role: 'editor',
    canComment: true,
    comments,
    onCreate: async (payload) => (await api(`/api/versions/${current.id}/comments`, { method: 'POST', body: payload })).comment,
    onResolve: async (c, resolved) => (await api(`/api/comments/${c.id}`, { method: 'PATCH', body: { resolved } })).comment,
    onDelete: async (c) => api(`/api/comments/${c.id}`, { method: 'DELETE' }),
  });
  main.append(workspace.el);

  // Side sections: versions, share links, decisions
  const versionList = h('div', { class: 'list' }, versions.slice().reverse().map((v) => h('div', { class: 'list-item' },
    h('div', { class: 'grow' },
      h('div', { class: 'title', text: v.label }),
      h('div', { class: 'hint', text: `${v.source === 'external' ? 'External link' : `${v.originalName || 'Upload'} · ${formatBytes(v.size)}`} · ${v.fps} fps · ${relativeTime(v.createdAt)}` })),
    h('button', {
      class: 'btn sm ghost danger', 'aria-label': `Delete ${v.label}`,
      onclick: async () => {
        if (!(await confirmDialog(`Delete ${v.label}?`, 'The video file and all of its comments will be deleted permanently.', { confirmLabel: 'Delete version', danger: true }))) return;
        await api(`/api/versions/${v.id}`, { method: 'DELETE' });
        toast('Version deleted.', 'success');
        location.hash = `#/projects/${project.id}`;
        route();
      },
    }, icon('trash')))));

  const linkList = h('div', { class: 'list' });
  if (!shareLinks.length) linkList.append(h('p', { class: 'hint', text: 'No share links yet. Click "Share" to invite your client.' }));
  for (const l of shareLinks) {
    const state = l.revoked ? h('span', { class: 'badge danger', text: 'Revoked' })
      : l.expired ? h('span', { class: 'badge danger', text: 'Expired' })
        : h('span', { class: 'badge status-approved', text: 'Active' });
    linkList.append(h('div', { class: 'list-item' },
      h('div', { class: 'grow' },
        h('div', { class: 'row', style: { gap: '8px' } }, h('span', { class: 'title', text: l.label }), state),
        h('div', { class: 'hint', text: [
          `…/r/${l.tokenHint}…`,
          l.hasPassword ? 'password' : null,
          l.canComment ? 'can comment' : 'view only',
          l.allowDownload ? 'download allowed' : null,
          l.expiresAt ? `expires ${new Date(l.expiresAt).toLocaleDateString()}` : null,
        ].filter(Boolean).join(' · ') })),
      !l.revoked ? h('button', {
        class: 'btn sm ghost danger',
        onclick: async () => {
          if (!(await confirmDialog('Revoke link?', 'Anyone using this link will lose access immediately.', { confirmLabel: 'Revoke', danger: true }))) return;
          await api(`/api/share-links/${l.id}`, { method: 'DELETE' });
          toast('Link revoked.', 'success');
          route();
        },
      }, 'Revoke') : null));
  }

  const decisionList = h('div', { class: 'list' });
  if (!decisions.length) decisionList.append(h('p', { class: 'hint', text: 'Client approvals and change requests will appear here.' }));
  for (const d of decisions) {
    decisionList.append(h('div', { class: 'list-item' },
      h('div', { class: 'grow' },
        h('div', { class: 'row', style: { gap: '8px' } }, statusBadge(d.decision), h('span', { class: 'title', text: `${d.authorName} · ${d.versionLabel}` })),
        d.note ? h('p', { class: 'muted', style: { marginTop: '4px', whiteSpace: 'pre-wrap' }, text: d.note }) : null,
        h('div', { class: 'hint', text: relativeTime(d.createdAt) }))));
  }

  main.append(h('div', { class: 'side-sections' },
    h('section', { class: 'card' }, h('h2', { text: 'Versions' }), versionList),
    h('section', { class: 'card' }, h('h2', { text: 'Share links' }), linkList),
    h('section', { class: 'card' }, h('h2', { text: 'Client decisions' }), decisionList)));
}

async function editProject(project) {
  const result = await modal({
    title: 'Project settings',
    body: (close) => h('div', { class: 'stack' },
      h('button', { class: 'btn', onclick: () => close('edit') }, icon('settings'), 'Edit details'),
      h('button', { class: 'btn danger', onclick: () => close('delete') }, icon('trash'), 'Delete project')),
  });
  if (result === 'edit') {
    const data = await projectForm({ title: 'Edit project', submitLabel: 'Save changes', initial: project });
    if (!data) return;
    try {
      await api(`/api/projects/${project.id}`, { method: 'PATCH', body: data });
      toast('Project updated.', 'success');
      route();
    } catch (err) {
      toast(err.message, 'error');
    }
  } else if (result === 'delete') {
    if (!(await confirmDialog('Delete project?', `“${project.title}”, all versions, video files, comments and share links will be deleted permanently.`, { confirmLabel: 'Delete project', danger: true }))) return;
    await api(`/api/projects/${project.id}`, { method: 'DELETE' });
    toast('Project deleted.', 'success');
    location.hash = '#/';
  }
}

async function uploadDialog(project, versions) {
  const err = h('p', { class: 'form-error' });
  const label = h('input', { type: 'text', maxlength: '80', value: `v${versions.length + 1}` });
  const fps = h('select', {}, FPS_PRESETS.map((f) => h('option', { value: String(f), text: `${f} fps`, selected: f === 25 })));
  const file = h('input', { type: 'file', accept: 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm' });
  const url = h('input', { type: 'url', placeholder: 'https://example.com/cut-v2.mp4' });
  const bar = h('div');
  const progressWrap = h('div', { class: 'progress-bar hidden' }, bar);
  let mode = 'file';
  const fileSection = h('div', { class: 'stack' }, h('label', { class: 'field' }, 'Video file (MP4, MOV, WebM)', file));
  const urlSection = h('div', { class: 'stack hidden' }, h('label', { class: 'field' }, 'Direct HTTPS video URL', url),
    h('p', { class: 'hint', text: 'Must be a direct link to a video file that browsers can play.' }));
  const tabs = h('div', { class: 'tabs' },
    h('button', { type: 'button', class: 'active', text: 'Upload file', onclick: (e) => switchMode('file', e.target) }),
    h('button', { type: 'button', text: 'Link URL', onclick: (e) => switchMode('url', e.target) }));
  function switchMode(next, btn) {
    mode = next;
    for (const b of tabs.children) b.classList.toggle('active', b === btn);
    fileSection.classList.toggle('hidden', next !== 'file');
    urlSection.classList.toggle('hidden', next !== 'url');
  }

  const created = await modal({
    title: 'Add a new version',
    body: (close) => {
      const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Add version');
      const form = h('form', { class: 'stack' },
        tabs,
        h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
          h('label', { class: 'field', style: { flex: 1 } }, 'Version label', label),
          h('label', { class: 'field', style: { flex: 1 } }, 'Frame rate', fps)),
        fileSection, urlSection, progressWrap, err,
        h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => close(null) }, 'Cancel'), submit));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.textContent = '';
        submit.disabled = true;
        try {
          let res;
          if (mode === 'file') {
            const f = file.files[0];
            if (!f) throw new Error('Please choose a video file.');
            progressWrap.classList.remove('hidden');
            const qs = new URLSearchParams({ label: label.value, fps: fps.value, filename: f.name });
            res = await uploadFile(`/api/projects/${project.id}/versions/upload?${qs}`, f, (p) => { bar.style.width = `${Math.round(p * 100)}%`; });
          } else {
            res = await api(`/api/projects/${project.id}/versions`, { method: 'POST', body: { label: label.value, externalUrl: url.value, fps: Number(fps.value) } });
          }
          close(res.version);
        } catch (ex) {
          err.textContent = ex.message;
          submit.disabled = false;
        }
      });
      return form;
    },
  });
  if (created) {
    toast(`${created.label} added.`, 'success');
    location.hash = `#/projects/${project.id}/v/${created.id}`;
    route();
  }
}

async function shareDialog(project) {
  const err = h('p', { class: 'form-error' });
  const label = h('input', { type: 'text', maxlength: '80', value: 'Client review' });
  const password = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Optional, min. 10 characters' });
  const expires = h('select', {},
    h('option', { value: '', text: 'Never' }),
    [1, 7, 14, 30, 90].map((d) => h('option', { value: String(d), text: `${d} day${d > 1 ? 's' : ''}`, selected: d === 30 })));
  const canComment = h('input', { type: 'checkbox', checked: true });
  const allowDownload = h('input', { type: 'checkbox' });

  const result = await modal({
    title: 'Share for review',
    body: (close) => {
      const form = h('form', { class: 'stack' },
        h('p', { class: 'muted', text: 'Clients can watch every version of this project and leave timestamped comments — no account needed.' }),
        h('label', { class: 'field' }, 'Link name (only you see this)', label),
        h('label', { class: 'field' }, 'Password protection', password),
        h('label', { class: 'field' }, 'Expires after', expires),
        h('label', { class: 'check' }, canComment, 'Allow comments & approval'),
        h('label', { class: 'check' }, allowDownload, 'Allow video download'),
        err,
        h('div', { class: 'row', style: { justifyContent: 'flex-end' } },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => close(null) }, 'Cancel'),
          h('button', { class: 'btn primary', type: 'submit' }, icon('link'), 'Create link')));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api(`/api/projects/${project.id}/share-links`, {
            method: 'POST',
            body: {
              label: label.value,
              password: password.value || undefined,
              expiresInDays: expires.value ? Number(expires.value) : undefined,
              canComment: canComment.checked,
              allowDownload: allowDownload.checked,
            },
          });
          close(res);
        } catch (ex) {
          err.textContent = ex.message;
        }
      });
      return form;
    },
  });
  if (!result) return;

  const input = h('input', { type: 'text', readonly: true, value: result.url });
  await modal({
    title: 'Link created',
    body: h('div', { class: 'stack' },
      h('div', { class: 'banner warning' }, h('span', { text: 'Copy this link now. For security, only a hash is stored and the full link cannot be shown again.' })),
      h('div', { class: 'copy-box' }, input,
        h('button', {
          class: 'btn primary',
          onclick: async () => {
            try {
              await navigator.clipboard.writeText(result.url);
              toast('Link copied to clipboard.', 'success');
            } catch {
              input.select();
              toast('Press Ctrl+C to copy.', 'info');
            }
          },
        }, icon('copy'), 'Copy')),
      h('a', { href: result.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open client view in a new tab →' })),
    actions: [{ label: 'Done', value: true, class: 'primary' }],
  });
  route();
}

async function exportDialog(version) {
  const link = (format, title, desc) => h('a', {
    class: 'list-item', href: `/api/versions/${version.id}/export?format=${format}`, download: '', style: { color: 'inherit', textDecoration: 'none' },
  },
  icon('download'),
  h('div', { class: 'grow' }, h('div', { class: 'title', text: title }), h('div', { class: 'hint', text: desc })));
  await modal({
    title: `Export notes — ${version.label}`,
    body: h('div', { class: 'list' },
      link('csv', 'CSV spreadsheet', 'Excel, Numbers, Google Sheets. Includes timecodes and replies.'),
      link('edl', 'EDL markers', 'Import as timeline markers in DaVinci Resolve.'),
      link('txt', 'Plain-text checklist', 'Paste into chat, email or your task tracker.'),
      link('json', 'JSON', 'For scripts and integrations.')),
  });
}

// ---------- Router ----------
async function route() {
  const hash = location.hash.replace(/^#/, '') || '/';
  try {
    if (!session.user) {
      if (session.setupRequired) return authView('setup');
      if (hash === '/register' && session.allowRegistration) return authView('register');
      return authView('login');
    }
    const m = hash.match(/^\/projects\/(\d+)(?:\/v\/(\d+))?$/);
    if (m) return await projectView(m[1], m[2]);
    return await projectsView();
  } catch (err) {
    if (err.status === 401) {
      session.user = null;
      return authView('login');
    }
    toast(err.message, 'error');
    return undefined;
  }
}

async function init() {
  try {
    const state = await api('/api/auth/state');
    Object.assign(session, state);
    setCsrfToken(state.csrfToken);
  } catch {
    toast('Could not reach the server.', 'error');
  }
  window.addEventListener('hashchange', route);
  route();
}

init();
