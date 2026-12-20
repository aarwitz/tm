// Every signed-in page starts here: who am I, the top bar, the inbox count.
import { api, requireMe, signOut } from './api.js';
import { renderHeader } from './ui.js';

export async function bootPage(active) {
  const me = await requireMe();
  renderHeader(me, active, { onSignOut: signOut });
  if (!me.is_agent) refreshNeedsCount(me, active);
  return me;
}

export async function refreshNeedsCount(me, active) {
  try {
    const { cards } = await api('/api/needs-you');
    renderHeader(me, active, { needsCount: cards.length, onSignOut: signOut });
  } catch { /* the count is a nicety */ }
}
