import { api } from './api.js';
import { bootPage, refreshNeedsCount } from './page.js';
import { escapeHtml, markdown, toast, timeAgo, STATUS_LABEL, TIER_LABEL, formatSize } from './ui.js';

const id = Number((/\/issue\/(\d+)/.exec(location.pathname) || [])[1] || new URLSearchParams(location.search).get('id'));
const root = document.getElementById('story');
const state = { me: null, issue: null, users: [], editing: null };

const KIND_LABEL = { report: 'Report', plan: 'Plan', review: 'Review', check: 'Check', answer: 'Answer', system: 'Board', note: '' };

function safeUrl(url) {
  return /^https?:\/\//i.test(String(url || '')) ? url : null;
}

function isPerson() { return state.me && !state.me.is_agent; }
function isAssignee() { return state.issue.assignee && state.issue.assignee.id === state.me.id; }

function who(user) {
  if (!user) return '<span class="muted">nobody</span>';
  return `${escapeHtml(user.name)}${user.is_agent ? ' <span class="agent-tag">agent</span>' : ''}`;
}

function files(list) {
  if (!list || !list.length) return '';
  return `<div class="files">${list.map((f) => {
    const url = escapeHtml(f.url);
    const name = escapeHtml(f.name);
    const mime = String(f.mime || '');
    if (mime.startsWith('image/')) return `<a href="${url}" target="_blank" rel="noopener" class="file-image"><img src="${url}" alt="${name}" loading="lazy"></a>`;
    if (mime.startsWith('video/')) return `<video src="${url}" controls preload="metadata" class="file-video"></video>`;
    return `<a href="${url}" target="_blank" rel="noopener" class="file-link">${name} <span class="muted small">${formatSize(f.size)}</span></a>`;
  }).join('')}</div>`;
}

function select(field, options, current, enabled) {
  return `<select data-field="${field}" ${enabled ? '' : 'disabled'} aria-label="${field}">${options.map(([v, label]) =>
    `<option value="${escapeHtml(v)}" ${String(v) === String(current ?? '') ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>`;
}

function metaSection(i) {
  const canEdit = isPerson() || !i.assignee || isAssignee();
  const tiers = Object.entries(TIER_LABEL).filter(([v]) => isPerson() || v !== 'small' || i.tier === 'small');
  const pr = safeUrl(i.pr_url);
  return `
    <dl class="meta">
      <div><dt>Status</dt><dd>${select('status', Object.entries(STATUS_LABEL), i.status, canEdit)}</dd></div>
      <div><dt>Size</dt><dd>${select('tier', tiers, i.tier, canEdit)}</dd></div>
      <div><dt>Priority</dt><dd>${select('priority', [['', 'Unset'], ['1', 'P1 urgent'], ['2', 'P2'], ['3', 'P3'], ['4', 'P4 low']], i.priority, canEdit)}</dd></div>
      <div><dt>Assignee</dt><dd>${isPerson()
        ? select('assignee', [['', 'Nobody'], ...state.users.map((u) => [u.name, u.name + (u.is_agent ? ' (agent)' : '')])], i.assignee?.name, true)
        : who(i.assignee)}</dd></div>
      <div><dt>Filed by</dt><dd>${who(i.reporter)}</dd></div>
      ${i.points != null ? `<div><dt>Points</dt><dd>${escapeHtml(i.points)}</dd></div>` : ''}
      ${i.repo ? `<div><dt>Repo</dt><dd>${escapeHtml(i.repo)}</dd></div>` : ''}
      ${i.branch ? `<div><dt>Branch</dt><dd><code>${escapeHtml(i.branch)}</code></dd></div>` : ''}
      ${i.version ? `<div><dt>Version</dt><dd><code>${escapeHtml(String(i.version).slice(0, 12))}</code></dd></div>` : ''}
      ${pr ? `<div><dt>Pull request</dt><dd><a href="${escapeHtml(pr)}" target="_blank" rel="noopener">${escapeHtml(pr.replace(/^https?:\/\//, ''))}</a></dd></div>` : ''}
      <div><dt>Updated</dt><dd>${timeAgo(i.updated_at)}</dd></div>
    </dl>
    ${i.blocked_reason ? `<p class="callout callout-blocked"><strong>Blocked:</strong> ${escapeHtml(i.blocked_reason)}</p>` : ''}`;
}

function needsSection(i) {
  if (!i.needs) return '';
  const lines = String(i.needs).split('\n').filter(Boolean);
  return `
    <section class="callout callout-needs">
      <h2>Waiting on a person</h2>
      <ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
      ${isPerson() ? '<button type="button" data-act="clear-needs">Mark as done</button>' : ''}
    </section>`;
}

function refinementSection(i) {
  const r = i.refinement;
  if (!r) return '';
  const opts = r.options || [];
  const order = opts.map((text, idx) => ({ text, n: idx + 1 }));
  if (r.recommend) order.sort((a, b) => (a.n === r.recommend ? -1 : b.n === r.recommend ? 1 : 0));
  return `
    <section class="callout callout-question">
      <h2>Question</h2>
      <p>${escapeHtml(r.reason)}</p>
      <p class="muted small">Asked by ${escapeHtml(r.asked_by?.name || r.asked_by || 'someone')} ${timeAgo(r.asked_at)}</p>
      ${isPerson() ? `
        <div class="options">${order.map((o) => `<button type="button" class="option ${o.n === r.recommend ? 'recommended' : ''}" data-answer="${o.n}">
          ${escapeHtml(o.text)}${o.n === r.recommend ? ' <span class="small">Recommended</span>' : ''}</button>`).join('')}</div>
        <form class="stack" id="own-answer">
          <label>Or write your own answer <textarea name="text" rows="2" required></textarea></label>
          <div><button type="submit">Send answer</button></div>
        </form>` : `<button type="button" data-act="ready">Mark ready (a person answered)</button>`}
    </section>`;
}

function gateSection(i) {
  const g = i.gate || {};
  if (i.status === 'done') return '';
  const block = (label, part) => {
    if (!part) return '';
    if (part.ok) return `<li class="ok">${label}: nothing left</li>`;
    return `<li><strong>${label}:</strong><ul>${part.missing.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul></li>`;
  };
  const showReview = i.status === 'to_do' || i.status === 'in_progress' || i.status === 'blocked';
  return `
    <section class="panel gate">
      <h2>What's left</h2>
      <ul>${showReview ? block('Before review', g.in_review) : ''}${block('Before done', g.done)}</ul>
      <p class="small muted">${i.approved ? 'Approved by a person this round.' : 'Not approved yet.'} ${i.checked ? 'A check passed on this version.' : ''}</p>
    </section>`;
}

function textSection(i) {
  const canEdit = isPerson() || isAssignee() || (i.reporter && i.reporter.id === state.me.id);
  if (state.editing === 'description') {
    return `
      <section class="panel">
        <form id="edit-text" class="stack">
          <label>Description <textarea name="description" rows="14">${escapeHtml(i.description || '')}</textarea></label>
          <label>Acceptance <textarea name="acceptance" rows="4">${escapeHtml(i.acceptance || '')}</textarea></label>
          ${isPerson() ? '<label class="check"><input type="checkbox" name="as_is"> Save as is (skip the plain-language check)</label>' : ''}
          <div class="actions"><button type="button" data-act="cancel-edit">Cancel</button><button type="submit" class="primary">Save</button></div>
        </form>
      </section>`;
  }
  return `
    <section class="panel prose">
      <div class="section-head"><h2>Description</h2>${canEdit ? '<button type="button" class="link-button" data-act="edit">Edit</button>' : ''}</div>
      ${i.description ? markdown(i.description) : '<p class="muted">No description.</p>'}
      ${i.acceptance ? `<h3>Acceptance</h3>${markdown(i.acceptance)}` : ''}
      ${files(i.story_files)}
    </section>`;
}

function reviewSection(i) {
  if (!isPerson() || isAssignee() || i.status === 'done') return '';
  if (i.status !== 'in_review') return '';
  return `
    <section class="panel">
      <h2>${i.tier === 'risky' ? 'Release' : 'Review'}</h2>
      <form id="review" class="stack">
        <label>Note <textarea name="body" rows="2" placeholder="What you looked at, or what to change"></textarea></label>
        <div class="actions">
          <button type="submit" name="verdict" value="changes">Request changes</button>
          <button type="submit" name="verdict" value="approve" class="primary">${i.tier === 'risky' ? 'Approve release' : 'Approve'}</button>
        </div>
      </form>
    </section>`;
}

function checksSection(i) {
  if (!i.checks?.length) return '';
  return `
    <section class="panel">
      <h2>Checks</h2>
      <ul class="plain">${i.checks.map((c) => `
        <li class="check-row check-${escapeHtml(c.result)}">
          <strong>${c.result === 'pass' ? 'Passed' : 'Failed'}</strong>
          on <code>${escapeHtml(String(c.commit || '').slice(0, 12))}</code>
          (${escapeHtml(c.passed)} passed, ${escapeHtml(c.failed)} failed)
          by ${who(c.checker)} <span class="muted small">${timeAgo(c.created_at)}</span>
          ${c.command ? `<div class="small muted"><code>${escapeHtml(c.command)}</code></div>` : ''}
        </li>`).join('')}</ul>
    </section>`;
}

function decisionsSection(i) {
  if (!i.decisions?.length) return '';
  return `
    <section class="panel">
      <h2>Decisions</h2>
      ${i.decisions.map((d) => `
        <div class="decision decision-${escapeHtml(d.status)}">
          <p><span class="muted small">You said</span><br>${escapeHtml(d.said)}</p>
          <p><span class="muted small">Taken to mean</span><br>${escapeHtml(d.reading)}</p>
          <p class="small muted">${escapeHtml(d.status)}${d.decided_by ? ` by ${escapeHtml(d.decided_by.name)}` : ''}${d.note ? `: ${escapeHtml(d.note)}` : ''} · filed by ${who(d.author)} ${timeAgo(d.created_at)}</p>
          ${state.me.is_owner && d.status === 'open' ? `
            <div class="actions">
              <input data-note-for="${d.id}" placeholder="Note (optional)" aria-label="Note">
              <button type="button" data-decide="decline" data-decision="${d.id}">Decline</button>
              <button type="button" data-decide="confirm" data-decision="${d.id}" class="primary">Confirm</button>
            </div>` : ''}
        </div>`).join('')}
    </section>`;
}

function commentsSection(i) {
  const comments = i.comments || [];
  return `
    <section class="panel">
      <h2>Activity</h2>
      <ol class="comments">${comments.map((c) => {
        const label = c.kind === 'review' ? (c.verdict === 'approve' ? 'Approved' : 'Changes requested') : KIND_LABEL[c.kind] || '';
        return `
          <li class="comment comment-${escapeHtml(c.kind)} ${c.verdict ? `verdict-${escapeHtml(c.verdict)}` : ''}">
            <div class="comment-head">
              ${who(c.author)} ${label ? `<span class="kind kind-${escapeHtml(c.kind)}">${label}</span>` : ''}
              <span class="muted small">${timeAgo(c.created_at)}</span>
            </div>
            <div class="prose">${markdown(c.body)}</div>
            ${files(c.files)}
          </li>`;
      }).join('') || '<li class="muted">No comments yet.</li>'}</ol>
      <form id="comment" class="stack composer">
        <label>Comment <textarea name="body" rows="3" required></textarea></label>
        <div class="row">
          <label>Kind ${select('kind', [['note', 'Note'], ['report', 'Report'], ['plan', 'Plan']], 'note', true).replace('data-field="kind"', 'name="kind"')}</label>
          <label>Files <input type="file" name="files" multiple></label>
        </div>
        <div class="actions"><button type="submit" class="primary">Post</button></div>
      </form>
    </section>`;
}

function dangerSection() {
  if (!state.me.is_owner) return '';
  return `<section class="danger"><button type="button" data-act="delete" class="danger-button">Delete story</button></section>`;
}

function render() {
  const i = state.issue;
  document.title = `#${i.id} ${i.title} · tm`;
  const canTitle = isPerson() || isAssignee() || (i.reporter && i.reporter.id === state.me.id);
  root.innerHTML = `
    <div class="story-head">
      ${state.editing === 'title'
        ? `<form id="edit-title" class="inline grow"><input name="title" value="${escapeHtml(i.title)}" required maxlength="200" aria-label="Title"><button type="submit" class="primary">Save</button><button type="button" data-act="cancel-edit">Cancel</button></form>`
        : `<h1><span class="card-id">#${i.id}</span> ${escapeHtml(i.title)}</h1>${canTitle ? '<button type="button" class="link-button" data-act="edit-title">Rename</button>' : ''}`}
    </div>
    ${needsSection(i)}
    ${refinementSection(i)}
    <div class="story-grid">
      <div class="story-main">
        ${textSection(i)}
        ${reviewSection(i)}
        ${checksSection(i)}
        ${decisionsSection(i)}
        ${commentsSection(i)}
      </div>
      <aside class="story-side">
        ${metaSection(i)}
        ${gateSection(i)}
        ${dangerSection()}
      </aside>
    </div>`;
}

async function reload() {
  state.issue = await api(`/api/issues/${id}`);
  render();
}

async function run(fn, okMessage) {
  try {
    const result = await fn();
    if (result && result.id === id && result.comments) state.issue = result;
    else await reload();
    state.editing = null;
    render();
    if (okMessage) toast(okMessage, 'ok');
    if (isPerson()) refreshNeedsCount(state.me, 'board');
  } catch (err) {
    toast(err.message);
    render();
  }
}

root.addEventListener('change', (e) => {
  const field = e.target.dataset.field;
  if (!field) return;
  let value = e.target.value;
  if (field === 'priority') value = value ? Number(value) : null;
  if (field === 'assignee') value = value || null;
  run(() => api(`/api/issues/${id}`, { method: 'PATCH', body: { [field]: value } }), 'Saved');
});

let deleteArmed = false;
root.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const act = t.dataset.act;
  if (act === 'edit') { state.editing = 'description'; render(); }
  else if (act === 'edit-title') { state.editing = 'title'; render(); }
  else if (act === 'cancel-edit') { state.editing = null; render(); }
  else if (act === 'clear-needs') run(() => api(`/api/issues/${id}`, { method: 'PATCH', body: { clear_needs: true } }), 'Cleared');
  else if (act === 'ready') run(() => api(`/api/issues/${id}/refine`, { method: 'POST', body: { ready: true } }), 'Back in the queue');
  else if (act === 'delete') {
    if (!deleteArmed) { deleteArmed = true; t.textContent = 'Click again to delete for good'; return; }
    api(`/api/issues/${id}`, { method: 'DELETE' }).then(() => { location.href = '/'; }, (err) => toast(err.message));
  } else if (t.dataset.answer) {
    run(() => api(`/api/issues/${id}/answer`, { method: 'POST', body: { option: Number(t.dataset.answer) } }), 'Answered');
  } else if (t.dataset.decide) {
    const note = root.querySelector(`[data-note-for="${t.dataset.decision}"]`)?.value || undefined;
    run(() => api(`/api/decisions/${t.dataset.decision}`, { method: 'POST', body: { action: t.dataset.decide, note } }),
      t.dataset.decide === 'confirm' ? 'Confirmed' : 'Declined');
  }
});

root.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const f = new FormData(form);
  if (form.id === 'edit-title') {
    run(() => api(`/api/issues/${id}`, { method: 'PATCH', body: { title: f.get('title') } }), 'Saved');
  } else if (form.id === 'edit-text') {
    const body = { description: f.get('description'), acceptance: f.get('acceptance') };
    if (f.get('as_is')) body.as_is = true;
    run(() => api(`/api/issues/${id}`, { method: 'PATCH', body }), 'Saved');
  } else if (form.id === 'own-answer') {
    run(() => api(`/api/issues/${id}/answer`, { method: 'POST', body: { text: f.get('text') } }), 'Answered');
  } else if (form.id === 'review') {
    const verdict = e.submitter?.value || 'approve';
    run(() => api(`/api/issues/${id}/review`, { method: 'POST', body: { verdict, body: f.get('body') || '' } }),
      verdict === 'approve' ? 'Approved' : 'Sent back');
  } else if (form.id === 'comment') {
    const picked = [...form.querySelector('input[type=file]').files];
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const comment = await api(`/api/issues/${id}/comments`, { method: 'POST', body: { body: f.get('body'), kind: f.get('kind') } });
      for (const file of picked) {
        await api(`/api/issues/${id}/comments/${comment.id}/files?name=${encodeURIComponent(file.name)}`, {
          method: 'POST', raw: file, contentType: file.type || 'application/octet-stream',
        });
      }
      await reload();
      toast('Posted', 'ok');
    } catch (err) {
      toast(err.message);
      await reload().catch(() => {});
    } finally {
      button.disabled = false;
    }
  }
});

(async () => {
  if (!id) { root.innerHTML = '<p>No story given.</p>'; return; }
  try {
    state.me = await bootPage('board');
    const [issue, users] = await Promise.all([api(`/api/issues/${id}`), api('/api/users').catch(() => [])]);
    state.issue = issue;
    state.users = users;
    render();
  } catch (err) {
    if (err.status === 404) root.innerHTML = `<p>There is no story #${escapeHtml(id)}.</p>`;
    else if (err.status !== 401) root.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
})();
