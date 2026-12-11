/**
 * What changed between two versions of a Hub tool app, worked out on the device from the two versions' files (the hub spec, rule 27): the lines of the code
 * that were added and removed, as the hunks the chat's diff card draws, and the changes to the manifest in plain words. Pure, so each is tested as it is.
 */
import { t } from "@lingui/core/macro";
import { type AppManifest, reachesOfManifest } from "@sylo/protocol/client/hub-app";

import type { DiffFile, DiffHunk, DiffLine } from "@/mock/cards/types";
import type { IsolateParts } from "./catalogue";

/** Lines of context around a change, as `git diff` shows. */
const CONTEXT = 3;
/** The most added and removed lines the search for the shortest change looks for; a rewrite past it is shown as lines removed, then lines added. */
const MAX_CHANGES = 1500;

/** A text as lines: line breaks of any kind are one, and the one a file ends with is no line. */
export function linesOf(text: string): string[] {
  const body = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return body === "" ? [] : body.split("\n");
}

/** The shortest script of removed and added lines from `a` to `b` (Myers), or undefined when they differ by more than `MAX_CHANGES` lines. */
function shortest(a: readonly string[], b: readonly string[]): DiffLine[] | undefined {
  const n = a.length;
  const m = b.length;
  const cap = Math.min(n + m, MAX_CHANGES);
  const off = cap + 1;
  const v = new Int32Array(2 * cap + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= cap; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v[k - 1 + off] ?? 0) < (v[k + 1 + off] ?? 0)) ? (v[k + 1 + off] ?? 0) : (v[k - 1 + off] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[k + off] = x;
      if (x >= n && y >= m) return script(a, b, trace, d, off);
    }
  }
  return undefined;
}

/** The lines the search walked, read backwards from the end of both texts. */
function script(a: readonly string[], b: readonly string[], trace: readonly Int32Array[], last: number, off: number): DiffLine[] {
  const out: DiffLine[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = last; d > 0; d--) {
    const v = trace[d] as Int32Array;
    const k = x - y;
    const down = k === -d || (k !== d && (v[k - 1 + off] ?? 0) < (v[k + 1 + off] ?? 0));
    const prevK = down ? k + 1 : k - 1;
    const prevX = v[prevK + off] ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      out.push({ kind: "ctx", text: a[x] as string });
    }
    if (down) {
      y--;
      out.push({ kind: "add", text: b[y] as string });
    } else {
      x--;
      out.push({ kind: "del", text: a[x] as string });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    out.push({ kind: "ctx", text: a[x] as string });
  }
  return out.reverse();
}

/** Every line of both texts, each as kept, removed or added. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const from = a.slice(head, a.length - tail);
  const to = b.slice(head, b.length - tail);
  const middle = shortest(from, to) ?? [...from.map((text): DiffLine => ({ kind: "del", text })), ...to.map((text): DiffLine => ({ kind: "add", text }))];
  const keep = (text: string): DiffLine => ({ kind: "ctx", text });
  return [...a.slice(0, head).map(keep), ...middle, ...a.slice(a.length - tail).map(keep)];
}

/** How many lines were added and removed. */
export function countsOf(lines: readonly DiffLine[]): { added: number; removed: number } {
  return { added: lines.filter((line) => line.kind === "add").length, removed: lines.filter((line) => line.kind === "del").length };
}

/** The changed lines with `CONTEXT` lines around each, joined where their context meets, each with the `@@ -from,count +from,count @@` line that opens it. */
export function hunksOf(lines: readonly DiffLine[]): DiffHunk[] {
  const near = new Set<number>();
  lines.forEach((line, at) => {
    if (line.kind === "ctx") return;
    for (let i = Math.max(0, at - CONTEXT); i <= Math.min(lines.length - 1, at + CONTEXT); i++) near.add(i);
  });
  const hunks: DiffHunk[] = [];
  let oldAt = 1;
  let newAt = 1;
  let open: { start: number; oldStart: number; newStart: number; lines: DiffLine[] } | undefined;
  const close = () => {
    if (open === undefined) return;
    const oldCount = open.lines.filter((line) => line.kind !== "add").length;
    const newCount = open.lines.filter((line) => line.kind !== "del").length;
    hunks.push({
      header: `@@ -${oldCount === 0 ? open.oldStart - 1 : open.oldStart},${oldCount} +${newCount === 0 ? open.newStart - 1 : open.newStart},${newCount} @@`,
      oldStart: open.oldStart,
      newStart: open.newStart,
      lines: open.lines,
    });
    open = undefined;
  };
  lines.forEach((line, at) => {
    if (near.has(at)) {
      open ??= { start: at, oldStart: oldAt, newStart: newAt, lines: [] };
      open.lines.push(line);
    } else {
      close();
    }
    if (line.kind !== "add") oldAt++;
    if (line.kind !== "del") newAt++;
  });
  close();
  return hunks;
}

/** The change in the code between two versions, as the file the chat's diff card draws; undefined when the code is the same. */
export function codeChange(before: string, after: string, path: string): { file: DiffFile; added: number; removed: number } | undefined {
  const lines = lineDiff(before, after);
  const { added, removed } = countsOf(lines);
  if (added === 0 && removed === 0) return undefined;
  return { file: { path, language: "javascript", hunks: hunksOf(lines) }, added, removed };
}

/** One change to a manifest in words a person reads, and whether it gives the app more reach, which the page marks. */
export interface ManifestChange {
  readonly text: string;
  readonly note?: string;
  readonly care?: true;
}

const flagList = (names: readonly string[]): string => names.map((name) => `--${name}`).join(", ");

/** What a new manifest changes from the one before, in words: tools added, removed or changed, and what the app now asks for or no longer does. */
export function manifestChanges(before: AppManifest, after: AppManifest): ManifestChange[] {
  const out: ManifestChange[] = [];
  const was = new Map(before.tools.map((tool) => [tool.name, tool]));
  const is = new Map(after.tools.map((tool) => [tool.name, tool]));
  for (const tool of after.tools) {
    const old = was.get(tool.name);
    const name = tool.name;
    const says = tool.says;
    if (old === undefined) {
      out.push({ text: t`A new tool, ${name}: ${says}` });
      continue;
    }
    if (old.says !== tool.says) out.push({ text: t`The tool ${name} now reads: ${says}` });
    const oldFlags = new Map(old.takes.map((flag) => [flag.name, flag]));
    const newFlags = new Map(tool.takes.map((flag) => [flag.name, flag]));
    const added = tool.takes.filter((flag) => !oldFlags.has(flag.name)).map((flag) => flag.name);
    const gone = old.takes.filter((flag) => !newFlags.has(flag.name)).map((flag) => flag.name);
    if (added.length > 0) {
      const flags = flagList(added);
      out.push({ text: t`The tool ${name} now takes ${flags}` });
    }
    if (gone.length > 0) {
      const flags = flagList(gone);
      out.push({ text: t`The tool ${name} no longer takes ${flags}` });
    }
    for (const flag of tool.takes) {
      const had = oldFlags.get(flag.name);
      if (had === undefined) continue;
      const flagName = flagList([flag.name]);
      if ((had.required ?? false) !== (flag.required ?? false)) {
        out.push({ text: flag.required === true ? t`${flagName} of the tool ${name} is now needed` : t`${flagName} of the tool ${name} is now optional` });
      }
      if (had.max !== flag.max) {
        const max = flag.max;
        out.push({ text: t`${flagName} of the tool ${name} now takes up to ${max} characters` });
      }
    }
  }
  for (const tool of before.tools) {
    const name = tool.name;
    if (!is.has(tool.name)) out.push({ text: t`The tool ${name} is gone` });
  }
  const reach = (manifest: AppManifest) => new Map(reachesOfManifest(manifest).map((each) => [each.what, each.why]));
  const oldReach = reach(before);
  const newReach = reach(after);
  for (const [what, why] of newReach) {
    const old = oldReach.get(what);
    if (old === undefined) out.push({ text: t`Now asks for ${what}`, note: why, care: true });
    else if (old !== why) out.push({ text: t`Its reason for using ${what} changed`, note: why });
  }
  for (const what of oldReach.keys()) {
    if (!newReach.has(what)) out.push({ text: t`No longer asks for ${what}` });
  }
  return out;
}

/** One line of the list of versions: the number, the start of the hash of its code, and whether it is the one on the page. */
export interface VersionRow {
  readonly version: number;
  readonly hash: string;
  readonly current: boolean;
}

/** An earlier version set against the one on the page: what its code lost and gained, what its tools and permissions now say, and every version the Hub has. */
export interface Comparison {
  /** The earlier version compared, and its place in `past`. */
  readonly since: number;
  readonly at: number;
  readonly code: { file: DiffFile; added: number; removed: number } | undefined;
  readonly asks: ManifestChange[];
  readonly rows: VersionRow[];
}

/** The start of a hash, enough to tell versions apart; the whole hash is among the page's Safety details. */
export const shortHash = (hash: string): string => hash.slice(0, 8);

/** The page's version `version` against the earlier version at `at` in `isolate.past` (the newest by default); undefined for an app with only one version. It reads what a page shows, never the bundle a host runs (`run`). */
export function compareVersions(version: number, isolate: Omit<IsolateParts, "run">, at = 0): Comparison | undefined {
  const index = Math.min(Math.max(0, at), isolate.past.length - 1);
  const before = isolate.past[index];
  if (before === undefined) return undefined;
  return {
    since: before.version,
    at: index,
    code: codeChange(before.code, isolate.code, "app.js"),
    asks: manifestChanges(before.manifest, isolate.manifest),
    rows: [
      { version, hash: shortHash(isolate.codeHash), current: true },
      ...isolate.past.map((past) => ({ version: past.version, hash: shortHash(past.codeHash), current: false })),
    ],
  };
}
