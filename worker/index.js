// tm: the board's API and pages. One Cloudflare Worker, one D1 database.
// docs/api.md is the contract; the rules it lists are enforced here.
import { SCHEMA } from './schema.js';
import { hashPassword, verifyPassword, newToken, sha256 } from './auth.js';
import { parseHumanAsks, humanAskNames, describeLintFailure, AGENT_COMMENT_MAX_CHARS } from './story_rules.js';
import { gateFor, isApproved, isChecked, tierRefusal, checkRefusal, TIERS, STATUSES } from './gates.js';
import { VERSION, RULES_VERSION } from './version.js';
import SKILL_MD from '../skills/tm/SKILL.md';
import CLI_SOURCE from '../cli/tm';

const DAY = 24 * 60 * 60 * 1000;
const SESSION_DAYS = 30;
const INVITE_DAYS = 7;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const COMMENT_KINDS = ['note', 'report', 'plan'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
const PAGES = { '/': 'index.html', '/login': 'login.html', '/needs-you': 'needs-you.html', '/people': 'people.html' };

class Refusal extends Error {
  constructor(status, detail) { super(detail); this.status = status; }
}
const refuse = (status, detail) => { throw new Refusal(status, detail); };
const now = () => new Date().toISOString();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

async function body(request) {
  try {
    return (await request.json()) || {};
  } catch {
    refuse(400, 'The request body must be JSON.');
  }
}

const text = (v) => (v == null ? null : String(v).trim() || null);

function intOrNull(v, name, min, max) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) refuse(400, `${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

// ---- database --------------------------------------------------------------

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  schemaReady = true;
}

const first = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();

async function logEvent(env, issueId, actorId, type, detail = null) {
  await run(env, 'INSERT INTO events (issue_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?)',
    issueId, actorId, type, detail == null ? null : JSON.stringify(detail), now());
}

// ---- who is asking ---------------------------------------------------------

function cookieToken(request) {
  const m = /(?:^|;\s*)tm_session=([^;]+)/.exec(request.headers.get('cookie') || '');
  return m ? m[1] : null;
}

async function currentUser(env, request) {
  const auth = request.headers.get('authorization') || '';
  let token = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
  if (!token && request.method === 'GET') token = cookieToken(request);
  if (token) {
    return first(env, `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`, await sha256(token), now());
  }
  // A read-only demo board shows everyone what this person sees.
  if (env.DEMO_AS) return first(env, 'SELECT * FROM users WHERE name = ?', env.DEMO_AS);
  return null;
}

async function requireUser(env, request) {
  const user = await currentUser(env, request);
  if (!user) refuse(401, 'Not signed in. Run `tm login`, or `tm use-token` on an agent machine.');
  return user;
}

function requirePerson(user, what) {
  if (user.is_agent) refuse(403, `Only a person can ${what}.`);
}

function requireOwner(user) {
  if (!user.is_owner) refuse(403, 'Only the owner can do that.');
}

const publicUser = (u) => u && { id: u.id, name: u.name, email: u.email, is_owner: Boolean(u.is_owner), is_agent: Boolean(u.is_agent) };

async function startSession(env, userId, kind) {
  const token = newToken();
  const expires = new Date(Date.now() + SESSION_DAYS * DAY).toISOString();
  await run(env, 'INSERT INTO sessions (token_hash, user_id, kind, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    await sha256(token), userId, kind, expires, now());
  return { token, expires };
}

const sessionCookie = (token, maxAge) => `tm_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

// ---- accounts --------------------------------------------------------------

function validName(name) {
  const n = text(name);
  if (!n || !NAME_RE.test(n)) refuse(400, 'Names are 1 to 40 letters, digits, spaces, dots, dashes or underscores.');
  return n;
}

async function signup(env, request) {
  const b = await body(request);
  const email = text(b.email)?.toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) refuse(400, 'Enter a valid email address.');
  const name = validName(b.name);
  const password = String(b.password || '');
  if (password.length < 10) refuse(400, 'Passwords are at least 10 characters.');
  const count = (await first(env, 'SELECT COUNT(*) AS n FROM users WHERE is_agent = 0')).n;
  let invite = null;
  if (count > 0) {
    if (!b.invite) refuse(403, 'This board is invite-only. Ask the owner for an invite link.');
    invite = await first(env, 'SELECT * FROM invites WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?', await sha256(String(b.invite)), now());
    if (!invite) refuse(403, 'That invite link has expired or was already used. Ask the owner for a new one.');
    if (invite.email.toLowerCase() !== email) refuse(403, `That invite is for ${invite.email}.`);
  }
  if (await first(env, 'SELECT id FROM users WHERE email = ? OR name = ?', email, name)) refuse(409, 'That email or name is already taken.');
  const res = await run(env, 'INSERT INTO users (email, name, password_hash, is_owner, is_agent, created_at) VALUES (?, ?, ?, ?, 0, ?)',
    email, name, await hashPassword(password), count === 0 ? 1 : 0, now());
  if (invite) await run(env, 'UPDATE invites SET used_at = ? WHERE token_hash = ?', now(), invite.token_hash);
  const user = await first(env, 'SELECT * FROM users WHERE id = ?', res.meta.last_row_id);
  const { token } = await startSession(env, user.id, 'browser');
  return json({ token, user: publicUser(user) }, 201, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}

async function login(env, request) {
  const b = await body(request);
  const user = await first(env, 'SELECT * FROM users WHERE email = ? AND is_agent = 0', text(b.email)?.toLowerCase() || '');
  if (!user || !(await verifyPassword(String(b.password || ''), user.password_hash))) refuse(401, 'Wrong email or password.');
  const { token } = await startSession(env, user.id, 'browser');
  return json({ token, user: publicUser(user) }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}

async function logout(env, request) {
  const token = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') || '')?.[1]?.trim();
  if (token) await run(env, 'DELETE FROM sessions WHERE token_hash = ?', await sha256(token));
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
}

async function createInvite(env, request, user) {
  requireOwner(user);
  const email = text((await body(request)).email)?.toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) refuse(400, 'Enter a valid email address.');
  const token = newToken();
  const expires = new Date(Date.now() + INVITE_DAYS * DAY).toISOString();
  await run(env, 'INSERT INTO invites (token_hash, email, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    await sha256(token), email, user.id, expires, now());
  const url = new URL(request.url);
  return json({ url: `${url.origin}/login?invite=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`, expires_at: expires }, 201);
}

async function listAgents(env, user) {
  requireOwner(user);
  return json(await all(env, `SELECT u.name, u.created_at,
    (SELECT MAX(expires_at) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS token_expires_at
    FROM users u WHERE u.is_agent = 1 ORDER BY u.name`, now()));
}

async function mintAgentToken(env, request, user) {
  requireOwner(user);
  const name = validName((await body(request)).name);
  let agent = await first(env, 'SELECT * FROM users WHERE name = ?', name);
  if (agent && !agent.is_agent) refuse(409, `${name} is a person's account, not an agent's.`);
  if (!agent) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const res = await run(env, 'INSERT INTO users (email, name, is_owner, is_agent, created_at) VALUES (?, ?, 0, 1, ?)',
      `${slug}-${Date.now()}@agents.invalid`, name, now());
    agent = { id: res.meta.last_row_id };
  }
  await run(env, 'DELETE FROM sessions WHERE user_id = ?', agent.id);
  const { token, expires } = await startSession(env, agent.id, 'agent');
  return json({ name, token, expires_at: expires }, 201);
}

// ---- sprints ---------------------------------------------------------------

async function sprintRow(env, id) {
  const s = await first(env, 'SELECT * FROM sprints WHERE id = ?', id);
  if (!s) refuse(404, `No sprint ${id}.`);
  const counts = { to_do: 0, in_progress: 0, in_review: 0, blocked: 0, done: 0 };
  for (const r of await all(env, 'SELECT status, COUNT(*) AS n FROM issues WHERE sprint_id = ? GROUP BY status', id)) counts[r.status] = r.n;
  return { ...s, counts };
}

async function activeSprintId(env) {
  return (await first(env, "SELECT id FROM sprints WHERE status = 'active' ORDER BY id DESC LIMIT 1"))?.id ?? null;
}

async function listSprints(env) {
  const rows = await all(env, 'SELECT id FROM sprints ORDER BY id DESC');
  return json(await Promise.all(rows.map((r) => sprintRow(env, r.id))));
}

async function createSprint(env, request, user) {
  requirePerson(user, 'create a sprint');
  const name = text((await body(request)).name);
  if (!name) refuse(400, 'A sprint needs a name.');
  const res = await run(env, "INSERT INTO sprints (name, status, created_at) VALUES (?, 'planned', ?)", name, now());
  return json(await sprintRow(env, res.meta.last_row_id), 201);
}

async function startSprint(env, id, user) {
  requirePerson(user, 'start a sprint');
  await sprintRow(env, id);
  const t = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE sprints SET status = 'closed', ended_at = ? WHERE status = 'active' AND id != ?").bind(t, id),
    env.DB.prepare("UPDATE sprints SET status = 'active', started_at = COALESCE(started_at, ?), ended_at = NULL WHERE id = ?").bind(t, id),
  ]);
  return json(await sprintRow(env, id));
}

async function endSprint(env, id, user) {
  requirePerson(user, 'end a sprint');
  await sprintRow(env, id);
  await run(env, "UPDATE sprints SET status = 'closed', ended_at = ? WHERE id = ?", now(), id);
  return json(await sprintRow(env, id));
}

async function resolveSprint(env, v) {
  if (v == null || v === '') return null;
  if (v === 'active') {
    const id = await activeSprintId(env);
    if (!id) refuse(400, 'There is no active sprint.');
    return id;
  }
  const id = intOrNull(v, 'sprint', 1, 1e9);
  if (!(await first(env, 'SELECT id FROM sprints WHERE id = ?', id))) refuse(404, `No sprint ${id}.`);
  return id;
}

// ---- issues ----------------------------------------------------------------

const SUMMARY_SQL = `SELECT i.*,
  a.name AS a_name, a.is_agent AS a_agent, r.name AS r_name, r.is_agent AS r_agent,
  EXISTS (SELECT 1 FROM comments c JOIN users u ON u.id = c.author_id
    WHERE c.issue_id = i.id AND c.kind = 'review' AND c.verdict = 'approve' AND u.is_agent = 0
      AND c.author_id IS NOT i.assignee_id AND c.created_at >= COALESCE(i.work_started_at, i.created_at)) AS approved_flag,
  EXISTS (SELECT 1 FROM checks k WHERE k.issue_id = i.id AND k.result = 'pass' AND i.version IS NOT NULL
      AND k.checker_id IS NOT i.assignee_id
      AND (k.commit_sha = i.version OR (length(k.commit_sha) >= 7 AND length(i.version) >= 7
        AND (substr(k.commit_sha, 1, length(i.version)) = i.version OR substr(i.version, 1, length(k.commit_sha)) = k.commit_sha)))) AS checked_flag
  FROM issues i
  LEFT JOIN users a ON a.id = i.assignee_id
  LEFT JOIN users r ON r.id = i.reporter_id`;

const ORDER_SQL = ' ORDER BY COALESCE(i.priority, 3), i.created_at, i.id';

function summary(row) {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    points: row.points,
    tier: row.tier,
    sprint_id: row.sprint_id,
    repo: row.repo,
    branch: row.branch,
    pr_url: row.pr_url,
    version: row.version,
    assignee: row.assignee_id ? { id: row.assignee_id, name: row.a_name, is_agent: Boolean(row.a_agent) } : null,
    reporter: { id: row.reporter_id, name: row.r_name, is_agent: Boolean(row.r_agent) },
    needs: row.needs,
    needs_people: humanAskNames(row.needs),
    refinement: row.refinement ? JSON.parse(row.refinement) : null,
    blocked_reason: row.blocked_reason,
    approved: Boolean(row.approved_flag),
    checked: Boolean(row.checked_flag),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function issueRow(env, id) {
  const row = await first(env, 'SELECT * FROM issues WHERE id = ?', id);
  if (!row) refuse(404, `No story ${id}.`);
  return row;
}

async function storyParts(env, id) {
  const [comments, files, checks] = await Promise.all([
    all(env, `SELECT c.*, u.name AS author_name, u.is_agent AS author_is_agent FROM comments c
      JOIN users u ON u.id = c.author_id WHERE c.issue_id = ? ORDER BY c.id`, id),
    all(env, 'SELECT * FROM files WHERE issue_id = ? AND complete = 1 ORDER BY id', id),
    all(env, `SELECT k.*, u.name AS checker_name, u.is_agent AS checker_is_agent FROM checks k
      JOIN users u ON u.id = k.checker_id WHERE k.issue_id = ? ORDER BY k.id`, id),
  ]);
  const filesByComment = {};
  for (const f of files) if (f.comment_id) (filesByComment[f.comment_id] ||= []).push(f);
  comments.forEach((c) => { c.author_is_agent = Boolean(c.author_is_agent); });
  return { comments, files, checks, filesByComment };
}

const fileOut = (f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, url: `/api/files/${f.id}`, created_at: f.created_at });

async function issueDetail(env, id) {
  const row = await first(env, `${SUMMARY_SQL} WHERE i.id = ?`, id);
  if (!row) refuse(404, `No story ${id}.`);
  const { comments, files, checks, filesByComment } = await storyParts(env, id);
  const [decisions, events] = await Promise.all([
    all(env, `SELECT d.*, a.name AS author_name, a.is_agent AS author_agent, b.name AS decider_name FROM decisions d
      JOIN users a ON a.id = d.author_id LEFT JOIN users b ON b.id = d.decided_by WHERE d.issue_id = ? ORDER BY d.id`, id),
    all(env, `SELECT e.*, NULL AS issue_title, NULL AS issue_repo, u.name AS actor_name, u.is_agent AS actor_agent FROM events e
      LEFT JOIN users u ON u.id = e.actor_id WHERE e.issue_id = ? ORDER BY e.id DESC LIMIT 50`, id),
  ]);
  return {
    ...summary(row),
    description: row.description,
    acceptance: row.acceptance,
    comments: comments.map((c) => ({
      id: c.id, kind: c.kind, body: c.body, verdict: c.verdict, created_at: c.created_at,
      author: { id: c.author_id, name: c.author_name, is_agent: c.author_is_agent },
      files: (filesByComment[c.id] || []).map(fileOut),
    })),
    story_files: files.filter((f) => !f.comment_id).map(fileOut),
    checks: checks.map((k) => ({
      id: k.id, result: k.result, commit: k.commit_sha, command: k.command, passed: k.passed, failed: k.failed,
      created_at: k.created_at, comment_id: k.comment_id, checker: { id: k.checker_id, name: k.checker_name, is_agent: Boolean(k.checker_is_agent) },
    })),
    decisions: decisions.map(decisionOut),
    events: events.map(eventOut),
    gate: gateFor(row, comments, checks, filesByComment),
  };
}

function decisionOut(d) {
  return {
    id: d.id, issue_id: d.issue_id, said: d.said, reading: d.reading, status: d.status, note: d.note, created_at: d.created_at,
    author: { id: d.author_id, name: d.author_name, is_agent: Boolean(d.author_agent) },
    decided_by: d.decided_by ? { id: d.decided_by, name: d.decider_name } : null, decided_at: d.decided_at,
  };
}

function eventOut(e) {
  return {
    id: e.id, issue_id: e.issue_id, issue_title: e.issue_title, issue_repo: e.issue_repo, type: e.type,
    detail: e.detail ? JSON.parse(e.detail) : null, created_at: e.created_at,
    actor: e.actor_id ? { id: e.actor_id, name: e.actor_name, is_agent: Boolean(e.actor_agent) } : null,
  };
}

async function listIssues(env, url, user) {
  const q = url.searchParams;
  const where = [];
  const args = [];
  if (q.get('status')) {
    const statuses = q.get('status').split(',').filter((s) => STATUSES.includes(s));
    if (!statuses.length) refuse(400, `Status is one of ${STATUSES.join(', ')}.`);
    where.push(`i.status IN (${statuses.map(() => '?').join(',')})`);
    args.push(...statuses);
  }
  if (q.get('sprint')) { where.push('i.sprint_id = ?'); args.push(await resolveSprint(env, q.get('sprint'))); }
  if (q.get('backlog') === '1') where.push('i.sprint_id IS NULL');
  if (q.get('mine') === '1') { where.push('i.assignee_id = ?'); args.push(user.id); }
  if (q.get('repo')) { where.push('i.repo = ?'); args.push(q.get('repo')); }
  if (q.get('needs_refinement') === '1') where.push('i.refinement IS NOT NULL');
  if (q.get('claimable') === '1') {
    const active = await activeSprintId(env);
    if (!active) return json([]);
    where.push("i.status = 'to_do' AND i.assignee_id IS NULL AND i.refinement IS NULL AND i.sprint_id = ?");
    args.push(active);
  }
  if (q.get('q')) {
    const like = `%${q.get('q').replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    where.push("(i.title LIKE ? ESCAPE '\\' OR i.description LIKE ? ESCAPE '\\' OR CAST(i.id AS TEXT) = ?)");
    args.push(like, like, q.get('q').replace(/^#/, ''));
  }
  const limit = intOrNull(q.get('limit'), 'limit', 1, 1000) ?? 200;
  const rows = await all(env, `${SUMMARY_SQL}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}${ORDER_SQL} LIMIT ?`, ...args, limit);
  return json(rows.map(summary));
}

function checkDescription(user, description, isNew, asIs) {
  if (description == null) return;
  if (!user.is_agent && asIs) return;
  if (!user.is_agent) return;
  const problem = describeLintFailure(description, { isNew });
  if (problem) refuse(400, problem);
}

function normalizeNeeds(value) {
  const raw = Array.isArray(value) ? value.join('\n') : value;
  if (raw == null || String(raw).trim() === '') return null;
  try {
    return parseHumanAsks(raw).text;
  } catch (e) {
    refuse(400, e.message);
  }
}

async function createIssue(env, request, user) {
  const b = await body(request);
  const title = text(b.title);
  if (!title) refuse(400, 'A story needs a title.');
  if (title.length > 200) refuse(400, 'Keep the title under 200 characters.');
  const description = text(b.description);
  if (user.is_agent) checkDescription(user, description || '', true, false);
  const tier = b.tier ? String(b.tier) : 'normal';
  const tierProblem = tierRefusal('normal', tier, Boolean(user.is_agent));
  if (tierProblem) refuse(400, tierProblem);
  const t = now();
  const res = await run(env, `INSERT INTO issues (title, description, acceptance, status, priority, points, tier, sprint_id, repo,
    reporter_id, needs, work_started_at, created_at, updated_at) VALUES (?, ?, ?, 'to_do', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  title, description, text(b.acceptance), intOrNull(b.priority, 'priority', 1, 4), intOrNull(b.points, 'points', 0, 100), tier,
  await resolveSprint(env, b.sprint_id ?? b.sprint), text(b.repo), user.id, normalizeNeeds(b.needs), t, t, t);
  const id = res.meta.last_row_id;
  await logEvent(env, id, user.id, 'created');
  return json(await issueDetail(env, id), 201);
}

/** Agents may change the status, branch, version or PR only of a story they hold. */
function holderRefusal(user, row, what) {
  if (!user.is_agent || row.assignee_id === user.id) return;
  if (row.assignee_id) refuse(409, `This story is held by someone else, so you can't change its ${what}. Ask on the story, or they hand it on.`);
  refuse(409, `Claim the story before you change its ${what}: \`tm claim ${row.id}\`.`);
}

async function gateNow(env, row) {
  const { comments, checks, filesByComment } = await storyParts(env, row.id);
  return gateFor(row, comments, checks, filesByComment);
}

async function updateIssue(env, request, id, user) {
  const b = await body(request);
  const row = await issueRow(env, id);
  const sets = {};
  const events = [];
  const t = now();

  for (const field of ['title', 'acceptance', 'repo']) {
    if (field in b) sets[field] = text(b[field]);
  }
  if ('title' in b && !sets.title) refuse(400, 'A story needs a title.');
  if ('description' in b) {
    sets.description = text(b.description);
    checkDescription(user, sets.description || '', false, b.as_is);
  }
  if ('priority' in b) sets.priority = intOrNull(b.priority, 'priority', 1, 4);
  if ('points' in b) sets.points = intOrNull(b.points, 'points', 0, 100);
  if ('sprint_id' in b || 'sprint' in b) sets.sprint_id = await resolveSprint(env, b.sprint_id ?? b.sprint);
  if ('tier' in b) {
    const problem = tierRefusal(row.tier, String(b.tier), Boolean(user.is_agent));
    if (problem) refuse(400, problem);
    sets.tier = String(b.tier);
  }
  if ('needs' in b) sets.needs = normalizeNeeds(b.needs);
  if (b.clear_needs) sets.needs = null;
  for (const [field, label] of [['branch', 'branch'], ['pr_url', 'PR'], ['version', 'version']]) {
    if (field in b) {
      holderRefusal(user, row, label);
      sets[field] = text(b[field]);
    }
  }
  if (sets.pr_url && !/^https?:\/\//.test(sets.pr_url)) refuse(400, 'The PR must be a link.');
  if ('assignee' in b) {
    if (user.is_agent && row.assignee_id && row.assignee_id !== user.id) refuse(409, 'This story is held by someone else. Only they or a person can hand it on.');
    if (b.assignee == null || b.assignee === '' || b.assignee === 'none') {
      sets.assignee_id = null;
    } else {
      const to = await first(env, 'SELECT id FROM users WHERE name = ?', String(b.assignee));
      if (!to) refuse(404, `No one named ${b.assignee}.`);
      sets.assignee_id = to.id;
    }
    if (sets.assignee_id !== row.assignee_id) events.push(['assigned', { to: b.assignee || null }]);
  }

  let status = 'status' in b ? String(b.status) : null;
  if (b.block) {
    status = 'blocked';
    sets.blocked_reason = text(b.block);
  }
  if (b.unblock) {
    if (row.status !== 'blocked') refuse(409, 'The story is not blocked.');
    status = 'to_do';
    sets.blocked_reason = null;
  }
  if (status && status !== row.status) {
    if (!STATUSES.includes(status)) refuse(400, `Status is one of ${STATUSES.join(', ')}.`);
    holderRefusal(user, row, 'status');
    const next = { ...row, ...sets };
    if (status === 'in_review' || status === 'done') {
      const gate = await gateNow(env, next);
      const g = status === 'done' ? gate.done : gate.in_review;
      if (!g.ok) refuse(400, `Not yet ${status === 'done' ? 'done' : 'ready for review'}. Still needed: ${g.missing.join(' ')}`);
    }
    if (status === 'in_progress' || status === 'to_do') sets.work_started_at = t;
    if (status !== 'blocked') sets.blocked_reason = null;
    sets.status = status;
    events.push(['status', { from: row.status, to: status, reason: sets.blocked_reason || undefined }]);
  }

  const keys = Object.keys(sets);
  if (!keys.length) refuse(400, 'Nothing to change.');
  sets.updated_at = t;
  await run(env, `UPDATE issues SET ${Object.keys(sets).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(sets), id);
  if (!events.length) events.push(['updated', { fields: keys }]);
  for (const [type, detail] of events) await logEvent(env, id, user.id, type, detail);
  return json(await issueDetail(env, id));
}

async function deleteIssue(env, id, user) {
  requireOwner(user);
  await issueRow(env, id);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM file_chunks WHERE file_id IN (SELECT id FROM files WHERE issue_id = ?)').bind(id),
    ...['files', 'comments', 'checks', 'decisions', 'events'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE issue_id = ?`).bind(id)),
    env.DB.prepare('DELETE FROM issues WHERE id = ?').bind(id),
  ]);
  return json({ ok: true });
}

// ---- the work queue --------------------------------------------------------

async function tryClaim(env, id, user) {
  const t = now();
  const res = await run(env, `UPDATE issues SET assignee_id = ?, status = 'in_progress', work_started_at = ?, updated_at = ?
    WHERE id = ? AND assignee_id IS NULL AND status = 'to_do' AND refinement IS NULL`, user.id, t, t, id);
  if (!res.meta.changes) return false;
  await logEvent(env, id, user.id, 'claimed');
  return true;
}

async function claim(env, request, user) {
  const b = await body(request);
  const claimed = [];
  if (b.id != null) {
    const row = await issueRow(env, intOrNull(b.id, 'id', 1, 1e9));
    if (!(await tryClaim(env, row.id, user))) {
      if (row.assignee_id) {
        const holder = await first(env, 'SELECT name FROM users WHERE id = ?', row.assignee_id);
        refuse(409, `${holder?.name || 'Someone'} holds story ${row.id}. Ask on the story, or they hand it on.`);
      }
      if (row.refinement) refuse(409, `Story ${row.id} is waiting on an answer from a person.`);
      refuse(409, `Story ${row.id} is ${row.status}, not to_do.`);
    }
    claimed.push(row.id);
  } else {
    const top = intOrNull(b.top, 'top', 1, 20) ?? 1;
    const active = await activeSprintId(env);
    if (!active) refuse(409, 'There is no active sprint to claim from.');
    const candidates = await all(env, `SELECT i.id FROM issues i WHERE i.status = 'to_do' AND i.assignee_id IS NULL
      AND i.refinement IS NULL AND i.sprint_id = ?${b.repo ? ' AND i.repo = ?' : ''}${ORDER_SQL} LIMIT ?`,
    ...[active, ...(b.repo ? [b.repo] : []), top * 4]);
    for (const c of candidates) {
      if (claimed.length >= top) break;
      if (await tryClaim(env, c.id, user)) claimed.push(c.id);
    }
  }
  const rows = claimed.length ? await all(env, `${SUMMARY_SQL} WHERE i.id IN (${claimed.map(() => '?').join(',')})${ORDER_SQL}`, ...claimed) : [];
  return json({ claimed: rows.map(summary) });
}

async function release(env, request, id, user) {
  const reason = text((await body(request)).reason);
  if (!reason) refuse(400, 'Say why you are letting it go.');
  const row = await issueRow(env, id);
  if (row.assignee_id !== user.id && user.is_agent) refuse(409, "You don't hold this story.");
  const t = now();
  await run(env, "UPDATE issues SET assignee_id = NULL, status = 'to_do', work_started_at = ?, updated_at = ? WHERE id = ?", t, t, id);
  await addComment(env, id, user, 'system', `Let go: ${reason}`);
  await logEvent(env, id, user.id, 'released', { reason });
  return json(await issueDetail(env, id));
}

async function refine(env, request, id, user) {
  const b = await body(request);
  const row = await issueRow(env, id);
  const t = now();
  if (b.ready) {
    if (!row.refinement) refuse(409, 'There is no open question on this story.');
    await run(env, 'UPDATE issues SET refinement = NULL, updated_at = ? WHERE id = ?', t, id);
    if (text(b.text)) await addComment(env, id, user, 'answer', `Answer to "${JSON.parse(row.refinement).reason}": ${text(b.text)}`);
    await logEvent(env, id, user.id, 'ready');
    return json(await issueDetail(env, id));
  }
  const reason = text(b.reason);
  if (!reason) refuse(400, 'Ask the question: what do you need to know?');
  const options = (b.options || []).map((o) => text(o)).filter(Boolean);
  if (options.length === 1 || options.length > 4) refuse(400, 'Give 2 to 4 answers, or none.');
  const recommend = intOrNull(b.recommend, 'recommend', 1, Math.max(options.length, 1));
  if (recommend && !options.length) refuse(400, 'A recommendation needs answers to choose from.');
  const refinement = { reason, options, recommend, asked_by: user.name, asked_at: t };
  await run(env, "UPDATE issues SET refinement = ?, assignee_id = NULL, status = 'to_do', work_started_at = ?, updated_at = ? WHERE id = ?",
    JSON.stringify(refinement), t, t, id);
  await addComment(env, id, user, 'note', `Question: ${reason}${options.length ? `\n${options.map((o, i) => `${i + 1}. ${o}${recommend === i + 1 ? ' (recommended)' : ''}`).join('\n')}` : ''}`);
  await logEvent(env, id, user.id, 'refined', { reason });
  return json(await issueDetail(env, id));
}

async function answer(env, request, id, user) {
  requirePerson(user, 'answer a question on the board');
  const b = await body(request);
  const row = await issueRow(env, id);
  if (!row.refinement) refuse(409, 'There is no open question on this story.');
  const r = JSON.parse(row.refinement);
  let reply = text(b.text);
  if (b.option != null) {
    const n = intOrNull(b.option, 'option', 1, r.options.length || 1);
    if (!r.options.length) refuse(400, 'This question has no answers to pick from. Write one.');
    reply = r.options[n - 1] + (reply ? `. ${reply}` : '');
  }
  if (!reply) refuse(400, 'Pick an answer or write one.');
  await run(env, 'UPDATE issues SET refinement = NULL, updated_at = ? WHERE id = ?', now(), id);
  await addComment(env, id, user, 'answer', `Answer to "${r.reason}": ${reply}`);
  await logEvent(env, id, user.id, 'answered', { answer: reply });
  return json(await issueDetail(env, id));
}

// ---- comments and files ----------------------------------------------------

async function addComment(env, issueId, user, kind, text, verdict = null) {
  const res = await run(env, 'INSERT INTO comments (issue_id, author_id, kind, verdict, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    issueId, user.id, kind, verdict, text, now());
  return res.meta.last_row_id;
}

function checkCommentBody(user, value) {
  const t = text(value);
  if (!t) refuse(400, 'The comment is empty.');
  if (user.is_agent && t.length > AGENT_COMMENT_MAX_CHARS) {
    refuse(400, `Agent comments are at most ${AGENT_COMMENT_MAX_CHARS} characters (this one is ${t.length}). Say less, and attach a picture if it needs showing.`);
  }
  return t;
}

async function postComment(env, request, id, user) {
  const b = await body(request);
  await issueRow(env, id);
  const kind = b.kind ? String(b.kind) : 'note';
  if (!COMMENT_KINDS.includes(kind)) refuse(400, `Comment kind is one of ${COMMENT_KINDS.join(', ')}. Reviews and checks have their own commands.`);
  const cid = await addComment(env, id, user, kind, checkCommentBody(user, b.body));
  await logEvent(env, id, user.id, 'comment', { kind, comment_id: cid });
  const c = await first(env, 'SELECT * FROM comments WHERE id = ?', cid);
  return json({ id: c.id, kind: c.kind, body: c.body, verdict: null, created_at: c.created_at, author: { id: user.id, name: user.name, is_agent: Boolean(user.is_agent) }, files: [] }, 201);
}

async function plan(env, request, id, user) {
  const b = await body(request);
  await issueRow(env, id);
  const cid = await addComment(env, id, user, 'plan', checkCommentBody(user, b.body));
  await logEvent(env, id, user.id, 'comment', { kind: 'plan', comment_id: cid });
  return json(await issueDetail(env, id));
}

async function uploadFile(env, request, url, issueId, commentId, user) {
  const row = await issueRow(env, issueId);
  if (commentId) {
    const c = await first(env, 'SELECT * FROM comments WHERE id = ? AND issue_id = ?', commentId, issueId);
    if (!c) refuse(404, `No comment ${commentId} on story ${issueId}.`);
    if (c.author_id !== user.id) refuse(403, 'Attach files to your own comments.');
  } else if (user.is_agent && row.reporter_id !== user.id) {
    refuse(403, 'Files on the story itself are for its reporter or a person. Attach your evidence to your comment.');
  }
  const name = text(url.searchParams.get('name'))?.replace(/[\\/\r\n"]/g, '_').slice(0, 200);
  if (!name) refuse(400, 'Give the file a name: ?name=after.png');
  const mime = (request.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_FILE_BYTES) refuse(413, 'Files are at most 25 MB.');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) refuse(400, 'The file is empty.');
  if (bytes.length > MAX_FILE_BYTES) refuse(413, 'Files are at most 25 MB.');
  const res = await run(env, 'INSERT INTO files (issue_id, comment_id, uploader_id, name, mime, size, complete, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
    issueId, commentId, user.id, name, mime, bytes.length, now());
  const fileId = res.meta.last_row_id;
  for (let i = 0, idx = 0; i < bytes.length; i += CHUNK_BYTES, idx += 1) {
    await run(env, 'INSERT INTO file_chunks (file_id, idx, content) VALUES (?, ?, ?)', fileId, idx, bytes.slice(i, i + CHUNK_BYTES));
  }
  await run(env, 'UPDATE files SET complete = 1 WHERE id = ?', fileId);
  return json(fileOut(await first(env, 'SELECT * FROM files WHERE id = ?', fileId)), 201);
}

const INLINE_TYPES = /^(?:image\/(?:png|jpeg|gif|webp)|video\/(?:mp4|webm|quicktime)|audio\/|application\/pdf|text\/plain)/;

async function downloadFile(env, id) {
  const f = await first(env, 'SELECT * FROM files WHERE id = ? AND complete = 1', id);
  if (!f) refuse(404, `No file ${id}.`);
  const chunks = await all(env, 'SELECT content FROM file_chunks WHERE file_id = ? ORDER BY idx', id);
  const out = new Uint8Array(f.size);
  let offset = 0;
  for (const c of chunks) {
    const part = new Uint8Array(c.content);
    out.set(part, offset);
    offset += part.length;
  }
  const inline = INLINE_TYPES.test(f.mime);
  return new Response(out, {
    headers: {
      'content-type': inline ? f.mime : 'application/octet-stream',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${f.name}"`,
      'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=3600',
    },
  });
}

async function deleteFile(env, id, user) {
  const f = await first(env, 'SELECT * FROM files WHERE id = ?', id);
  if (!f) refuse(404, `No file ${id}.`);
  if (f.uploader_id !== user.id && !user.is_owner) refuse(403, 'Only whoever attached it, or the owner, can remove a file.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM file_chunks WHERE file_id = ?').bind(id),
    env.DB.prepare('DELETE FROM files WHERE id = ?').bind(id),
  ]);
  return json({ ok: true });
}

// ---- review, checks, plans, reopening --------------------------------------

async function review(env, request, id, user) {
  requirePerson(user, 'review work. Agents check it with a test run (`tm check`)');
  const b = await body(request);
  const row = await issueRow(env, id);
  if (row.assignee_id === user.id) refuse(403, "Nobody approves their own work. Someone other than the story's holder reviews it.");
  const verdict = b.verdict === 'approve' ? 'approve' : b.verdict === 'changes' ? 'changes' : refuse(400, 'A review approves or asks for changes.');
  const t = text(b.body) || (verdict === 'approve' ? 'Approved.' : null);
  if (!t) refuse(400, 'Say what needs to change.');
  if (verdict === 'approve' && !['in_review', 'blocked', 'in_progress'].includes(row.status)) refuse(409, `The story is ${row.status}; there is nothing to approve.`);
  await addComment(env, id, user, 'review', t, verdict);
  if (verdict === 'changes' && row.status !== 'to_do') {
    const ts = now();
    await run(env, "UPDATE issues SET status = 'in_progress', work_started_at = ?, updated_at = ? WHERE id = ?", ts, ts, id);
  }
  await logEvent(env, id, user.id, 'review', { verdict });
  return json(await issueDetail(env, id));
}

async function check(env, request, id, user) {
  const b = await body(request);
  const row = await issueRow(env, id);
  const result = String(b.result || '');
  const problem = checkRefusal(row, result, b.results, user.id);
  if (problem) refuse(400, problem);
  const r = b.results;
  const note = text(b.body) || `${result === 'pass' ? 'Passed' : 'Failed'}: ${r.command} (${r.passed} passed, ${r.failed} failed) on ${String(r.commit).slice(0, 12)}.`;
  const cid = await addComment(env, id, user, 'check', checkCommentBody(user, note));
  await run(env, `INSERT INTO checks (issue_id, checker_id, comment_id, result, commit_sha, command, passed, failed, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, user.id, cid, result, String(r.commit).trim().toLowerCase(), String(r.command).slice(0, 500),
  Number(r.passed), Number(r.failed), now());
  if (result === 'fail' && row.status === 'in_review') {
    const t = now();
    await run(env, "UPDATE issues SET status = 'in_progress', work_started_at = ?, updated_at = ? WHERE id = ?", t, t, id);
  }
  await logEvent(env, id, user.id, 'check', { result });
  return json(await issueDetail(env, id));
}

async function reopen(env, request, id, user) {
  const reason = text((await body(request)).reason);
  if (!reason) refuse(400, 'Say what still needs to change.');
  const row = await issueRow(env, id);
  if (user.is_agent && row.assignee_id !== user.id) refuse(403, 'Only the story\'s holder or a person reopens it.');
  if (!['in_review', 'done'].includes(row.status)) refuse(409, `The story is ${row.status}; reopen is for work in review or done.`);
  const t = now();
  await run(env, "UPDATE issues SET status = 'in_progress', work_started_at = ?, updated_at = ? WHERE id = ?", t, t, id);
  await addComment(env, id, user, 'system', `Reopened: ${reason}`);
  await logEvent(env, id, user.id, 'reopened', { reason });
  return json(await issueDetail(env, id));
}

async function decide(env, request, id, user) {
  const b = await body(request);
  await issueRow(env, id);
  const said = text(b.said);
  const reading = text(b.reading);
  if (!said || !reading) refuse(400, 'A decision card quotes what was said and what you took it to mean.');
  const res = await run(env, 'INSERT INTO decisions (issue_id, author_id, said, reading, created_at) VALUES (?, ?, ?, ?, ?)', id, user.id, said, reading, now());
  await logEvent(env, id, user.id, 'decision', { decision_id: res.meta.last_row_id, status: 'open' });
  return json(await issueDetail(env, id), 201);
}

async function settleDecision(env, request, decisionId, user) {
  requireOwner(user);
  const b = await body(request);
  const d = await first(env, 'SELECT * FROM decisions WHERE id = ?', decisionId);
  if (!d) refuse(404, `No decision ${decisionId}.`);
  if (d.status !== 'open') refuse(409, `That decision was already ${d.status}.`);
  const status = b.action === 'confirm' ? 'confirmed' : b.action === 'decline' ? 'declined' : refuse(400, 'Confirm or decline.');
  await run(env, 'UPDATE decisions SET status = ?, note = ?, decided_by = ?, decided_at = ? WHERE id = ?', status, text(b.note), user.id, now(), decisionId);
  await logEvent(env, d.issue_id, user.id, 'decision', { decision_id: d.id, status });
  return json(decisionOut(await first(env, `SELECT d.*, a.name AS author_name, a.is_agent AS author_agent, b.name AS decider_name
    FROM decisions d JOIN users a ON a.id = d.author_id LEFT JOIN users b ON b.id = d.decided_by WHERE d.id = ?`, decisionId)));
}

// ---- inbox and events ------------------------------------------------------

async function needsYou(env, user) {
  if (user.is_agent) return json({ cards: [] });
  const cards = [];
  const open = await all(env, `${SUMMARY_SQL} WHERE i.status != 'done' AND (i.refinement IS NOT NULL OR i.needs IS NOT NULL OR i.status = 'in_review')${ORDER_SQL}`);
  for (const row of open) {
    const issue = summary(row);
    if (issue.refinement) {
      cards.push({ type: 'question', issue, text: issue.refinement.reason, options: issue.refinement.options,
        recommend: issue.refinement.recommend, created_at: issue.refinement.asked_at });
    }
    if (issue.needs) cards.push({ type: 'ask', issue, text: issue.needs, created_at: row.updated_at });
    if (row.status === 'in_review' && row.assignee_id !== user.id && !issue.approved) {
      if (row.tier === 'risky') {
        if ((await gateNow(env, row)).in_review.ok) cards.push({ type: 'release', issue, text: 'Risky work, ready to release once you approve it.', created_at: row.updated_at });
      } else if (!issue.checked) {
        cards.push({ type: 'review', issue, text: 'Waiting for a check or a review.', created_at: row.updated_at });
      }
    }
  }
  if (user.is_owner) {
    const decisions = await all(env, `SELECT d.*, a.name AS author_name, a.is_agent AS author_agent, NULL AS decider_name
      FROM decisions d JOIN users a ON a.id = d.author_id WHERE d.status = 'open' ORDER BY d.id`);
    for (const d of decisions) {
      const row = await first(env, `${SUMMARY_SQL} WHERE i.id = ?`, d.issue_id);
      if (row) cards.push({ type: 'decision', issue: summary(row), decision_id: d.id, text: d.reading, said: d.said, created_at: d.created_at });
    }
  }
  return json({ cards });
}

async function events(env, url, user) {
  const q = url.searchParams;
  const latest = (await first(env, 'SELECT COALESCE(MAX(id), 0) AS id FROM events')).id;
  if (q.get('after') == null) return json({ events: [], cursor: latest });
  const after = intOrNull(q.get('after'), 'after', 0, 1e12);
  const limit = intOrNull(q.get('limit'), 'limit', 1, 500) ?? 100;
  let sql = `SELECT e.*, i.title AS issue_title, i.repo AS issue_repo, u.name AS actor_name, u.is_agent AS actor_agent FROM events e
    JOIN issues i ON i.id = e.issue_id LEFT JOIN users u ON u.id = e.actor_id WHERE e.id > ?`;
  const args = [after];
  if (q.get('for') === 'me') {
    sql += ` AND e.actor_id IS NOT ? AND (i.assignee_id = ? OR i.reporter_id = ?
      OR (e.type IN ('created', 'ready', 'released') AND i.status = 'to_do' AND i.assignee_id IS NULL AND i.refinement IS NULL
        AND i.sprint_id = (SELECT id FROM sprints WHERE status = 'active' ORDER BY id DESC LIMIT 1)))`;
    args.push(user.id, user.id, user.id);
  }
  const rows = await all(env, `${sql} ORDER BY e.id LIMIT ?`, ...args, limit);
  const cursor = rows.length === limit ? rows[rows.length - 1].id : latest;
  return json({ events: rows.map(eventOut), cursor });
}

// ---- routing ---------------------------------------------------------------

async function api(env, request, url) {
  const { pathname: p } = url;
  const m = request.method;
  if (p === '/api/version' && m === 'GET') return json({ version: VERSION, rules_version: RULES_VERSION });
  if (p === '/api/agent/rules' && m === 'GET') return new Response(SKILL_MD, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
  if (p === '/api/agent/cli' && m === 'GET') return new Response(CLI_SOURCE, { headers: { 'content-type': 'text/plain; charset=utf-8' } });

  await ensureSchema(env);
  if (p === '/api/signup' && m === 'POST') return signup(env, request);
  if (p === '/api/login' && m === 'POST') return login(env, request);
  if (p === '/api/logout' && m === 'POST') return logout(env, request);

  const user = await requireUser(env, request);
  if (p === '/api/me' && m === 'GET') return json({ ...publicUser(user), ...(env.DEMO_AS ? { demo: true } : {}) });
  if (p === '/api/users' && m === 'GET') return json((await all(env, 'SELECT * FROM users ORDER BY is_agent, name')).map(publicUser));
  if (p === '/api/invites' && m === 'POST') return createInvite(env, request, user);
  if (p === '/api/agents' && m === 'GET') return listAgents(env, user);
  if (p === '/api/agents' && m === 'POST') return mintAgentToken(env, request, user);
  if (p === '/api/sprints' && m === 'GET') return listSprints(env);
  if (p === '/api/sprints' && m === 'POST') return createSprint(env, request, user);
  if (p === '/api/issues' && m === 'GET') return listIssues(env, url, user);
  if (p === '/api/issues' && m === 'POST') return createIssue(env, request, user);
  if (p === '/api/issues/claim' && m === 'POST') return claim(env, request, user);
  if (p === '/api/needs-you' && m === 'GET') return needsYou(env, user);
  if (p === '/api/events' && m === 'GET') return events(env, url, user);

  let r;
  if ((r = /^\/api\/sprints\/(\d+)\/(start|end)$/.exec(p)) && m === 'POST') {
    return r[2] === 'start' ? startSprint(env, Number(r[1]), user) : endSprint(env, Number(r[1]), user);
  }
  if ((r = /^\/api\/decisions\/(\d+)$/.exec(p)) && m === 'POST') return settleDecision(env, request, Number(r[1]), user);
  if ((r = /^\/api\/files\/(\d+)$/.exec(p))) {
    if (m === 'GET') return downloadFile(env, Number(r[1]));
    if (m === 'DELETE') return deleteFile(env, Number(r[1]), user);
  }
  if ((r = /^\/api\/issues\/(\d+)\/comments\/(\d+)\/files$/.exec(p)) && m === 'POST') {
    return uploadFile(env, request, url, Number(r[1]), Number(r[2]), user);
  }
  if ((r = /^\/api\/issues\/(\d+)(?:\/([a-z]+))?$/.exec(p))) {
    const id = Number(r[1]);
    const action = r[2];
    if (!action) {
      if (m === 'GET') return json(await issueDetail(env, id));
      if (m === 'PATCH') return updateIssue(env, request, id, user);
      if (m === 'DELETE') return deleteIssue(env, id, user);
    } else if (m === 'POST') {
      const handlers = { release, refine, answer, review, check, plan, reopen, decisions: decide };
      if (action === 'comments') return postComment(env, request, id, user);
      if (action === 'files') return uploadFile(env, request, url, id, null, user);
      if (handlers[action]) return handlers[action](env, request, id, user);
    }
  }
  refuse(404, `No route ${m} ${p}.`);
}

const PAGE_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
};

async function page(env, request, url) {
  let target = PAGES[url.pathname];
  if (!target && /^\/issue\/\d+\/?$/.test(url.pathname)) target = 'issue.html';
  const assetUrl = new URL(target ? `/${target}` : url.pathname, url);
  const res = await env.ASSETS.fetch(new Request(assetUrl, request));
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(PAGE_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return page(env, request, url);
    let res;
    try {
      if (env.DEMO_AS && request.method !== 'GET') {
        refuse(403, 'This is a read-only demo. Run your own board: https://github.com/aarwitz/tm');
      }
      res = await api(env, request, url);
    } catch (e) {
      if (e instanceof Refusal) {
        res = json({ detail: e.message }, e.status);
      } else {
        console.error(e);
        res = json({ detail: 'Something went wrong on the board. Try again; if it keeps happening, check the Worker logs.' }, 500);
      }
    }
    const headers = new Headers(res.headers);
    headers.set('X-TM-Rules', String(RULES_VERSION));
    headers.set('Access-Control-Expose-Headers', 'X-TM-Rules');
    return new Response(res.body, { status: res.status, headers });
  },
};

// Exported for tests.
export { isApproved, isChecked, TIERS };
