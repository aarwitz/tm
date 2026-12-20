import { api, setToken } from './api.js';

const params = new URLSearchParams(location.search);
const invite = params.get('invite');
const errorEl = document.getElementById('error');

function show(which) {
  document.getElementById('signin').hidden = which !== 'signin';
  document.getElementById('signup').hidden = which !== 'signup';
  errorEl.hidden = true;
}

function done(result) {
  setToken(result.token);
  const next = params.get('next');
  location.href = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

function fail(err) {
  errorEl.textContent = err.message;
  errorEl.hidden = false;
}

document.querySelectorAll('[data-show]').forEach((b) => b.addEventListener('click', () => show(b.dataset.show)));

if (invite) {
  show('signup');
  document.getElementById('signup-note').textContent = 'You were invited. Pick a name and a password.';
}

document.getElementById('signin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    done(await api('/api/login', { method: 'POST', auth: false, body: { email: f.get('email'), password: f.get('password') } }));
  } catch (err) { fail(err); }
});

document.getElementById('signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = { name: f.get('name'), email: f.get('email'), password: f.get('password') };
  if (invite) body.invite = invite;
  try {
    done(await api('/api/signup', { method: 'POST', auth: false, body }));
  } catch (err) { fail(err); }
});
