// The client protocol's ledger of landed minors (docs/specs/client-protocol/v1.minors.json) only grows: the lines main holds are a prefix of a
// pull request's, unchanged and in the same order, and the frozen part stays as it is. packages/protocol/src/client/minors.test.ts checks the
// ledger against the spec and the code on the merge commit, but the test jobs check out that commit alone, so this half, which needs main's copy,
// runs in the changes job (`test-parts`), which has the merge commit's first parent. A lane that met a conflict there keeps main's lines exactly
// and renumbers only its own: rewriting a landed line (renumbering it, or slipping a lower minor in before it) is what the ledger exists to stop.
// The ledger closed at `CAPS_MINOR`; a change to the wire since takes a name in the registry (packages/protocol/src/client/caps.ts), whose entry lines
// are kept the same way: every one main holds is in the pull request's merge exactly as it was, so a capability never changes meaning, is never renamed
// and never disappears (an old client would be sent the wrong thing).
import type { Git } from "../deploy/changes.ts";

export const LEDGER_PATH = "docs/specs/client-protocol/v1.minors.json";
export const CAPS_PATH = "packages/protocol/src/client/caps.ts";

interface Ledger {
  readonly frozen?: unknown;
  readonly landed?: readonly unknown[];
}

/** What a commit's ledger changed of `base`'s that it may not: empty when `head` only appends to it. */
export function ledgerRewrites(base: string, head: string): readonly string[] {
  const before = JSON.parse(base) as Ledger;
  const after = JSON.parse(head) as Ledger;
  const problems: string[] = [];
  if (JSON.stringify(before.frozen) !== JSON.stringify(after.frozen)) {
    problems.push("its `frozen` part changed; it never does");
  }
  const landed = before.landed ?? [];
  const now = after.landed ?? [];
  landed.forEach((line, index) => {
    if (JSON.stringify(line) !== JSON.stringify(now[index])) {
      problems.push(`landed line ${index + 1} was ${JSON.stringify(line)} on main and is ${JSON.stringify(now[index] ?? null)} here`);
    }
  });
  return problems;
}

// The entry lines of the registry's `CAPS` object, by name: `  name: { ... },`, one to a line (caps.test.ts holds the file to that).
function capsEntries(source: string): ReadonlyMap<string, string> {
  const start = source.indexOf("export const CAPS = {\n");
  const end = source.indexOf("\n} as const;", start);
  const entries = new Map<string, string>();
  if (start < 0 || end < 0) {
    return entries;
  }
  for (const line of source.slice(start, end).split("\n")) {
    if (/^ {2}[a-z][a-z0-9_]*: \{.*\},$/u.test(line)) {
      entries.set(line.slice(2, line.indexOf(":")), line);
    }
  }
  return entries;
}

/** What a commit's registry changed of `base`'s that it may not: empty when `head` keeps every entry line `base` holds exactly and only adds. */
export function capsRewrites(base: string, head: string): readonly string[] {
  const now = capsEntries(head);
  const problems: string[] = [];
  for (const [name, line] of capsEntries(base)) {
    const kept = now.get(name);
    if (kept === undefined) {
      problems.push(`capability \`${name}\` is gone: it was \`${line.trim()}\` on main`);
    } else if (kept !== line) {
      problems.push(`capability \`${name}\` was \`${line.trim()}\` on main and is \`${kept.trim()}\` here`);
    }
  }
  return problems;
}

/**
 * Throws when `after`'s ledger rewrites `before`'s, or its capability registry drops or edits an entry of `before`'s, naming each line and what to do. A
 * `before` without the ledger (from before it existed) holds nothing to keep, nor one without the registry (from before it existed).
 */
export function checkLedger(git: Git, before: string, after: string): string {
  const base = readAt(git, before, LEDGER_PATH);
  if (base === undefined) {
    return `${LEDGER_PATH}: none at ${before.slice(0, 9)}, nothing landed to keep`;
  }
  const head = readAt(git, after, LEDGER_PATH);
  const problems = head === undefined ? ["the ledger is gone"] : ledgerRewrites(base, head);
  if (problems.length > 0) {
    throw new Error(
      `${LEDGER_PATH} rewrites what landed on main:\n- ${problems.join("\n- ")}\nKeep main's lines exactly as they are and append yours after the last one, one minor above it (specs README, Versions).`,
    );
  }
  const kept = checkCaps(git, before, after);
  return `${LEDGER_PATH}: main's ${JSON.parse(base).landed?.length ?? 0} landed lines kept${kept}`;
}

// The registry's half: every entry line of main's `caps.ts` is in the pull request's, unchanged. Empty text when main has no registry yet.
function checkCaps(git: Git, before: string, after: string): string {
  const base = readAt(git, before, CAPS_PATH);
  if (base === undefined) {
    return "";
  }
  const head = readAt(git, after, CAPS_PATH);
  const problems = head === undefined ? ["the registry is gone"] : capsRewrites(base, head);
  if (problems.length > 0) {
    throw new Error(
      `${CAPS_PATH} rewrites what landed on main:\n- ${problems.join("\n- ")}\nKeep main's entries exactly as they are and add yours in their sorted place: a capability never changes meaning, is never renamed and never goes (specs README, Versions).`,
    );
  }
  return `; main's ${capsEntries(base).size} capabilities kept`;
}

// The file at `commit`, or undefined when that commit has none. A commit git doesn't hold throws: a missing base is no pass.
function readAt(git: Git, commit: string, path: string): string | undefined {
  try {
    git(["cat-file", "-e", `${commit}^{commit}`]);
  } catch (error) {
    throw new Error(`${path}: commit ${commit} is not in this checkout, so main's landed lines can't be compared`, { cause: error });
  }
  try {
    return git(["show", `${commit}:${path}`]);
  } catch {
    return undefined;
  }
}
