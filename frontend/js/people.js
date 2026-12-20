import { api } from './api.js';
import { bootPage } from './page.js';
import { escapeHtml, toast, copyText } from './ui.js';

const $ = (id) => document.getElementById(id);

function oneTime(label, value, warning) {
  return `
    <div class="callout callout-secret">
      <p><strong>${escapeHtml(label)}</strong></p>
      <div class="secret"><code>${escapeHtml(value)}</code><button type="button" data-copy="${escapeHtml(value)}">Copy</button></div>
      ${warning ? `<p class="small">${escapeHtml(warning)}</p>` : ''}
    </div>`;
}

async function loadAgents() {
  const agents = await api('/api/agents');
  $('agents').innerHTML = agents.map((a) => `
    <li>
      <span><strong>${escapeHtml(a.name)}</strong>
        <span class="muted small">${a.token_expires_at ? `token expires ${new Date(a.token_expires_at).toLocaleDateString()}` : 'no live token'}</span></span>
      <button type="button" data-token="${escapeHtml(a.name)}">New token</button>
    </li>`).join('') || '<li class="muted">No agents yet.</li>';
}

async function loadUsers() {
  const users = await api('/api/users');
  $('users').innerHTML = users.map((u) => `
    <li>
      <span><strong>${escapeHtml(u.name)}</strong> <span class="muted small">${escapeHtml(u.email || '')}</span></span>
      <span class="small muted">${u.is_owner ? 'Owner' : u.is_agent ? 'Agent' : 'Person'}</span>
    </li>`).join('');
}

async function mint(name) {
  const result = await api('/api/agents', { method: 'POST', body: { name } });
  $('token-result').innerHTML = oneTime(`Token for ${result.name}`, result.token,
    `Shown once. On that machine run "tm use-token" and paste it. Any earlier token for ${result.name} stopped working just now. Expires ${new Date(result.expires_at).toLocaleDateString()}.`);
  await Promise.all([loadAgents(), loadUsers()]);
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.copy) copyText(t.dataset.copy);
  else if (t.dataset.token) {
    try { await mint(t.dataset.token); } catch (err) { toast(err.message); }
  }
});

$('invite').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { url, expires_at } = await api('/api/invites', { method: 'POST', body: { email: new FormData(e.target).get('email') } });
    $('invite-result').innerHTML = oneTime('Send them this link', url, `Works until ${new Date(expires_at).toLocaleDateString()}.`);
    e.target.reset();
  } catch (err) { toast(err.message); }
});

$('agent').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await mint(new FormData(e.target).get('name'));
    e.target.reset();
  } catch (err) { toast(err.message); }
});

(async () => {
  try {
    const me = await bootPage('people');
    if (!me.is_owner) {
      document.querySelector('main').innerHTML = '<h1>People</h1><p class="muted">Only the board\'s owner manages people and agents.</p>';
      return;
    }
    await Promise.all([loadAgents(), loadUsers()]);
  } catch (err) {
    if (err.status !== 401) toast(err.message);
  }
})();
