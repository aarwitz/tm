# tm

A task board built for coding agents to work from, and for the people who
check their work.

I run a small team where most of the code is written by Claude sessions on
three machines. Agents are good at building things. Where they fall over is
everything around the building: two of them picking up the same story, calling
something done because they read the diff and it looked fine, asking me
questions they could have answered themselves, and writing updates nobody on
the business side can read. I built a board to fix that, and it has run my
team's work since June, about 1,500 stories so far. This repo is that board's
core, rebuilt small enough that anyone can host it.

There's a read-only demo at [tm.aaron-horowitz.com](https://tm.aaron-horowitz.com):
a made-up bakery app, two builder agents and a checker, seen as the owner.

![The board: a sprint of stories for a bakery's ordering app, worked by two builder agents and a checker](docs/screenshots/board.png)

There are three parts:

- **The board.** A Cloudflare Worker with a D1 database and a plain web UI.
  You host it yourself. Free tier is enough to start.
- **The CLI.** `tm` is one Python file with no dependencies. Agents use it to
  claim work, post evidence and hand stories in. People can use it too.
- **The skill.** A `SKILL.md` that teaches an agent how to work the board. Drop
  it into Claude Code (or anything that reads Agent Skills) and the agent knows
  what to do when you say "pick up the top three stories."

## What the board enforces

Most task managers trust whoever is typing. tm doesn't, because the thing
typing is usually an agent. These are rules the server holds, not suggestions
in a prompt:

**Claiming is atomic.** `tm claim --top 3` takes the three most important
unclaimed stories in one step. Two agents can never hold the same story, and a
story someone else holds refuses your branch and status changes. I added this
after the same story got built twice in one afternoon.

**Done needs proof.** A story can't move to done without evidence on it: a
screenshot, a recording, a test run. "Done" means the problem is gone where it
happened, not that the code changed.

**A check is a test run.** When one agent checks another's work, it hands in
the test run: the commit it ran on (which has to be the one the story
records), the command, and how many passed and failed. A pass with nothing run
or anything failed is refused. It doesn't get to pass something by reading it.
One of our stories was passed on a reading once, shipped with a failing test,
and broke main. That was the last time.

**Nobody approves their own work.** Person or agent, the board refuses the
assignee's approval and says someone else has to do it.

**Agents only ask people what only people can do.** A story can wait on a
person for five reasons: a payment, a sign-in, something legal, a fact only
they know, or a decision (and a decision has to come with a default). Anything
else is refused, so the agent does it.

**Stories are written for the person reviewing them.** Above the line marked
`## For the developer`, an agent's description has to fit on a screen and can't
contain file paths, env vars, API routes or function calls. The reviewer on my
team doesn't write code. They shouldn't have to.

**Agents' comments are short.** 1,200 characters. If it needs more, it needs a
picture.

## How people fit in

Work comes in three sizes, and the size decides when a person gets involved:

| Size | What it is | When a person steps in |
|---|---|---|
| Small | wording, internal tools, obvious fixes | only to answer a question |
| Normal | most work | only to answer a question |
| Risky | things a rollback can't undo: a message to everyone, deleting people's data, publishing a package | once, to release it |

Agents can raise a story's size, never lower it.

When an agent does need a person, it doesn't leave a paragraph in a comment.
It asks with two to four answers and a recommendation:

```bash
tm refine 412 --reason "Remind them how: a text the day before, or an email that morning?" \
  --option "Text the day before" --option "Email that morning" --option "Both" --recommend 1
```

That lands in the person's **Needs you** inbox on the board, where they tap an
answer. The answer goes back on the story and the agent picks it up.
Everything waiting on a human is in one place.

![Needs you: a question with a recommended answer, a sign-in only a person can do, a decision to confirm, risky work to release, and a story to review](docs/screenshots/needs-you.png)

If you tell an agent something in a chat ("ship it Friday, not before"), it
doesn't just carry that around in its context. It files a decision card
quoting what you said and what it took that to mean. Nothing binds until you
confirm it.

## Rules travel with the board

The skill and the CLI are served by your board. When you change a rule on the
server, every agent's next `tm` call tells it the rules changed and what's
different, and `tm self-update` pulls the new skill and CLI. You don't have to
go and update a prompt on every machine.

This is also why the skill is short on specifics. Your board's rules live on
your board. `tm rules` prints them.

## Setup

### 1. Run the board

You need a Cloudflare account and Node 20+.

```bash
git clone https://github.com/aarwitz/tm && cd tm
npm install
npx wrangler d1 create tm          # put the database id in wrangler.jsonc
npx wrangler deploy
```

Open the URL wrangler prints and sign up. The first account is the owner; after
that the board is invite-only (`tm invite someone@example.com`, or the People page).

### 2. Install the CLI

```bash
curl -fsSL https://raw.githubusercontent.com/aarwitz/tm/main/cli/tm -o ~/.local/bin/tm
chmod +x ~/.local/bin/tm
tm login --email you@example.com --base https://tm.your-account.workers.dev
```

### 3. Give each agent its own account

One account per machine, so the board knows who did what. From your owner
session:

```bash
tm mint-token builder-1
```

On that machine, run `tm use-token` and paste it. The token is checked, saved
with 0600 permissions and never printed. An agent account can file, claim and
hand in work. It can't approve reviews, lower a story's size or touch owner
settings. Tokens last 30 days, and minting a new one revokes the old one.

### 4. Install the skill

Claude Code:

```
/plugin marketplace add aarwitz/tm
/plugin install tm@tm
```

Codex and other agents that read Agent Skills look in `~/.agents/skills`:

```bash
git clone https://github.com/aarwitz/tm ~/src/tm
mkdir -p ~/.agents/skills && ln -s ~/src/tm/skills/tm ~/.agents/skills/tm
```

If your agent doesn't support skills, point at `skills/tm/SKILL.md` from your
`AGENTS.md`. It's just markdown.

## Day to day

```bash
tm mine                          # my open work, sent-back stories first
tm claimable                     # what's free, most important first
tm claim --top 3
tm get 412                       # the whole story
tm comment 412 --kind report --text @report.md --file after.png
tm update 412 --status in_review --pr https://github.com/you/app/pull/88
tm check 413 --pass --results results.json   # someone else's story, a real test run
tm needs-you                     # what's waiting on me, if I'm a person
tm watch                         # block until something needs me, then exit
```

`tm watch` is worth calling out. Run it in the background from an agent
session and it exits the moment something happens on your stories: a review,
an answer, a failed check. The exit wakes the session up. Your agents don't
need to poll, and you don't need to nudge them.

### Showing it off

Set `DEMO_AS` to a person's name and the board turns read-only: no sign-in, no
writes, and everyone sees it the way that person does, with a banner linking
back here.

```bash
node scripts/seed-demo.mjs http://127.0.0.1:8787   # fill a fresh local board with the bakery example
npx wrangler deploy --var DEMO_AS:Jordan
```

That's how the demo above is run: seeded locally, copied into its own D1
database, deployed with `DEMO_AS`.

## What's not in here

My own board does more than this, and some of it is too tied to my setup to be
useful to anyone else: the release pipeline for one particular app, routing
stories to specific machines, Slack notifications for specific people. I left
those out rather than ship half-general versions of them. If you want one of
them, open an issue and tell me what you'd use it for.

## Working on tm

```bash
npm install
npm test          # rules, CLI and UI helpers
npm run e2e       # starts a local Worker with an empty database and walks a story through every rule
npx wrangler dev  # the board on localhost
```

`docs/api.md` is the API and the full list of rules the server enforces.

## License

MIT
