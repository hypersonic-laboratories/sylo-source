import { MARKDOWN, markdownLinks } from "./dangling.ts";
import { MACHINES_FILE, NAMES_FILE } from "./internal.ts";
import { classifyPath } from "./paths.ts";
import { formatFinding, isBinary, type Machine, type OtherProduct, type Person, SCRUB_RULES, type ScrubFinding, type ScrubRule, scrubFile } from "./scrub.ts";

// A change may not add to what the scrubber finds. It is judged against the commit it merges onto, never a recorded list: about a hundred pull
// requests merge a day and a green one isn't re-run when its base moves, so a list would be left behind by any of them and fail everyone after.

export type ChangeEnv = Readonly<Record<string, string | undefined>>;

export interface GitAnswers {
  readonly head: string;
  // `git merge-base HEAD origin/dev`, `HEAD^1`, and whether `HEAD^2` exists; undefined where git can't resolve it.
  readonly mergeBase: string | undefined;
  readonly firstParent: string | undefined;
  readonly secondParent: boolean;
}

// A base of undefined: there is no commit to judge against, so every file is judged against nothing.
export type Judged = { readonly judge: true; readonly base: string | undefined; readonly why: string };
export type Skipped = { readonly judge: false; readonly why: string };
export type ChangeContext = Judged | Skipped;

// The pipeline's own branches: a batch into main, the merge of main back into dev, an automatic revert, and the revert GitHub's own button
// makes. Each carries changes judged when they merged, and a revert must never be held up.
export const PIPELINE_BRANCHES: readonly string[] = ["batch/", "sync/", "revert/", "revert-"];

export function changeContext(env: ChangeEnv, git: GitAnswers): ChangeContext {
  if (env.GITHUB_ACTIONS === "true") {
    if (env.GITHUB_EVENT_NAME !== "pull_request") {
      return { judge: false, why: `a ${env.GITHUB_EVENT_NAME ?? "nameless"} run carries changes that were judged as pull requests` };
    }
    const branch = env.GITHUB_HEAD_REF ?? "";
    if (PIPELINE_BRANCHES.some((prefix) => branch.startsWith(prefix))) {
      return { judge: false, why: `${branch} is one of the pipeline's own branches, whose changes were judged when they merged` };
    }
    // The gate checks out the pull request's merge commit with its two parents; the first is the commit it merges onto.
    if (!git.secondParent || git.firstParent === undefined) {
      return { judge: false, why: "HEAD isn't a merge commit with two parents here, so there is no commit to judge the pull request against" };
    }
    return { judge: true, base: git.firstParent, why: `the pull request from ${branch}, against the commit it merges onto (HEAD^1)` };
  }
  // A checkout with no commit of its own has its merge base at HEAD: only its edits are judged, never the merged commit it sits on.
  if (git.mergeBase !== undefined) {
    return { judge: true, base: git.mergeBase, why: "this branch's commits and edits, against where it leaves origin/dev" };
  }
  if (git.firstParent !== undefined) {
    return { judge: true, base: git.firstParent, why: "the last commit and the edits on top of it, against HEAD^1" };
  }
  return { judge: true, base: undefined, why: "HEAD has no parent, so every file is judged against nothing" };
}

export interface ChangedFile {
  readonly path: string;
  // The file at the base and now; undefined where it doesn't exist on that side.
  readonly base: Uint8Array | undefined;
  readonly head: Uint8Array | undefined;
}

// The scrubber's rules, and one the copy's tree decides: a relative link in a Markdown file to a path the copy leaves out (dangling.ts).
export type ChangeRule = ScrubRule | "dangling-link";
export const CHANGE_RULES: readonly ChangeRule[] = [...SCRUB_RULES, "dangling-link"];

export interface ChangeFinding extends Omit<ScrubFinding, "rule"> {
  readonly rule: ChangeRule;
}

export interface RuleCount {
  readonly rule: ChangeRule;
  readonly before: number;
  readonly after: number;
}

export interface ChangeVerdict {
  readonly paths: number;
  readonly rules: readonly RuleCount[];
  // The findings of a rule that grew whose matched text a file holds more often than at the base, less what left another file.
  readonly added: readonly ChangeFinding[];
}

// A Markdown file's links to what the copy leaves out, as findings whose matched text is the path linked.
function linkFindings(path: string, bytes: Uint8Array, leavesOut: (path: string) => boolean): ChangeFinding[] {
  if (!MARKDOWN.test(path) || isBinary(bytes)) {
    return [];
  }
  return markdownLinks(path, new TextDecoder().decode(bytes))
    .filter((link) => leavesOut(link.target))
    .map((link) => ({ path, line: link.line, rule: "dangling-link", match: link.target }));
}

// The findings of `these` whose rule and matched text `those` hold less often.
function beyond(these: readonly ChangeFinding[], those: readonly ChangeFinding[]): ChangeFinding[] {
  const seen = new Map<string, number>();
  for (const finding of those) {
    const key = `${finding.rule}\0${finding.match}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return these.filter((finding) => {
    const key = `${finding.rule}\0${finding.match}`;
    const left = seen.get(key) ?? 0;
    seen.set(key, left - 1);
    return left <= 0;
  });
}

// Netted per rule over the whole change, not per file, so a rename or a block moved between files comes to nothing. Both sides are read with
// today's path lists, names and own hosts, so a change to the lists, the tables or a rule makes no difference by itself. A host added to a
// table is safe to take so: tools/src/deployments.test.ts holds each table to literal constants whose values are a fixed list of our services'
// names under our zones, so a new name widens that list in the same change, where the code owner is asked to review it. Links are judged by
// today's tree as well (`leavesOut`, copy-out.ts `leftOutByCopy`); with none given, no link dangles.
export function judgeChange(
  files: readonly ChangedFile[],
  products: readonly OtherProduct[],
  people: readonly Person[],
  ownHosts: ReadonlySet<string>,
  leavesOut: (path: string) => boolean = () => false,
  machines: readonly Machine[] = [],
): ChangeVerdict {
  const before = new Map<ChangeRule, number>();
  const after = new Map<ChangeRule, number>();
  const arrived: ChangeFinding[] = [];
  const left: ChangeFinding[] = [];
  const found = (path: string, bytes: Uint8Array): ChangeFinding[] => [
    ...scrubFile(path, bytes, products, people, ownHosts, machines),
    ...linkFindings(path, bytes, leavesOut),
  ];
  let paths = 0;
  for (const file of files) {
    if (!classifyPath(file.path).included) {
      continue;
    }
    paths += 1;
    const was = file.base === undefined ? [] : found(file.path, file.base);
    const is = file.head === undefined ? [] : found(file.path, file.head);
    for (const finding of was) {
      before.set(finding.rule, (before.get(finding.rule) ?? 0) + 1);
    }
    for (const finding of is) {
      after.set(finding.rule, (after.get(finding.rule) ?? 0) + 1);
    }
    arrived.push(...beyond(is, was));
    left.push(...beyond(was, is));
  }
  const rules = CHANGE_RULES.map((rule) => ({ rule, before: before.get(rule) ?? 0, after: after.get(rule) ?? 0 }));
  const grew = new Set(rules.filter((count) => count.after > count.before).map((count) => count.rule));
  // What left one file answers for the same text arriving in another, so a renamed file's findings aren't listed as new.
  return { paths, rules, added: beyond(arrived, left).filter((finding) => grew.has(finding.rule)) };
}

export function changeMessage(verdict: ChangeVerdict): string[] {
  const grew = verdict.rules.filter((count) => count.after > count.before);
  if (grew.length === 0) {
    return [];
  }
  return [
    `This change adds to what the copy-out's scrubber finds, in the ${verdict.paths} files it touches that go into the public copy:`,
    ...grew.map((count) => `  ${count.rule}: ${count.after - count.before} more than before (${count.after}, was ${count.before})`),
    "New:",
    ...verdict.added.map((finding) => `  ${formatFinding(finding)}`),
    "In fixtures and examples use example.com, example.invalid or 192.0.2.0/24. For another product's name, say what ours does and leave the name out.",
    "For a team member's name, say what the work does or why, not who asked for it or decided it; in a fixture, use an invented person.",
    "For the name of one of our own machines or buckets, say what the step needs (a worker with Chrome, the build store), not which one runs it.",
    "For a link to a path the copy leaves out (tools/src/oss/paths.ts), link what the copy holds or say it in words.",
    `A file moved out of a path where a name is allowed needs its entry moved in ${NAMES_FILE} or ${MACHINES_FILE}.`,
    "`pnpm oss --dry-run` lists every finding.",
  ];
}
