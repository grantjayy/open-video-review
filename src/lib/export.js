import { secondsToTimecode, formatClock, normalizeFps } from '../../public/js/timecode.js';

/**
 * Neutralise spreadsheet formula injection (CSV injection) and quote fields.
 */
export function csvCell(value) {
  let v = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  if (/[",\r\n]/.test(v)) v = `"${v.replace(/"/g, '""')}"`;
  return v;
}

function flatten(comments) {
  const roots = comments.filter((c) => !c.parent_id);
  const replies = comments.filter((c) => c.parent_id);
  return roots
    .sort((a, b) => a.time_start - b.time_start || a.id - b.id)
    .map((root) => ({ ...root, replies: replies.filter((r) => r.parent_id === root.id) }));
}

// UTF-8 byte order mark so Excel detects the encoding correctly.
const BOM = String.fromCharCode(0xfeff);

export function toCsv({ version, comments }) {
  const fps = normalizeFps(version.fps);
  const header = ['#', 'Timecode In', 'Timecode Out', 'Seconds In', 'Seconds Out', 'Author', 'Role', 'Status', 'Comment', 'Replies', 'Created At'];
  const rows = flatten(comments).map((c, i) => [
    i + 1,
    secondsToTimecode(c.time_start, fps),
    c.time_end != null ? secondsToTimecode(c.time_end, fps) : '',
    c.time_start.toFixed(3),
    c.time_end != null ? c.time_end.toFixed(3) : '',
    c.author_name,
    c.author_type,
    c.resolved ? 'resolved' : 'open',
    c.body,
    c.replies.map((r) => `${r.author_name}: ${r.body}`).join(' | '),
    c.created_at,
  ]);
  return BOM + `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function toJson({ project, version, comments }) {
  return JSON.stringify({
    generator: 'Open Video Review',
    exportedAt: new Date().toISOString(),
    project: { id: project.id, title: project.title, status: project.status },
    version: { id: version.id, label: version.label, fps: version.fps },
    comments: flatten(comments).map((c) => ({
      id: c.id,
      timecodeIn: secondsToTimecode(c.time_start, version.fps),
      timecodeOut: c.time_end != null ? secondsToTimecode(c.time_end, version.fps) : null,
      secondsIn: c.time_start,
      secondsOut: c.time_end,
      author: c.author_name,
      role: c.author_type,
      resolved: Boolean(c.resolved),
      body: c.body,
      createdAt: c.created_at,
      replies: c.replies.map((r) => ({ author: r.author_name, role: r.author_type, body: r.body, createdAt: r.created_at })),
    })),
  }, null, 2);
}

/** One-line, EDL-safe marker text. */
function edlText(value, max = 200) {
  return String(value).replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * CMX3600-style EDL with marker metadata, importable as timeline markers in
 * DaVinci Resolve (Timeline > Import > Timeline Markers from EDL).
 */
export function toEdl({ project, version, comments }) {
  const fps = normalizeFps(version.fps);
  const frame = 1 / fps;
  const lines = [`TITLE: ${edlText(`${project.title} - ${version.label}`, 70)}`, 'FCM: NON-DROP FRAME', ''];
  flatten(comments).forEach((c, i) => {
    const start = c.time_start;
    const end = c.time_end != null && c.time_end > start ? c.time_end : start + frame;
    const durationFrames = Math.max(1, Math.round((end - start) * fps));
    const tcIn = secondsToTimecode(start, fps);
    const tcOut = secondsToTimecode(end, fps);
    const num = String(i + 1).padStart(3, '0');
    const color = c.resolved ? 'ResolveColorGreen' : 'ResolveColorRed';
    lines.push(`${num}  001      V     C        ${tcIn} ${tcOut} ${tcIn} ${tcOut}  `);
    lines.push(` |C:${color} |M:${edlText(`${c.author_name}: ${c.body}`)} |D:${durationFrames}`);
    lines.push('');
  });
  return lines.join('\r\n');
}

/** Plain text checklist, handy for pasting into chats or task trackers. */
export function toText({ project, version, comments }) {
  const out = [`${project.title} — ${version.label}`, `Exported ${new Date().toISOString()}`, ''];
  flatten(comments).forEach((c, i) => {
    const range = c.time_end != null
      ? `${formatClock(c.time_start)} – ${formatClock(c.time_end)}`
      : formatClock(c.time_start);
    out.push(`${c.resolved ? '[x]' : '[ ]'} ${i + 1}. [${range}] ${c.author_name}: ${c.body.replace(/\s+/g, ' ')}`);
    for (const r of c.replies) out.push(`      ↳ ${r.author_name}: ${r.body.replace(/\s+/g, ' ')}`);
  });
  return `${out.join('\n')}\n`;
}
