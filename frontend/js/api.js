// Fetch wrapper for the tm API. The bearer token lives in localStorage; the
// server also sets a cookie on login, which only GETs (attachments) use.

const TOKEN_KEY = 'tm_token';

export function getToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* private mode: the session just won't stick */ }
}

function toLogin() {
  const next = location.pathname + location.search;
  location.href = `/login?next=${encodeURIComponent(next)}`;
}

/**
 * api('/api/issues', { method: 'POST', body: {...} }). Throws Error(detail) on
 * failure, with .status set. A 401 sends the browser to the sign-in page.
 */
export async function api(path, { method = 'GET', body, raw, contentType, auth = true } = {}) {
  const headers = {};
  const token = getToken();
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) {
    payload = raw;
    headers['Content-Type'] = contentType || 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new Error('Could not reach the board. Check your connection and try again.');
  }
  if (res.status === 401 && auth) {
    setToken(null);
    toLogin();
    throw Object.assign(new Error('Signed out'), { status: 401 });
  }
  const type = res.headers.get('Content-Type') || '';
  const data = type.includes('application/json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    const detail = (data && typeof data === 'object' && data.detail) || (typeof data === 'string' && data) || `Request failed (${res.status})`;
    throw Object.assign(new Error(detail), { status: res.status });
  }
  return data;
}

export async function signOut() {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* signing out anyway */ }
  setToken(null);
  location.href = '/login';
}

/** Signed-in user, or a redirect to sign in. */
export async function requireMe() {
  if (!getToken()) {
    // A read-only demo board answers without a token.
    const res = await fetch('/api/me', { credentials: 'same-origin' }).catch(() => null);
    if (res && res.ok) return res.json();
    toLogin();
    throw new Error('Signed out');
  }
  return api('/api/me');
}
