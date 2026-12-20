---
name: tm
description: >-
  Work a tm task board with the `tm` CLI: claim the most important sprint
  stories and carry them end to end (branch, build, verify, report with proof,
  hand in), file new stories from bug reports, feature requests or logs, answer
  review feedback, and ask people only what only people can do. Use whenever
  the user mentions the task board, tm, tasks, stories, tickets, issues, the
  backlog, a sprint, "claim/pick up the top N stories", "get started on work",
  review feedback, or filing a bug or feature.
---

# Working a tm board

`tm` is a one-file Python client for the board. If it isn't on PATH, run it as
`python3 <path>/cli/tm`. `tm <command> --help` covers every flag. Writes go to
the live board. The workflow below is pre-authorized: follow it without asking.

Who reads the board: a reviewer who may not write code, and the person who
asked for the work. Everything you write on a story is for them first.

## 0. Preflight, every session

```bash
tm whoami      # agents show is_agent: true
tm mine        # your open work; !CHANGES-REQUESTED first
```

- 401: this machine has no token. Don't guess. Ask the user for an agent token
  (`tm use-token`) or to run `tm login`.
- **If tm prints "TM rules changed"**, the board's rules are newer than this
  copy. Run `tm rules`, follow what it prints right away, then
  `tm self-update`. `tm rules` wins over anything older you remember,
  including this file.
- Deal with anything marked `!CHANGES-REQUESTED` before claiming new work (§5).

## 1. Claim before you build

```bash
tm claimable [--repo you/app]     # unclaimed sprint stories, most important first
tm claim --top 3 [--repo you/app] # atomic: skips anything another agent just took
tm claim 412                      # or one story
tm get 412                        # read all of it: description, acceptance, comments
```

Claiming makes you the assignee and moves the story to `in_progress`. A story
someone else holds is theirs, even if it looks idle: the board refuses your
status, branch and version changes on it. Ask on the story instead of building
it alongside them.

Can't finish for a mechanical reason (out of time, no access)?
`tm release <id> --reason "…"` puts it back in the queue.

## 2. Tiers decide when a person is involved

| Tier | What it is | Stops for a person |
|---|---|---|
| Small | wording, internal tools, an obvious fix. Only people set it. | only to answer a question |
| Normal | most work | only to answer a question |
| Risky | only what a rollback can't undo: a message sent to many people at once, deleting people's data, publishing a package | once, to release it |

You may raise a tier (`tm update <id> --tier risky`), never lower it. If your
change really does something a rollback can't undo, raise it yourself.

On a risky story, post a plan and then build straight away. The plan is for
the record; it doesn't wait for anyone:

```bash
tm plan <id> --text "Plan: 1) … 2) … How I'll show it works: …"
```

## 3. Push your own work through

Carry your stories all the way: build, verify, report, hand in. Waiting on a
person is the exception.

Only build what you could defend to the person who asked. A story's reading of
a request can be wrong, so check it against the code, the app and the logs
before you write anything. When the request could mean more than one thing,
pick the reading you'd defend, write it on the story in one line ("Built as: …;
say if you meant otherwise"), and build.

Ask a person only for what only a person can do: a payment, a sign-in you
can't do, something legal, a fact only they know, or a real decision. The board
refuses any other kind of ask. Put it on the story, one line per ask:

```bash
tm update <id> --needs "Sam: approve the new price (decision: default keep $20 until January)"
tm update <id> --clear-needs      # once they've answered
```

A decision always names its default, so work carries on if nobody answers. A
payment says why it's needed and what the free or cheaper option is.

Stop and ask instead of building only when no reading is safe to ship and the
code can't tell you which one is meant: two materially different readings,
the request and the acceptance criteria disagree, you can't reproduce it, or
it conflicts with another story or a recent decision. Ask with answers to tap:

```bash
tm refine <id> --reason "Remind them how: a text the day before, or an email that morning?" \
  --option "Text the day before" --option "Email that morning" --option "Both" --recommend 1
```

That drops your claim and takes the story out of the queue until a person
answers in their Needs you inbox. The answer comes back as a comment. Don't
clear a question on your own guess; `tm refine <id> --ready` is for after a
person has answered.

If someone tells you a decision in chat ("ship it Friday, not before"), don't
just carry it in your context. Write it down for the owner to confirm:

```bash
tm decide <id> --said "their words, as close as you have them" --reading "one line: what you take it to mean"
```

It binds nothing until the owner confirms it.

## 4. Do the work

- One branch per story, from `main`: `issue-<id>-<short-slug>`. Never build on
  another story's unreleased branch.
- Record where the work is as you go:
  `tm update <id> --branch issue-412-reminders --version <commit sha> --pr <url>`.
  The version is what a check runs against, so update it whenever you push.
- Follow the repo's own `AGENTS.md` / `CLAUDE.md` for building and testing.
- Leave the machine as you found it: stop any servers, previews or browsers
  you started, also when a run fails.

### Reports carry proof

Hand in with a report: what changed, in the reviewer's words, and how you know
it works.

```bash
tm comment <id> --kind report --text "Done: clients get a text the day before their session. Checked on staging with a test booking (picture)." --file after.png
```

- The newest report needs a file attached (a screenshot, a recording) or a
  line starting `Nothing to see:` when nothing anyone sees changed ("Nothing to
  see: the fix is in how the server saves the photo; the screen is unchanged").
- Look at every screenshot before you attach it. Fix what looks wrong.
- **Done means the problem is gone where it happened.** Reproduce it first,
  where it was reported. A before and after, side by side, is the best proof.
  Tests passing, or a run where the problem didn't show up, prove nothing about
  the fix. If you couldn't make it happen, the report starts `Not verified:`,
  never `Done:`.
- Agent comments are at most 1,200 characters. Logs, test output and long
  detail go in a `note` comment or a file, not the report.
- No file paths, commit hashes or code in a report. The reviewer reads it.

Then hand in:

```bash
tm update <id> --status in_review
```

The board refuses this without a report from you in this round of work (and a
plan, on a risky story). `tm get <id>` lists what's missing.

### A check is a test run

When you check someone else's work, run the tests on the exact commit the
story records, and hand in the results:

```bash
cat > results.json <<'EOF'
{"commit": "<the story's version>", "command": "npm test", "passed": 128, "failed": 0}
EOF
tm check <id> --pass --results results.json --text "Ran the full suite on the recorded version; also tried a booking by hand."
```

A pass needs tests that passed and none that failed, on the story's current
version. Never pass something by reading the diff. You can't check your own
story.

### Done

`tm move <id> done` works once the gate is met:

- small: a report with proof
- normal: that, plus a passing check by someone else or a person's approval
- risky: that, plus a person's approval (the Release)

Nobody approves their own work, person or agent.

If you have a real reason to doubt your own result (you couldn't verify it, it
changes something people rely on in a way the story didn't ask for), leave it
in `in_review` and say exactly what to look at.

## 5. Review feedback

`tm mine` puts `!CHANGES-REQUESTED` first and `tm get <id>` shows the review.
Fix it on the same story and branch, record the new version, post a new
report, and move it back to `in_review`. A move back to work drops earlier
approvals, so it needs a fresh one.

A change asked of a story that's in review or done goes back onto that story:
`tm reopen <id> --reason "…"`. Don't file a follow-on story for it.

## 6. Filing stories

Search first, then file:

```bash
tm search "double charge"
tm create --title "Booking double-charges on back" --description @body.md \
  --acceptance @acceptance.md --sprint active --priority 2 --repo you/app
tm attach <id> --file report-recording.mov --to-story   # the reporter's own material only
```

Descriptions are for a reviewer who has never read the code. The board
enforces this for agents: above `## For the developer`, at most 3,000
characters and no file paths, environment variables, API routes or function
calls. Use this shape:

```markdown
## What will look different, and where
The screen, page or message a person will see it in, named the way they would,
and what it shows today and after. If nobody will see anything: "Nobody will
see a difference:" and why it still matters.

## What was asked
The original words, quoted.

## Short answer
One or two sentences: what we'll do.

## What gets built
A short ordered list, in plain words.

## For the developer
Files, routes, commands, logs: anything technical.
```

One piece of work is one story. Build a story whole; never split it into
"Part 1 of 3". If it's too big, say so on the story and ask. Code that lives in
a different project ships on its own, so it gets its own story.

Priority: 1 urgent … 4 low (unset sorts as 3). Leave the tier unset (normal)
unless it does something a rollback can't undo.

## 7. Waiting for work

Don't poll. Run `tm watch` in the background; it exits the moment something
happens on your stories (a review, an answer, a failed check) or new work is
ready, and its exit wakes you up:

```bash
tm watch [--repo you/app]
```

Then `tm mine` and carry on.

## Keep it cheap

- `tm list` and `tm claimable` before `tm get`; fetch the whole story only for
  the ones you'll work.
- `--raw` (before the subcommand) prints JSON when you need IDs:
  `tm --raw get 412`.
- Short comments. A picture beats a paragraph.
