import { api } from './api.js';
import { bootPage } from './page.js';
import { escapeHtml, toast, STATUS_LABEL, priorityLabel, timeAgo } from './ui.js';

const COLUMNS = ['to_do', 'in_progress', 'in_review', 'blocked', 'done'];
const state = { me: null, sprints: [], active: null, issues: [], backlog: [], filter: '' };

const $ = (id) => document.getElementById(id);

function matches(issue) {
  const q = state.filter.trim().toLowerCase();
  if (!q) return true;
  return [`#${issue.id}`, issue.title, issue.assignee?.name, issue.repo]
    .some((v) => String(v || '').toLowerCase().includes(q));
}

function chips(issue) {
  const out = [];
  if (issue.tier === 'risky') out.push('<span class="chip chip-risky">Risky</span>');
  if (issue.tier === 'small') out.push('<span class="chip chip-small">Small</span>');
  if (issue.priority) out.push(`<span class="chip chip-p${issue.priority}">${priorityLabel(issue.priority)}</span>`);
  if (issue.refinement) out.push('<span class="chip chip-question">Question</span>');
  if (issue.needs_people?.length) out.push(`<span class="chip chip-needs">NEEDS: ${escapeHtml(issue.needs_people.join(', '))}</span>`);
  return out.join('');
}

// Teal while an agent works on it, gold while it waits on a person, dim once done.
function light(issue) {
  if (issue.status === 'done') return ' card-done';
  const waits = issue.needs_people?.length || issue.refinement
    || (issue.status === 'in_review' && issue.tier === 'risky' && !issue.approved);
  if (waits) return ' card-waiting';
  if (issue.status === 'in_progress' && issue.assignee?.is_agent) return ' card-live';
  return '';
}

function card(issue) {
  return `
    <a class="card${light(issue)}" href="/issue/${issue.id}" draggable="true" data-id="${issue.id}">
      <span class="card-id">#${issue.id}</span>
      <span class="card-title">${escapeHtml(issue.title)}</span>
      <span class="card-chips">${chips(issue)}</span>
      <span class="card-foot">${issue.assignee ? escapeHtml(issue.assignee.name) : '<span class="muted">Unclaimed</span>'}</span>
    </a>`;
}

function renderBoard() {
  const board = $('board');
  if (!state.active) { board.innerHTML = ''; board.hidden = true; return; }
  board.hidden = false;
  const visible = state.issues.filter(matches);
  board.innerHTML = COLUMNS.map((status) => {
    const items = visible.filter((i) => i.status === status);
    return `
      <div class="column" data-status="${status}">
        <h3>${STATUS_LABEL[status]} <span class="count">${items.length}</span></h3>
        <div class="column-body">${items.map(card).join('') || '<p class="muted small column-empty">Nothing here</p>'}</div>
      </div>`;
  }).join('');
}

function sprintOptions(includeBacklog) {
  const open = state.sprints.filter((s) => s.status !== 'closed');
  return (includeBacklog ? '<option value="">Backlog</option>' : '') +
    open.map((s) => `<option value="${s.id}" ${state.active && s.id === state.active.id ? 'selected' : ''}>${escapeHtml(s.name)}${s.status === 'active' ? ' (active)' : ''}</option>`).join('');
}

function renderBacklog() {
  const list = $('backlog');
  const visible = state.backlog.filter(matches);
  const canMove = state.sprints.some((s) => s.status !== 'closed');
  list.innerHTML = visible.map((issue) => `
    <li class="story-row">
      <a href="/issue/${issue.id}"><span class="card-id">#${issue.id}</span> ${escapeHtml(issue.title)}</a>
      <span class="card-chips">${chips(issue)}</span>
      <span class="muted small">${timeAgo(issue.created_at)}</span>
      ${canMove ? `<span class="move"><select aria-label="Sprint for #${issue.id}" data-sprint-for="${issue.id}">${sprintOptions(false)}</select>
        <button type="button" data-move="${issue.id}">Move to sprint</button></span>` : ''}
    </li>`).join('') || '<li class="muted">The backlog is empty.</li>';
}

function renderSprintHeader() {
  const a = state.active;
  $('sprint-name').textContent = a ? a.name : 'Board';
  $('sprint-meta').textContent = a ? `Started ${timeAgo(a.started_at)}` : '';
  const none = $('no-sprint');
  if (!a) {
    none.hidden = false;
    none.innerHTML = state.me.is_agent
      ? '<p>No sprint is running. A person has to start one.</p>'
      : '<p>No sprint is running. Create one below, or start one you already made.</p>';
  } else none.hidden = true;

  const controls = $('sprint-controls');
  if (state.me.is_agent) { controls.hidden = true; return; }
  controls.hidden = false;
  const planned = state.sprints.filter((s) => s.status === 'planned');
  controls.innerHTML = `
    <form id="new-sprint" class="inline">
      <input name="name" placeholder="New sprint name" required aria-label="New sprint name">
      <button type="submit">Create sprint</button>
    </form>
    ${planned.map((s) => `<button type="button" data-start="${s.id}">Start ${escapeHtml(s.name)}</button>`).join('')}
    ${a ? `<button type="button" data-end="${a.id}">End ${escapeHtml(a.name)}</button>` : ''}`;
}

function render() {
  renderSprintHeader();
  renderBoard();
  renderBacklog();
}

async function load() {
  state.sprints = await api('/api/sprints');
  state.active = state.sprints.find((s) => s.status === 'active') || null;
  const [issues, backlog] = await Promise.all([
    state.active ? api('/api/issues?sprint=active') : Promise.resolve([]),
    api('/api/issues?backlog=1'),
  ]);
  state.issues = issues;
  state.backlog = backlog.filter((i) => i.status !== 'done');
  render();
}

// Drag a card to another column.
let dragging = null;
document.addEventListener('dragstart', (e) => {
  const el = e.target.closest?.('.card');
  if (!el) return;
  dragging = Number(el.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(dragging));
  el.classList.add('dragging');
});
document.addEventListener('dragend', (e) => {
  e.target.closest?.('.card')?.classList.remove('dragging');
  document.querySelectorAll('.column.over').forEach((c) => c.classList.remove('over'));
});
$('board').addEventListener('dragover', (e) => {
  const col = e.target.closest('.column');
  if (!col || dragging == null) return;
  e.preventDefault();
  document.querySelectorAll('.column.over').forEach((c) => c !== col && c.classList.remove('over'));
  col.classList.add('over');
});
$('board').addEventListener('drop', async (e) => {
  const col = e.target.closest('.column');
  if (!col || dragging == null) return;
  e.preventDefault();
  const id = dragging;
  dragging = null;
  const issue = state.issues.find((i) => i.id === id);
  const status = col.dataset.status;
  if (!issue || issue.status === status) { renderBoard(); return; }
  const before = issue.status;
  issue.status = status;
  renderBoard();
  try {
    const updated = await api(`/api/issues/${id}`, { method: 'PATCH', body: { status } });
    Object.assign(issue, updated);
    renderBoard();
  } catch (err) {
    issue.status = before;
    renderBoard();
    toast(err.message);
  }
});

$('filter').addEventListener('input', (e) => { state.filter = e.target.value; renderBoard(); renderBacklog(); });

document.addEventListener('click', async (e) => {
  const t = e.target;
  try {
    if (t.dataset.start) {
      await api(`/api/sprints/${t.dataset.start}/start`, { method: 'POST' });
      await load();
    } else if (t.dataset.end) {
      await api(`/api/sprints/${t.dataset.end}/end`, { method: 'POST' });
      await load();
    } else if (t.dataset.move) {
      const sel = document.querySelector(`[data-sprint-for="${t.dataset.move}"]`);
      await api(`/api/issues/${t.dataset.move}`, { method: 'PATCH', body: { sprint_id: Number(sel.value) } });
      toast('Moved', 'ok');
      await load();
    }
  } catch (err) { toast(err.message); }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'new-sprint') return;
  e.preventDefault();
  const name = new FormData(e.target).get('name');
  try {
    await api('/api/sprints', { method: 'POST', body: { name } });
    await load();
  } catch (err) { toast(err.message); }
});

// New story dialog.
const dialog = $('story-dialog');
$('new-story').addEventListener('click', () => {
  $('sprint-select').innerHTML = sprintOptions(true);
  dialog.showModal();
});
$('story-cancel').addEventListener('click', () => dialog.close());
$('story-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = { title: f.get('title'), tier: f.get('tier') };
  for (const k of ['description', 'acceptance', 'repo']) if (f.get(k)) body[k] = f.get(k);
  for (const k of ['priority', 'points', 'sprint_id']) if (f.get(k)) body[k] = Number(f.get(k));
  if (f.get('as_is')) body.as_is = true;
  try {
    const issue = await api('/api/issues', { method: 'POST', body });
    dialog.close();
    e.target.reset();
    location.href = `/issue/${issue.id}`;
  } catch (err) { toast(err.message); }
});

(async () => {
  try {
    state.me = await bootPage('board');
    if (state.me.is_agent) document.querySelector('#story-form .check').hidden = true;
    await load();
  } catch (err) {
    if (err.status !== 401) toast(err.message);
  }
})();
