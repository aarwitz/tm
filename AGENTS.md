# Working on tm

- `worker/index.js` is the whole API; `docs/api.md` is its contract. Change both together.
- Rules live in `worker/story_rules.js` and `worker/gates.js`, pure and unit tested.
  When a rule agents must follow changes, bump `RULES_VERSION` in `worker/version.js`
  and in `cli/tm`, and update `skills/tm/SKILL.md`.
- Schema changes are new idempotent statements appended to `worker/schema.js`.
- `frontend/` is plain HTML and ES modules, no build step. Escape untrusted text
  before it touches the DOM (`frontend/js/ui.js`).
- `cli/tm` stays one stdlib-only Python file.
- Run `npm test` and `npm run e2e` before you push.
