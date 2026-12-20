// Shared helpers for every page. Importable in Node: nothing here touches the
// DOM until a function that needs it is called.

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Inline markdown on text that is already escaped. Links are only kept when
// they are http(s); the URL is escaped already, so it can't break out of href.
function inline(escaped) {
  const codes = [];
  let s = escaped.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, text, url) => {
    if (!/^https?:\/\//i.test(url)) return text;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (whole, pre, url) =>
    `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return s;
}

/** A small, safe markdown renderer: everything is escaped before any markup is added. */
export function markdown(text) {
  const lines = escapeHtml(text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null; // { tag, items }
  let fence = null;

  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    list = null;
  };

  for (const line of lines) {
    if (fence) {
      if (/^```/.test(line)) {
        out.push(`<pre><code>${fence.join('\n')}</code></pre>`);
        fence = null;
      } else fence.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); fence = []; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushPara(); flushList();
      const level = Math.min(h[1].length + 2, 6);
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const tag = ul ? 'ul' : 'ol';
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push((ul || ol)[1]);
      continue;
    }
    const quote = /^&gt;\s?(.*)$/.exec(line);
    if (quote) { flushPara(); flushList(); out.push(`<blockquote>${inline(quote[1])}</blockquote>`); continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line.trim());
  }
  if (fence) out.push(`<pre><code>${fence.join('\n')}</code></pre>`);
  flushPara();
  flushList();
  return out.join('\n');
}

export function timeAgo(iso, now = Date.now()) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

export const STATUS_LABEL = {
  to_do: 'To do',
  in_progress: 'In progress',
  in_review: 'In review',
  blocked: 'Blocked',
  done: 'Done',
};

export const TIER_LABEL = { small: 'Small', normal: 'Normal', risky: 'Risky' };

export function priorityLabel(p) {
  return p ? `P${p}` : '';
}

export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function toast(message, kind = 'error') {
  let host = document.getElementById('toasts');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toasts';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.classList.add('leaving'), kind === 'error' ? 6000 : 2500);
  setTimeout(() => el.remove(), kind === 'error' ? 6400 : 2900);
}

/** Render the top bar. `me` is the signed-in user; `active` is the current page key. */
export function renderHeader(me, active, { needsCount = 0, onSignOut } = {}) {
  const header = document.getElementById('top');
  if (!header) return;
  const link = (key, href, label, extra = '') =>
    `<a href="${href}" class="${active === key ? 'active' : ''}">${label}${extra}</a>`;
  const badge = needsCount ? ` <span class="badge" aria-label="${needsCount} waiting">${needsCount}</span>` : '';
  const demo = me?.demo
    ? `<div class="demo-banner">A read-only demo, seen as ${escapeHtml(me.name)}. <a href="https://github.com/aarwitz/tm">Run your own board</a>.</div>`
    : '';
  header.innerHTML = `${demo}
    <div class="top-inner">
      <a href="/" class="brand">tm</a>
      <nav>
        ${link('board', '/', 'Board')}
        ${me && !me.is_agent ? link('needs', '/needs-you', 'Needs you', badge) : ''}
        ${me && me.is_owner ? link('people', '/people', 'People') : ''}
      </nav>
      <div class="me">
        <span class="me-name">${escapeHtml(me?.name || '')}</span>
        ${me?.demo ? '' : '<button type="button" class="link-button" id="sign-out">Sign out</button>'}
      </div>
    </div>`;
  header.querySelector('#sign-out')?.addEventListener('click', () => onSignOut && onSignOut());
}

/** Copy text and say so. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied', 'ok');
  } catch {
    toast('Could not copy. Select it and copy by hand.');
  }
}
