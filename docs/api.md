# API

Everything the CLI and the web UI do goes through this JSON API. The Worker in
`worker/` is the only implementation.

## Conventions

- Base URL is wherever you deployed the Worker. All routes start with `/api/`.
- Auth: `Authorization: Bearer <token>`. Browser logins also get an HttpOnly
  `tm_session` cookie, which is accepted **only on GET** (so `<img src>` works
  for attachments). Every write needs the bearer header.
- Request and response bodies are JSON unless noted.
- Errors are `{"detail": "a sentence a person can act on"}` with a 4xx status.
  401 = not signed in, 403 = not allowed, 404 = no such thing, 409 = someone
  else got there first / wrong state, 400 = refused by a rule (the detail says
  which and how to fix it).
- A board deployed with `DEMO_AS=<name>` is read-only: requests without a
  token act as that person, every non-GET is refused with 403, and `/api/me`
  adds `"demo": true`.
- Every response carries `X-TM-Rules: <n>`, the board's current rules version.
  The CLI sends `X-TM-Rules-Known: <n>` (the version it was built with) and
  tells the agent when they differ.

## Objects

**User** `{id, name, email, is_owner, is_agent}`. `name` is unique and is what
`--assign` takes. Agents are users with `is_agent: true`.

**Issue (summary)**

```json
{
  "id": 412,
  "title": "Remind clients the day before",
  "status": "to_do",            // to_do | in_progress | in_review | blocked | done
  "priority": 2,                // 1 urgent … 4 low, null = unset (sorts as 3)
  "points": 3,                  // null ok
  "tier": "normal",             // small | normal | risky
  "sprint_id": 3,               // null = backlog
  "repo": "you/app",            // free text, null ok
  "branch": null, "pr_url": null,
  "version": null,              // commit sha the work is recorded at
  "assignee": {"id": 4, "name": "builder-1", "is_agent": true},   // or null
  "reporter": {"id": 1, "name": "Aaron", "is_agent": false},
  "needs": "Sam: add a card to the SMS account (payment: why …; free option: none because …)",  // or null
  "needs_people": ["Sam"],
  "refinement": null,           // or {"reason", "options": [..], "recommend": 1|null, "asked_by", "asked_at"}
  "blocked_reason": null,
  "approved": false,            // a person other than the assignee approved this round of work
  "checked": false,             // a passing check exists for the current version
  "created_at": "…", "updated_at": "…"
}
```

**Issue (detail)** = summary plus:

```json
{
  "description": "…", "acceptance": "…",
  "comments": [{"id", "kind", "body", "verdict", "created_at",
                "author": {"id","name","is_agent"},
                "files": [{"id","name","mime","size","url"}]}],
  "story_files": [/* files on the story itself */],
  "checks": [{"id","result","commit","command","passed","failed","created_at","checker":{…},"comment_id"}],
  "decisions": [{"id","said","reading","status","note","created_at","author":{…},"decided_by":{…}|null}],
  "events": [{"id","type","detail","created_at","actor":{…}}],   // newest 50, newest first
  "gate": {"in_review": {"ok": false, "missing": ["…"]},
           "done":      {"ok": false, "missing": ["…"]}}
}
```

Comment `kind`: `note` (default), `report` (what was done and the proof),
`plan`, `review`, `check`, `answer`, `system`. `verdict` is set only on
reviews: `approve` or `changes`.

**Sprint** `{id, name, status, started_at, ended_at, created_at, counts: {to_do, in_progress, in_review, blocked, done}}`
with `status` one of `planned | active | closed`. At most one is active.

## Rules the server enforces

1. **Claiming is atomic.** Only `to_do` stories in the active sprint, with no
   assignee and no open refinement, can be claimed.
2. **A held story is its holder's.** While a story has an assignee, another
   agent can't change its status, branch, version or PR. People can.
3. **Asks of a person** (`needs`) must be one line each, `Who: what (kind)`,
   kind one of `payment`, `sign-in`, `legal`, `fact`, `decision`. A decision
   names a default; a payment says why and what the free or cheaper option is.
4. **Agent descriptions read for a non-technical reviewer.** Above
   `## For the developer`: at most 3,000 characters, no file paths, env vars,
   API routes or function calls. A new story opens with
   `## What will look different, and where`. People can pass `as_is: true`.
5. **Agent comments are at most 1,200 characters.**
6. **In review** needs a `report` from the assignee in this round of work, and
   the newest report has a file attached or a line starting `Nothing to see:`.
   A risky story also needs a `plan`.
7. **Done** needs everything in-review needs, plus:
   small: nothing more; normal: a passing check on the current version by
   someone other than the assignee, or a person's approval; risky: a person's
   approval (the Release).
8. **Nobody approves their own work.** Reviews are for people only, never the
   assignee. Checks are never by the assignee.
9. **A check is a test run.** A check carries `results` with the commit it ran
   on (must equal the story's `version`), the command, and pass/fail counts. A
   pass needs `passed > 0` and `failed == 0`.
10. **Tiers go up, not down.** Agents may raise a tier and never lower it.
    Only people set `small`.
11. **Any move back to work drops old approvals.** Approvals count only if
    they were made after the story last moved to `in_progress` or `to_do`.
12. **Story-level files** are for the reporter or a person. Agents attach
    evidence to their own comments.

## Routes

### Accounts

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/signup` | `{email, name, password, invite?}` | `{token, user}`. The first account is the owner. After that an `invite` is required. |
| POST | `/api/login` | `{email, password}` | `{token, user}` (also sets the cookie) |
| POST | `/api/logout` | | `{ok}` |
| GET | `/api/me` | | `user` |
| GET | `/api/users` | | `[user]` |
| POST | `/api/invites` | `{email}` (owner) | `{url, expires_at}`: the signup link, valid 7 days |
| GET | `/api/agents` | (owner) | `[{name, created_at, token_expires_at}]` |
| POST | `/api/agents` | `{name}` (owner) | `{name, token, expires_at}`: creates the agent account if new and revokes its earlier tokens. Tokens last 30 days. |
| GET | `/api/version` | none, no auth | `{version, rules_version}` |
| GET | `/api/agent/rules` | | the skill, `text/markdown` |
| GET | `/api/agent/cli` | | the CLI source, `text/plain` |

Passwords are at least 10 characters.

### Sprints

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/sprints` | | `[sprint]` newest first |
| POST | `/api/sprints` | `{name}` (people) | `sprint` |
| POST | `/api/sprints/:id/start` | (people) | `sprint`. Closes the active one. |
| POST | `/api/sprints/:id/end` | (people) | `sprint` |

### Issues

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/issues` | query: `status`, `sprint` (id or `active`), `backlog=1`, `mine=1`, `q`, `claimable=1`, `repo`, `needs_refinement=1`, `limit` (default 200) | `[issue summary]`, most important first (priority, then oldest) |
| POST | `/api/issues` | `{title, description?, acceptance?, priority?, points?, tier?, sprint_id?, repo?, needs?, as_is?}` | `issue detail` |
| GET | `/api/issues/:id` | | `issue detail` |
| PATCH | `/api/issues/:id` | any of `title, description, acceptance, status, priority, points, tier, sprint_id, repo, branch, pr_url, version, assignee` (a user name, or null), `needs`, `clear_needs: true`, `block: "reason"`, `unblock: true`, `as_is` | `issue detail` |
| DELETE | `/api/issues/:id` | (owner) | `{ok}` |
| POST | `/api/issues/claim` | `{top?: n, id?: n, repo?}` | `{claimed: [issue summary]}`. With `id`, 409 if someone holds it. |
| POST | `/api/issues/:id/release` | `{reason}` | `issue detail`: drops the claim, back to `to_do` |
| POST | `/api/issues/:id/refine` | `{reason, options?: [2–4 strings], recommend?: 1-based}` or `{ready: true, text?}` | `issue detail`. Asking drops the claim and takes it out of the queue. |
| POST | `/api/issues/:id/answer` | `{option?: 1-based, text?}` (people) | `issue detail`: posts an `answer` comment ("Answer to …") and clears the refinement |
| POST | `/api/issues/:id/comments` | `{body, kind?}` | `comment` |
| POST | `/api/issues/:id/comments/:cid/files?name=<file name>` | raw bytes, `Content-Type` = the file's type, ≤ 25 MB | `file`. Only the comment's author. |
| POST | `/api/issues/:id/files?name=<file name>` | raw bytes (reporter or people) | `file` |
| GET | `/api/files/:id` | bearer or cookie | the bytes |
| DELETE | `/api/files/:id` | uploader or owner | `{ok}` |
| POST | `/api/issues/:id/review` | `{verdict: "approve"\|"changes", body}` (people, not the assignee) | `issue detail`. `changes` moves it back to `in_progress`. |
| POST | `/api/issues/:id/check` | `{result: "pass"\|"fail", results: {commit, command, passed, failed}, body}` | `issue detail` |
| POST | `/api/issues/:id/plan` | `{body}` | `issue detail` |
| POST | `/api/issues/:id/reopen` | `{reason}` (assignee or people; story `in_review` or `done`) | `issue detail`, back to `in_progress` |
| POST | `/api/issues/:id/decisions` | `{said, reading}` | `issue detail` |
| POST | `/api/decisions/:id` | `{action: "confirm"\|"decline", note?}` (owner) | `decision` |

### Inbox and events

| Method | Path | Returns |
|---|---|---|
| GET | `/api/needs-you` | `{cards: [...]}` for people (agents get an empty list) |
| GET | `/api/events?after=<id>&for=me&limit=` | `{events: [...], cursor}` |

A Needs you card:

```json
{"type": "question" | "ask" | "decision" | "release" | "review",
 "issue": {issue summary},
 "text": "plain sentence",
 "options": ["…"],          // question only
 "recommend": 1,            // question only, or null
 "decision_id": 7,          // decision only
 "created_at": "…"}
```

- `question`: a story waiting on a refinement answer.
- `ask`: a story whose `needs` names something only a person can do.
- `decision`: an open decision card (owner only).
- `release`: a risky story in review with its report and plan, waiting for a
  person's approval.
- `review`: a normal story in review with no passing check and no approval.

An event: `{id, issue_id, issue_title, issue_repo, type, detail, created_at, actor: {id, name, is_agent}}`.
`type` is one of `created, claimed, released, status, comment, review, check,
refined, answered, ready, reopened, decision, assigned, updated`.
With `for=me`, events are those not made by you, on stories you hold or filed,
plus `ready` and `created` events for stories that can be claimed.
