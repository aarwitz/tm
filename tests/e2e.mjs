// End to end: starts a local Worker with an empty database and walks a story
// through the board's rules, through the API and through the CLI.
// Run with `npm run e2e`. Needs nothing but this checkout.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const PORT = 8790 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${PORT}`;
const state = mkdtempSync(join(tmpdir(), 'tm-e2e-'));
let worker;
let workerLog = '';
function startWorker(extra = []) {
  worker = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(PORT), '--persist-to', state, '--log-level', 'warn', ...extra],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  worker.stdout.on('data', (d) => { workerLog += d; });
  worker.stderr.on('data', (d) => { workerLog += d; });
}
startWorker();

async function stopWorker() {
  const exited = new Promise((r) => worker.once('exit', r));
  try { process.kill(-worker.pid, 'SIGTERM'); } catch { return; }
  await exited;
}

function stop() {
  try { process.kill(-worker.pid, 'SIGTERM'); } catch {}
  rmSync(state, { recursive: true, force: true });
}

async function waitForWorker() {
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(`${BASE}/api/version`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Worker did not start:\n${workerLog}`);
}

async function call(token, method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : await res.text(), headers: res.headers };
}

const ok = async (p) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const refused = async (p, status, pattern) => {
  const r = await p;
  assert.equal(r.status, status, JSON.stringify(r.data));
  if (pattern) assert.match(r.data.detail, pattern);
  return r.data;
};

const GOOD = `## What will look different, and where
Clients get a text the day before their session.

## For the developer
Add a cron in worker/reminders.js.`;

function tm(token, ...args) {
  return execFileSync('python3', ['cli/tm', ...args], {
    env: { ...process.env, TM_BASE_URL: BASE, TM_TOKEN: token, HOME: state },
    encoding: 'utf8',
  });
}

try {
  await waitForWorker();
  const version = await ok(call(null, 'GET', '/api/version'));
  assert.equal(version.rules_version, 1);

  // Accounts: the first person is the owner, after that it's invite-only.
  const owner = await ok(call(null, 'POST', '/api/signup', { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' }));
  assert.equal(owner.user.is_owner, true);
  await refused(call(null, 'POST', '/api/signup', { email: 'x@example.com', name: 'X', password: 'correct horse battery' }), 403, /invite/);
  const invite = await ok(call(owner.token, 'POST', '/api/invites', { email: 'rev@example.com' }));
  const inviteToken = new URL(invite.url).searchParams.get('invite');
  const reviewer = await ok(call(null, 'POST', '/api/signup', { email: 'rev@example.com', name: 'Reviewer', password: 'another long one', invite: inviteToken }));
  assert.equal(reviewer.user.is_owner, false);
  await refused(call(null, 'POST', '/api/login', { email: 'rev@example.com', password: 'wrong password!' }), 401);
  await ok(call(null, 'POST', '/api/login', { email: 'rev@example.com', password: 'another long one' }));

  const a1 = (await ok(call(owner.token, 'POST', '/api/agents', { name: 'builder-1' }))).token;
  const a2 = (await ok(call(owner.token, 'POST', '/api/agents', { name: 'checker-1' }))).token;
  await refused(call(a1, 'POST', '/api/agents', { name: 'sneaky' }), 403);

  // Sprints and filing.
  const sprint = await ok(call(owner.token, 'POST', '/api/sprints', { name: 'Week 1' }));
  await ok(call(owner.token, 'POST', `/api/sprints/${sprint.id}/start`));
  await refused(call(a1, 'POST', '/api/issues', { title: 'Reminders', description: 'Edit worker/reminders.js' }), 400, /non-technical/);
  await refused(call(a1, 'POST', '/api/issues', { title: 'Reminders', description: GOOD, needs: 'Sam: look at the logs' }), 400, /Ask not understood/);
  await refused(call(a1, 'POST', '/api/issues', { title: 'Reminders', description: GOOD, tier: 'small' }), 400, /Only a person/);
  const story = await ok(call(a1, 'POST', '/api/issues', { title: 'Remind clients the day before', description: GOOD, sprint_id: 'active', priority: 1 }));
  const other = await ok(call(owner.token, 'POST', '/api/issues', { title: 'Second story', description: 'anything goes', sprint_id: sprint.id, priority: 2 }));

  // Claiming is atomic and a held story is its holder's.
  const claimed = await ok(call(a1, 'POST', '/api/issues/claim', { top: 1 }));
  assert.deepEqual(claimed.claimed.map((i) => i.id), [story.id]);
  await refused(call(a2, 'POST', '/api/issues/claim', { id: story.id }), 409, /builder-1 holds/);
  await refused(call(a2, 'PATCH', `/api/issues/${story.id}`, { status: 'in_review' }), 409, /held by someone else/);
  await refused(call(a1, 'PATCH', `/api/issues/${other.id}`, { status: 'in_progress' }), 409, /Claim the story/);

  // Review needs a report with proof; tiers only go up for agents.
  await refused(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'in_review' }), 400, /report/);
  await refused(call(a1, 'POST', `/api/issues/${story.id}/comments`, { body: 'x'.repeat(1300) }), 400, /1200/);
  const report = await ok(call(a1, 'POST', `/api/issues/${story.id}/comments`, { body: 'Built the reminder text.', kind: 'report' }));
  await refused(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'in_review' }), 400, /picture or recording/);
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  await refused(call(a2, 'POST', `/api/issues/${story.id}/comments/${report.id}/files?name=x.png`, png, { 'content-type': 'image/png' }), 403);
  await refused(call(a2, 'POST', `/api/issues/${story.id}/files?name=x.png`, png, { 'content-type': 'image/png' }), 403, /reporter/);
  const file = await ok(call(a1, 'POST', `/api/issues/${story.id}/comments/${report.id}/files?name=after.png`, png, { 'content-type': 'image/png' }));
  const download = await fetch(BASE + file.url, { headers: { authorization: `Bearer ${a2}` } });
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), png);
  assert.match(download.headers.get('content-security-policy'), /sandbox/);
  await ok(call(a1, 'PATCH', `/api/issues/${story.id}`, { version: 'abcdef1234567890', branch: 'issue-1-reminders' }));
  await ok(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'in_review' }));
  await refused(call(a1, 'PATCH', `/api/issues/${story.id}`, { tier: 'small' }), 400);

  // Done on a normal story needs a check by someone else, and a check is a test run.
  await refused(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'done' }), 400, /passing check/);
  await refused(call(a1, 'POST', `/api/issues/${story.id}/check`, { result: 'pass', results: { commit: 'abcdef1', command: 'npm test', passed: 5, failed: 0 } }), 400, /own work/);
  await refused(call(a2, 'POST', `/api/issues/${story.id}/check`, { result: 'pass', results: { commit: 'abcdef1', command: 'npm test', passed: 0, failed: 0 } }), 400, /Reading the change/);
  await refused(call(a2, 'POST', `/api/issues/${story.id}/check`, { result: 'pass', results: { commit: '9999999', command: 'npm test', passed: 5, failed: 0 } }), 400, /recorded version/);
  await ok(call(a2, 'POST', `/api/issues/${story.id}/check`, { result: 'pass', results: { commit: 'abcdef1', command: 'npm test', passed: 5, failed: 0 } }));
  await refused(call(a1, 'POST', `/api/issues/${story.id}/review`, { verdict: 'approve' }), 403, /Only a person/);
  const done = await ok(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'done' }));
  assert.equal(done.status, 'done');

  // Risky: a plan before review, and a person's release before done. Moving back drops the approval.
  await ok(call(a1, 'POST', `/api/issues/${story.id}/reopen`, { reason: 'Also text on the morning of' }));
  await ok(call(a1, 'PATCH', `/api/issues/${story.id}`, { tier: 'risky' }));
  const report2 = await ok(call(a1, 'POST', `/api/issues/${story.id}/comments`, { body: 'Nothing to see: the text goes out by itself.', kind: 'report' }));
  assert.ok(report2.id);
  await refused(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'in_review' }), 400, /plan/);
  await ok(call(a1, 'POST', `/api/issues/${story.id}/plan`, { body: 'Plan: send to one test number first.' }));
  await ok(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'in_review' }));
  let inbox = await ok(call(reviewer.token, 'GET', '/api/needs-you'));
  assert.ok(inbox.cards.some((c) => c.type === 'release' && c.issue.id === story.id));
  await refused(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'done' }), 400, /Release/);
  await ok(call(reviewer.token, 'POST', `/api/issues/${story.id}/review`, { verdict: 'approve', body: 'Ship it.' }));
  await ok(call(a1, 'PATCH', `/api/issues/${story.id}`, { status: 'in_progress' }));
  const back = await ok(call(a1, 'GET', `/api/issues/${story.id}`));
  assert.equal(back.approved, false);

  // Questions go to the inbox with options; a person answers.
  await ok(call(a1, 'POST', `/api/issues/${story.id}/refine`, { reason: 'Text or email?', options: ['Text', 'Email'], recommend: 1 }));
  inbox = await ok(call(owner.token, 'GET', '/api/needs-you'));
  const q = inbox.cards.find((c) => c.type === 'question');
  assert.deepEqual(q.options, ['Text', 'Email']);
  await refused(call(a1, 'POST', `/api/issues/${story.id}/answer`, { option: 1 }), 403);
  const answered = await ok(call(owner.token, 'POST', `/api/issues/${story.id}/answer`, { option: 1 }));
  assert.equal(answered.refinement, null);
  assert.match(answered.comments.at(-1).body, /Answer to "Text or email\?": Text/);

  // Decision cards bind only when the owner confirms.
  const withCard = await ok(call(a1, 'POST', `/api/issues/${story.id}/decisions`, { said: 'ship it Friday', reading: 'Release on Friday, nothing earlier' }));
  const card = withCard.decisions.at(-1);
  await refused(call(reviewer.token, 'POST', `/api/decisions/${card.id}`, { action: 'confirm' }), 403);
  assert.equal((await ok(call(owner.token, 'POST', `/api/decisions/${card.id}`, { action: 'confirm' }))).status, 'confirmed');

  // Events: what the watcher sees.
  const start = await ok(call(a1, 'GET', '/api/events'));
  assert.deepEqual(start.events, []);
  await ok(call(owner.token, 'POST', `/api/issues/${story.id}/comments`, { body: 'Looks good so far' }));
  const ev = await ok(call(a1, 'GET', `/api/events?for=me&after=${start.cursor}`));
  assert.equal(ev.events.length, 1);
  assert.equal(ev.events[0].type, 'comment');

  // The CLI against the same board.
  assert.match(tm(a1, 'whoami'), /builder-1/);
  assert.match(tm(a1, 'get', String(story.id)), /Remind clients the day before/);
  assert.match(tm(a2, 'claimable'), /Second story/);
  // The answered question put story 1 back in the queue, and it outranks story 2.
  assert.match(tm(a2, 'claim', '--top', '1'), /Remind clients/);
  assert.match(tm(a1, 'rules'), /name: tm/);
  const rulesHeader = (await call(a1, 'GET', '/api/me')).headers.get('x-tm-rules');
  assert.equal(rulesHeader, '1');

  // Pages are served with their clean routes.
  for (const path of ['/', '/login', '/needs-you', '/people', `/issue/${story.id}`]) {
    const res = await fetch(BASE + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  }

  // The same board as a read-only demo: anyone can look, nobody can write.
  await stopWorker();
  startWorker(['--var', 'DEMO_AS:Reviewer']);
  await waitForWorker();
  const demoMe = await ok(call(null, 'GET', '/api/me'));
  assert.equal(demoMe.name, 'Reviewer');
  assert.equal(demoMe.demo, true);
  assert.ok((await ok(call(null, 'GET', '/api/issues'))).length > 0);
  await refused(call(null, 'POST', '/api/login', { email: 'owner@example.com', password: 'correct horse battery' }), 403, /read-only demo/);
  await refused(call(owner.token, 'POST', `/api/issues/${story.id}/comments`, { body: 'hi' }), 403, /read-only demo/);
  console.log('e2e: all good');
} catch (e) {
  console.error(e);
  console.error(workerLog.slice(-4000));
  process.exitCode = 1;
} finally {
  stop();
}
