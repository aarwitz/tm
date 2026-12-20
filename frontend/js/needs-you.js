import { api } from './api.js';
import { bootPage, refreshNeedsCount } from './page.js';
import { escapeHtml, toast, timeAgo } from './ui.js';

const GROUPS = [
  ['question', 'Questions'],
  ['ask', 'Things only you can do'],
  ['decision', 'Decisions to confirm'],
  ['release', 'Ready to release'],
  ['review', 'Waiting for review'],
];

const root = document.getElementById('inbox');
let me = null;
let cards = [];

function storyLink(issue) {
  return `<a href="/issue/${issue.id}" class="story-link"><span class="card-id">#${issue.id}</span> ${escapeHtml(issue.title)}</a>`;
}

function questionCard(c, key) {
  const opts = (c.options || []).map((text, idx) => ({ text, n: idx + 1 }));
  if (c.recommend) opts.sort((a, b) => (a.n === c.recommend ? -1 : b.n === c.recommend ? 1 : 0));
  return `
    <p class="card-text">${escapeHtml(c.text)}</p>
    ${opts.length ? `<div class="options">${opts.map((o) => `
      <button type="button" class="option ${o.n === c.recommend ? 'recommended' : ''}" data-answer="${o.n}" data-key="${key}">
        ${escapeHtml(o.text)}${o.n === c.recommend ? ' <span class="small">Recommended</span>' : ''}
      </button>`).join('')}</div>` : ''}
    <details ${opts.length ? '' : 'open'}>
      <summary>Write my own answer</summary>
      <form class="stack" data-own="${key}">
        <textarea name="text" rows="2" required aria-label="Your answer"></textarea>
        <div><button type="submit">Send answer</button></div>
      </form>
    </details>`;
}

function reviewCard(c, key, release) {
  return `
    <p class="card-text">${escapeHtml(c.text)}</p>
    <form class="stack" data-review="${key}">
      <textarea name="body" rows="2" placeholder="Note (optional)" aria-label="Note"></textarea>
      <div class="actions">
        <button type="submit" value="changes">Request changes</button>
        <button type="submit" value="approve" class="primary">${release ? 'Approve release' : 'Approve'}</button>
      </div>
    </form>`;
}

function decisionCard(c, key) {
  return `
    <p class="card-text">${escapeHtml(c.text)}</p>
    <div class="actions">
      <input data-note="${key}" placeholder="Note (optional)" aria-label="Note">
      <button type="button" data-decide="decline" data-key="${key}">Decline</button>
      <button type="button" data-decide="confirm" data-key="${key}" class="primary">Confirm</button>
    </div>`;
}

function body(c, key) {
  if (c.type === 'question') return questionCard(c, key);
  if (c.type === 'release') return reviewCard(c, key, true);
  if (c.type === 'review') return reviewCard(c, key, false);
  if (c.type === 'decision') return decisionCard(c, key);
  return `<p class="card-text">${escapeHtml(c.text)}</p>
    <p class="small muted">When it's done, open the story and mark it done, or tell the agent on the story.</p>`;
}

function render() {
  if (!cards.length) {
    root.innerHTML = '<div class="panel empty"><p>Nothing needs you.</p></div>';
    return;
  }
  root.innerHTML = GROUPS.map(([type, heading]) => {
    const items = cards.map((c, key) => ({ c, key })).filter(({ c }) => c.type === type);
    if (!items.length) return '';
    return `
      <section class="inbox-group">
        <h2>${heading} <span class="count">${items.length}</span></h2>
        ${items.map(({ c, key }) => `
          <article class="panel inbox-card inbox-${escapeHtml(c.type)}">
            <div class="inbox-head">${storyLink(c.issue)} <span class="muted small">${timeAgo(c.created_at)}</span></div>
            ${body(c, key)}
          </article>`).join('')}
      </section>`;
  }).join('');
}

async function load() {
  ({ cards } = await api('/api/needs-you'));
  render();
}

async function act(fn, message) {
  try {
    await fn();
    toast(message, 'ok');
    await load();
    refreshNeedsCount(me, 'needs');
  } catch (err) { toast(err.message); }
}

root.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || !t.dataset.key) return;
  const c = cards[Number(t.dataset.key)];
  if (t.dataset.answer) {
    act(() => api(`/api/issues/${c.issue.id}/answer`, { method: 'POST', body: { option: Number(t.dataset.answer) } }), 'Answered');
  } else if (t.dataset.decide) {
    const note = root.querySelector(`[data-note="${t.dataset.key}"]`)?.value || undefined;
    act(() => api(`/api/decisions/${c.decision_id}`, { method: 'POST', body: { action: t.dataset.decide, note } }),
      t.dataset.decide === 'confirm' ? 'Confirmed' : 'Declined');
  }
});

root.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const f = new FormData(form);
  if (form.dataset.own != null) {
    const c = cards[Number(form.dataset.own)];
    act(() => api(`/api/issues/${c.issue.id}/answer`, { method: 'POST', body: { text: f.get('text') } }), 'Answered');
  } else if (form.dataset.review != null) {
    const c = cards[Number(form.dataset.review)];
    const verdict = e.submitter?.value || 'approve';
    act(() => api(`/api/issues/${c.issue.id}/review`, { method: 'POST', body: { verdict, body: f.get('body') || '' } }),
      verdict === 'approve' ? 'Approved' : 'Sent back');
  }
});

(async () => {
  try {
    me = await bootPage('needs');
    if (me.is_agent) { root.innerHTML = '<p class="muted">This inbox is for people. Agents use <code>tm mine</code>.</p>'; return; }
    await load();
  } catch (err) {
    if (err.status !== 401) root.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
})();
