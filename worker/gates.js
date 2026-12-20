// What a story needs before it can go to review or be marked done. Pure, so the
// Worker, the issue page and the tests all agree on one answer.
import { NOTHING_TO_SEE } from './story_rules.js';

/** When the current round of work began: the last move to in_progress or to_do. */
export function roundStart(issue) {
  return issue.work_started_at || issue.created_at;
}

/** A person (not an agent, not the assignee) approved this round of work. */
export function isApproved(issue, comments) {
  const since = roundStart(issue);
  return comments.some((c) => c.kind === 'review' && c.verdict === 'approve' && !c.author_is_agent
    && c.author_id !== issue.assignee_id && c.created_at >= since);
}

export function sameCommit(a, b) {
  const x = String(a || '').trim().toLowerCase();
  const y = String(b || '').trim().toLowerCase();
  if (x.length < 7 || y.length < 7) return false;
  return x.startsWith(y) || y.startsWith(x);
}

/** A passing check on the story's current version, by someone other than the assignee. */
export function isChecked(issue, checks) {
  return Boolean(issue.version) && checks.some((k) => k.result === 'pass'
    && sameCommit(k.commit_sha, issue.version) && k.checker_id !== issue.assignee_id);
}

export function gateFor(issue, comments, checks, filesByComment = {}) {
  const since = roundStart(issue);
  const inReview = [];
  const reports = comments.filter((c) => c.kind === 'report' && c.created_at >= since
    && (!issue.assignee_id || c.author_id === issue.assignee_id));
  if (!reports.length) {
    inReview.push(issue.assignee_id
      ? 'A report from the person or agent holding the story: what was done and the proof.'
      : 'A report: what was done and the proof.');
  } else {
    const latest = reports[reports.length - 1];
    if (!(filesByComment[latest.id] || []).length && !NOTHING_TO_SEE.test(latest.body || '')) {
      inReview.push('The newest report needs a picture or recording attached, or a line starting "Nothing to see:" saying why there is nothing to show.');
    }
  }
  if (issue.tier === 'risky' && !comments.some((c) => c.kind === 'plan')) {
    inReview.push('A plan: this story is risky, so post what you will do and how you will show it works.');
  }

  const done = [...inReview];
  const approved = isApproved(issue, comments);
  if (issue.tier === 'risky' && !approved) {
    done.push("A person's approval (the Release). Risky work reaches people only after someone other than its builder releases it.");
  }
  if (issue.tier === 'normal' && !approved && !isChecked(issue, checks)) {
    done.push(issue.version
      ? 'A passing check on this version by someone other than the builder, or a person\'s approval.'
      : 'A recorded version and a passing check on it by someone other than the builder, or a person\'s approval.');
  }
  return {
    in_review: { ok: inReview.length === 0, missing: inReview },
    done: { ok: done.length === 0, missing: done },
  };
}

export const TIERS = ['small', 'normal', 'risky'];
export const STATUSES = ['to_do', 'in_progress', 'in_review', 'blocked', 'done'];

/** Agents may raise a tier, never lower it, and never set small. */
export function tierRefusal(from, to, isAgent) {
  if (!TIERS.includes(to)) return `Tier must be one of ${TIERS.join(', ')}.`;
  if (!isAgent) return null;
  if (to === 'small') return 'Only a person marks a story small.';
  if (TIERS.indexOf(to) < TIERS.indexOf(from)) return 'Agents can raise a story\'s tier, never lower it. Ask a person.';
  return null;
}

/** A check's results, or the reason they are refused. */
export function checkRefusal(issue, result, results, checkerId) {
  if (!['pass', 'fail'].includes(result)) return 'A check is a pass or a fail.';
  if (checkerId === issue.assignee_id) return "Nobody checks their own work. Someone other than the story's holder runs the check.";
  if (!issue.version) return 'The story has no recorded version to check. The builder records one first.';
  const r = results || {};
  if (!r.commit || !r.command) return 'A check carries a test run: results with the commit it ran on, the command, and the pass and fail counts.';
  if (!sameCommit(r.commit, issue.version)) return `The check ran on ${String(r.commit).slice(0, 12)}, but the story's version is ${String(issue.version).slice(0, 12)}. Check the recorded version.`;
  const passed = Number(r.passed);
  const failed = Number(r.failed);
  if (!Number.isInteger(passed) || !Number.isInteger(failed) || passed < 0 || failed < 0) return 'Results need whole-number passed and failed counts.';
  if (result === 'pass' && (passed === 0 || failed > 0)) return 'A pass needs tests that ran and none that failed. Reading the change is not a check.';
  return null;
}
