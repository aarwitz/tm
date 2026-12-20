// Story rules: what a story may ask of a person, and how an agent-written
// description must read. Pure functions, no I/O, shared by the Worker (which
// enforces them) and the tests.
//
// The reviewer of a board like this is often not technical. A story has to let
// them decide in one screen, and anything handed to a person has to be
// something an agent genuinely isn't allowed or able to do.

// The only reasons a story may hand work to a person. Anything else an agent
// does itself with the access it has, or asks for the access.
export const HUMAN_ASK_KINDS = Object.freeze({
  payment: 'entering a card, bank or billing details, or spending money',
  'sign-in': 'a password, 2FA code or account the agent cannot sign into',
  legal: "signing, accepting terms, or consenting on the business's behalf",
  fact: 'a fact only that person knows (legal name, tax id, a preference)',
  decision: 'a real choice between options; must name the default',
});

const ASK_LINE = /^\s*(?:[-*]\s*)?([^:\n]{1,60}):\s*(.+?)\s*\(\s*(payment|sign-in|signin|legal|fact|decision)\b([^)]*)\)\s*$/i;

/**
 * Parse the asks of a person: one per line, shaped
 *   Who: what they have to do (kind)            kind ∈ HUMAN_ASK_KINDS
 *   Who: the question (decision: default …)     a decision names its default
 * Returns the normalized text and the parsed asks, or throws an Error whose
 * message says which line is wrong and what the allowed kinds are.
 */
export function parseHumanAsks(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const asks = [];
  for (const line of lines) {
    const m = ASK_LINE.exec(line);
    if (!m) {
      throw new Error(
        `Ask not understood: "${line}". Write one ask per line as ` +
        `"Who: what they must do (kind)" where kind is one of ${Object.keys(HUMAN_ASK_KINDS).join(', ')}. ` +
        'If an agent could do it with the tools it has (browser, ssh, CLI, API), do it instead of asking.'
      );
    }
    const who = m[1].trim();
    const what = m[2].trim().replace(/[.\s]+$/, '');
    const kind = m[3].toLowerCase() === 'signin' ? 'sign-in' : m[3].toLowerCase();
    const tail = (m[4] || '').trim().replace(/^[:,\s]+/, '');
    if (kind === 'decision' && !/default/i.test(tail)) {
      throw new Error(
        `Decision for ${who} needs a default so work continues if nobody answers: ` +
        `"${who}: ${what} (decision: default …)"`
      );
    }
    if (kind === 'payment' && !(/\bwhy\b/i.test(tail) && /\b(?:free|cheaper|cheapest|lowest)\b/i.test(tail))) {
      throw new Error(
        `Payment for ${who} must say why it is needed and what the free or cheaper option is: ` +
        `"${who}: what they pay, amount (payment: why we need it; free option: none because … / cheaper option: …)".`
      );
    }
    asks.push({ who, what, kind, detail: tail, line: `${who}: ${what} (${kind}${tail ? `: ${tail}` : ''})` });
  }
  return { text: asks.map((a) => a.line).join('\n') || null, asks };
}

/** Distinct people a story is waiting on, in order of first mention. */
export function humanAskNames(text) {
  try {
    return [...new Set(parseHumanAsks(text).asks.map((a) => a.who))];
  } catch {
    return [];
  }
}

// ---- description shape -----------------------------------------------------

export const PLAIN_PART_MAX_CHARS = 3000;
export const DEVELOPER_HEADING = /^#{2,3}\s*for the developer\b.*$/im;

// Things that read as code to a non-technical reviewer. They belong under
// "## For the developer", never above it.
const DEV_TOKEN_PATTERNS = [
  { label: 'file path', re: /\b[\w.-]+\/[\w./-]+\.(?:js|mjs|ts|tsx|jsx|swift|kt|py|rb|go|rs|json|ya?ml|html|css|sh|md)\b/g },
  { label: 'environment variable', re: /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,}\b/g },
  { label: 'API route', re: /(?:^|[\s(`'"])(\/api\/[\w/:{}.-]+)/g },
  { label: 'function call', re: /\b[a-z][A-Za-z0-9]+\(\)/g },
];

/** Code-like tokens in text a person reads, as "token (label)", at most `max`. */
export function devTokens(text, max = 6) {
  const found = [];
  for (const { label, re } of DEV_TOKEN_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) && found.length < max) {
      found.push(`${(m[1] || m[0]).trim().replace(/[.,;:]+$/, '')} (${label})`);
    }
  }
  return found;
}

/** The part of a description a non-technical reviewer reads. */
export function plainPart(description) {
  const text = String(description || '');
  const m = DEVELOPER_HEADING.exec(text);
  return m ? text.slice(0, m.index) : text;
}

/** Problems with an agent-written description, as reviewer-facing sentences. */
export function lintDescription(description) {
  const plain = plainPart(description);
  const problems = [];
  if (plain.length > PLAIN_PART_MAX_CHARS) {
    problems.push(
      `The part before "## For the developer" is ${plain.length} characters; keep it under ${PLAIN_PART_MAX_CHARS} ` +
      '(one screen: what was asked, the short answer, what gets built).'
    );
  }
  const found = devTokens(plain);
  if (found.length) {
    problems.push(`Code-like text above "## For the developer": ${found.join(', ')}. Move it there or say it in words.`);
  }
  return problems;
}

// A story opens with where a person will see the change and what will look
// different, named the way they would name it.
export const LOOKS_DIFFERENT_HEADING = /^##\s*what will look different\b/im;

export function lintNewDescription(description) {
  if (LOOKS_DIFFERENT_HEADING.test(String(description || ''))) return [];
  return [
    'Open with "## What will look different, and where": the screen, page, message or report a person will see it in, ' +
    'named the way they would, who sees it, and what it shows today and after. When nobody will see anything, write ' +
    '"Nobody will see a difference:" and why it still matters.',
  ];
}

/** One message for a 400, or null when the description passes. `isNew`: a story being filed. */
export function describeLintFailure(description, { isNew = false } = {}) {
  const problems = [...(isNew ? lintNewDescription(description) : []), ...lintDescription(description)];
  if (!problems.length) return null;
  return `Story descriptions are read by a non-technical reviewer. ${problems.join(' ')}`;
}

// ---- comments --------------------------------------------------------------

export const AGENT_COMMENT_MAX_CHARS = 1200;
export const NOTHING_TO_SEE = /^\s*nothing to see:/im;
