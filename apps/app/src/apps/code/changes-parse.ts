/**
 * What git printed for the Changes pane (core/desktop/changes.ts reads it on the desktop app), read into files and lines: `status --porcelain=v2 -z`, `diff
 * --numstat -z` and one file's unified diff. As the shell beside a design in the person's other app reads them. Pure, and tested as it is.
 */

export type FileStatus = "added" | "modified" | "deleted" | "renamed" | "conflict";

export interface ChangedFile {
  /** From the repository's root. */
  readonly path: string;
  readonly status: FileStatus;
  /** Not yet known to git: its diff is against nothing. */
  readonly untracked: boolean;
  /** The lines added and removed; null while not known (a new file before its diff is read) or for a binary file. */
  readonly added: number | null;
  readonly removed: number | null;
  readonly binary: boolean;
}

export interface StatusHeader {
  readonly branch: string | null;
  readonly ahead: number;
  readonly behind: number;
}

interface RawChange {
  readonly path: string;
  readonly status: FileStatus;
  readonly untracked: boolean;
}

/** The first `n` space-separated fields and everything after them (a path may itself hold spaces). */
function splitFields(entry: string, n: number): { fields: string[]; rest: string } | null {
  const fields: string[] = [];
  let at = 0;
  for (let k = 0; k < n; k++) {
    const next = entry.indexOf(" ", at);
    if (next < 0) return null;
    fields.push(entry.slice(at, next));
    at = next + 1;
  }
  return { fields, rest: entry.slice(at) };
}

/** `git status --porcelain=v2 -z --branch`: the branch, how far ahead and behind, and each changed path. */
export function parsePorcelainV2(out: string): { header: StatusHeader; changes: RawChange[] } {
  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;
  const changes: RawChange[] = [];
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? "";
    if (!entry) continue;
    if (entry.startsWith("# ")) {
      const [key, ...rest] = entry.slice(2).split(" ");
      const value = rest.join(" ");
      if (key === "branch.head") branch = value === "(detached)" ? null : value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          ahead = Number(m[1]);
          behind = Number(m[2]);
        }
      }
      continue;
    }
    const kind = entry[0];
    if (kind === "?") {
      const path = entry.slice(2);
      if (!path.endsWith("/")) changes.push({ path, status: "added", untracked: true });
      continue;
    }
    if (kind === "1" || kind === "2" || kind === "u") {
      // the fixed fields before the path: 1 has 8, 2 has 9 (its score), u has 10
      const split = splitFields(entry, kind === "1" ? 8 : kind === "2" ? 9 : 10);
      if (!split) continue;
      const xy = split.fields[1] ?? "..";
      if (kind === "u") changes.push({ path: split.rest, status: "conflict", untracked: false });
      else if (kind === "2") {
        i += 1; // the path it came from follows
        changes.push({ path: split.rest, status: "renamed", untracked: false });
      } else changes.push({ path: split.rest, status: xy.includes("D") ? "deleted" : xy.includes("A") ? "added" : "modified", untracked: false });
    }
  }
  return { header: { branch, ahead, behind }, changes };
}

/** `git diff --numstat -z --no-renames`: "added\tremoved\tpath\0" a file, "-\t-" for a binary one. */
export function parseNumstat(out: string): Map<string, { added: number | null; removed: number | null; binary: boolean }> {
  const counts = new Map<string, { added: number | null; removed: number | null; binary: boolean }>();
  for (const entry of out.split("\0")) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(entry);
    if (!m) continue;
    const binary = m[1] === "-" && m[2] === "-";
    counts.set(m[3] ?? "", { added: binary ? null : Number(m[1]), removed: binary ? null : Number(m[2]), binary });
  }
  return counts;
}

/** The changed files, status and counts together, in the repository's order of paths. */
export function changedFiles(status: string, numstat: string): { header: StatusHeader; files: ChangedFile[] } {
  const { header, changes } = parsePorcelainV2(status);
  const counts = parseNumstat(numstat);
  const files = changes
    .map((c) => {
      const n = counts.get(c.path);
      return { ...c, added: n?.added ?? null, removed: n?.removed ?? null, binary: n?.binary ?? false };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { header, files };
}

export interface DiffLine {
  readonly kind: "add" | "del" | "ctx";
  readonly old?: number;
  readonly new?: number;
  readonly text: string;
}

/** The most lines of a diff drawn: a longer one is cut, and says so. */
export const MAX_DIFF_LINES = 4000;

/** A unified diff's lines, with each line's old and new numbers. File headers and "\ No newline" notes are left out. */
export function parseUnifiedDiff(out: string, maxLines = MAX_DIFF_LINES): { lines: DiffLine[]; binary: boolean; truncated: boolean } {
  const lines: DiffLine[] = [];
  let binary = false;
  let inHunk = false;
  let oldNo = 0;
  let newNo = 0;
  for (const line of out.split("\n")) {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (at) {
      inHunk = true;
      oldNo = Number(at[1]);
      newNo = Number(at[2]);
      continue;
    }
    if (!inHunk) {
      if (/^Binary files .* differ$/.test(line) || line.startsWith("GIT binary patch")) binary = true;
      continue;
    }
    const sign = line[0];
    if (sign !== "+" && sign !== "-" && sign !== " ") continue;
    if (lines.length >= maxLines) return { lines, binary, truncated: true };
    const text = line.slice(1);
    if (sign === "+") lines.push({ kind: "add", new: newNo++, text });
    else if (sign === "-") lines.push({ kind: "del", old: oldNo++, text });
    else lines.push({ kind: "ctx", old: oldNo++, new: newNo++, text });
  }
  return { lines, binary, truncated: false };
}
