// The whole database. Every statement is idempotent, so a fresh D1 and an
// existing one both end up here. Run once per Worker isolate.
// A later change adds statements to the end of this list; never edit one that shipped.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT,
    is_owner INTEGER NOT NULL DEFAULT 0,
    is_agent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
  `CREATE TABLE IF NOT EXISTS invites (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE,
    created_by INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sprints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planned',
    started_at TEXT,
    ended_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    acceptance TEXT,
    status TEXT NOT NULL DEFAULT 'to_do',
    priority INTEGER,
    points INTEGER,
    tier TEXT NOT NULL DEFAULT 'normal',
    sprint_id INTEGER,
    repo TEXT,
    branch TEXT,
    pr_url TEXT,
    version TEXT,
    assignee_id INTEGER,
    reporter_id INTEGER NOT NULL,
    needs TEXT,
    refinement TEXT,
    blocked_reason TEXT,
    work_started_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS issues_queue ON issues (status, sprint_id, assignee_id)',
  'CREATE INDEX IF NOT EXISTS issues_assignee ON issues (assignee_id)',
  `CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'note',
    verdict TEXT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS comments_issue ON comments (issue_id)',
  `CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL,
    comment_id INTEGER,
    uploader_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    complete INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS files_issue ON files (issue_id)',
  `CREATE TABLE IF NOT EXISTS file_chunks (
    file_id INTEGER NOT NULL,
    idx INTEGER NOT NULL,
    content BLOB NOT NULL,
    PRIMARY KEY (file_id, idx)
  )`,
  `CREATE TABLE IF NOT EXISTS checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL,
    checker_id INTEGER NOT NULL,
    comment_id INTEGER,
    result TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    command TEXT NOT NULL,
    passed INTEGER NOT NULL,
    failed INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS checks_issue ON checks (issue_id)',
  `CREATE TABLE IF NOT EXISTS decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    said TEXT NOT NULL,
    reading TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    note TEXT,
    decided_by INTEGER,
    decided_at TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS decisions_issue ON decisions (issue_id)',
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL,
    actor_id INTEGER,
    type TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS events_issue ON events (issue_id)',
];
