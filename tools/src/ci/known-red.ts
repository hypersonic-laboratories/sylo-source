import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "../deploy/changes.ts";

/**
 * The known-red baseline: tests that fail on main today and are not yet fixed (docs/ops/ci.md, "Known-red tests").
 *
 * A test part fails when a failing test id is not in the list. The list is read from the base of the change under test (a pull request's first
 * parent), never from its head, so a change can't whitelist its own failure. It grows only through a pull request that touches this file alone, and that
 * pull request is judged by its own head's list (`knownRedFor`), so a removal of an id that still fails is red.
 */
export const KNOWN_RED_PATH = "tools/ci/known-red.json";
/** The id a file that failed to load has: no test of it ran, so no test id names the failure. */
export const LOAD_ERROR = "<load>";

/** A test's id in the list and in the `tests-failed` annotation: its file, then its suite titles and title joined by spaces. */
export const testId = (file: string, suite: readonly string[], test: string): string => `${file}::${[...suite, test].join(" ")}`;
export const loadId = (file: string): string => `${file}::${LOAD_ERROR}`;

/** The ids a list's text holds: `{ "known": ["file::suite title", ...] }`, each id once. Anything else is an error, as a list that can't be read must not pass a run. */
export function parseKnownRed(text: string): Set<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${KNOWN_RED_PATH} is not JSON`, { cause: error });
  }
  const known = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).known : undefined;
  if (!Array.isArray(known) || !known.every((id): id is string => typeof id === "string" && /^[^:\s][^\n]*::\S[^\n]*$/.test(id))) {
    throw new Error(`${KNOWN_RED_PATH} must be { "known": ["<file>::<test name>", ...] }`);
  }
  const ids = new Set(known);
  if (ids.size !== known.length) {
    throw new Error(`${KNOWN_RED_PATH} lists an id twice`);
  }
  return ids;
}

/**
 * The list as `base` holds it (a commit that isn't the change under test), or the checkout's own when there is no base (the nightly and a hand-started
 * run, which no change is judged by). A base without the file has an empty list.
 */
export function readKnownRed(root: string, base: string | undefined, git: (args: string[]) => string = (args) => runGit(["-C", root, ...args])): Set<string> {
  if (base === undefined || base === "") {
    const path = join(root, KNOWN_RED_PATH);
    return existsSync(path) ? parseKnownRed(readFileSync(path, "utf8")) : new Set();
  }
  git(["cat-file", "-e", `${base}^{commit}`]);
  let present = true;
  try {
    git(["cat-file", "-e", `${base}:${KNOWN_RED_PATH}`]);
  } catch {
    present = false;
  }
  return present ? parseKnownRed(git(["show", `${base}:${KNOWN_RED_PATH}`])) : new Set();
}

/** What a run's failing ids come to against the list: the ones it doesn't hold (these fail the run) and the ones it does (a warning). */
export function judge(failing: readonly string[], known: ReadonlySet<string>): { readonly fresh: string[]; readonly known: string[] } {
  const fresh: string[] = [];
  const old: string[] = [];
  for (const id of failing) {
    (known.has(id) ? old : fresh).push(id);
  }
  return { fresh, known: old };
}

/** How a change under test touches the list: not at all, entry lines of it and nothing else in the whole change, or in some other way (or beside other files). */
export type ListChange = "none" | "list-only" | "other";

/** The list's text without its entries: every key but `known`, as JSON. `undefined` when the text isn't an object. */
function listShape(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const { known: _known, ...rest } = parsed as Record<string, unknown>;
    return JSON.stringify(rest);
  } catch {
    return undefined;
  }
}

/**
 * The same rule as the auto-land's `isKnownRedOnly`, read from the two parsed lists rather than their lines (so the first entry of an empty list, which turns
 * `"known": []` into `"known": [`, and the removal of the last one count): the change's only file is the list, and only its `known` entries differ.
 */
export function listChange(root: string, base: string, git: (args: string[]) => string = (args) => runGit(["-C", root, ...args])): ListChange {
  const files = git(["diff", "--name-only", base, "HEAD"])
    .split("\n")
    .filter((name) => name !== "");
  if (!files.includes(KNOWN_RED_PATH)) {
    return "none";
  }
  if (files.length !== 1) {
    return "other";
  }
  const before = listShape(git(["show", `${base}:${KNOWN_RED_PATH}`]));
  const after = listShape(git(["show", `HEAD:${KNOWN_RED_PATH}`]));
  return before !== undefined && before === after ? "list-only" : "other";
}

/**
 * The list a pull request into dev is judged by. The base's, so a change can't excuse its own failure, except for a change that is the list alone: it is
 * judged by its own head's list, so removing an id that still fails fails it. A change to the list beside other files fails here, which keeps the base's
 * list the only list a code change is judged by (and a batch's head list safe to read, as every change to it had a pull request of its own).
 */
export function knownRedFor(root: string, base: string | undefined, git?: (args: string[]) => string): Set<string> {
  if (base === undefined || base === "") {
    return readKnownRed(root, undefined);
  }
  const change = listChange(root, base, git);
  if (change === "other") {
    throw new Error(
      `${KNOWN_RED_PATH} changes only in a pull request of its own, and only its known entries: this one changes it with other files or other keys`,
    );
  }
  return change === "list-only" ? readKnownRed(root, undefined) : readKnownRed(root, base, git);
}
