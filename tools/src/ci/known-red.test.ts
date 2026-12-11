import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { judge, KNOWN_RED_PATH, knownRedFor, listChange, loadId, parseKnownRed, readKnownRed, testId } from "./known-red.ts";

const git = (root: string, ...args: string[]): string => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
const list = (...known: string[]): string => `${JSON.stringify({ known })}\n`;

/** A repository whose base commit holds `base` as the list (none when undefined) and whose head commit holds `head`. */
function repo(base: string | undefined, head: string, alsoChanges?: string): { root: string; base: string } {
  const root = mkdtempSync(join(tmpdir(), "known-red-"));
  git(root, "init", "-q");
  git(root, "config", "user.email", "ci@example.invalid");
  git(root, "config", "user.name", "ci");
  mkdirSync(join(root, "tools/ci"), { recursive: true });
  writeFileSync(join(root, "keep"), "x");
  if (base !== undefined) {
    writeFileSync(join(root, KNOWN_RED_PATH), base);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  const baseSha = git(root, "rev-parse", "HEAD");
  writeFileSync(join(root, KNOWN_RED_PATH), head);
  if (alsoChanges !== undefined) {
    writeFileSync(join(root, alsoChanges), "changed");
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "head");
  return { root, base: baseSha };
}

const a = testId("apps/edge/src/a.test.ts", ["suite"], "one");
const b = testId("apps/edge/src/a.test.ts", ["suite"], "two");

describe("the known-red list", () => {
  it("lets through a failure that is a subset of the list", () => {
    expect(judge([a], new Set([a, b])).fresh).toEqual([]);
    expect(judge([a, b], new Set([a, b]))).toEqual({ fresh: [], known: [a, b] });
  });

  it("fails on one extra id in a file the list knows: a new test failing in a known file is a new id", () => {
    expect(judge([a, testId("apps/edge/src/a.test.ts", ["suite"], "three")], new Set([a])).fresh).toEqual(["apps/edge/src/a.test.ts::suite three"]);
  });

  it("fails on a load error of a file the list knows only by test ids", () => {
    expect(judge([loadId("apps/edge/src/a.test.ts")], new Set([a, b])).fresh).toEqual(["apps/edge/src/a.test.ts::<load>"]);
  });

  it("reads the base's list and ignores an entry only the head has", () => {
    const { root, base } = repo(list(a), list(a, b));
    expect([...readKnownRed(root, base)]).toEqual([a]);
    // With no base (the nightly), the checkout's own list is read.
    expect([...readKnownRed(root, undefined)].sort()).toEqual([a, b].sort());
  });

  it("holds an empty list for a base that has no file, and refuses a base it can't find or a list it can't read", () => {
    const none = repo(undefined, list(a));
    expect([...readKnownRed(none.root, none.base)]).toEqual([]);
    expect(() => readKnownRed(none.root, "0".repeat(40))).toThrow();
    const broken = repo("not json", list());
    expect(() => readKnownRed(broken.root, broken.base)).toThrow(/not JSON/);
    expect(() => parseKnownRed('{"known":["no separator"]}')).toThrow(/must be/);
    expect(() => parseKnownRed(list(a, a))).toThrow(/twice/);
  });

  // The list is Biome-formatted: one entry per line, four spaces in.
  const pretty = (...known: string[]): string =>
    known.length === 0 ? `{\n  "known": []\n}\n` : `{\n  "known": [\n${known.map((id) => `    ${JSON.stringify(id)}`).join(",\n")}\n  ]\n}\n`;

  it("judges a list-only change by its own list, so an added id passes and a removed id that still fails is fresh", () => {
    const added = repo(pretty(a), pretty(a, b));
    expect(listChange(added.root, added.base)).toBe("list-only");
    expect([...knownRedFor(added.root, added.base)].sort()).toEqual([a, b].sort());
    const removed = repo(pretty(a, b), pretty(a));
    expect(judge([a, b], knownRedFor(removed.root, removed.base)).fresh).toEqual([b]);
  });

  it("takes the first entry of an empty list and the removal of the last one as list-only, and a base without the list as an addition of it", () => {
    const first = repo(pretty(), pretty(a));
    expect(listChange(first.root, first.base)).toBe("list-only");
    expect([...knownRedFor(first.root, first.base)]).toEqual([a]);
    const last = repo(pretty(a), pretty());
    expect(listChange(last.root, last.base)).toBe("list-only");
    expect([...knownRedFor(last.root, last.base)]).toEqual([]);
  });

  it("fails a change to the list beside another file, or one that touches more than entry lines, and reads the base's list for a change that leaves it alone", () => {
    const mixed = repo(pretty(a), pretty(a, b), "code.ts");
    expect(listChange(mixed.root, mixed.base)).toBe("other");
    expect(() => knownRedFor(mixed.root, mixed.base)).toThrow(/pull request of its own/);
    const shape = repo(pretty(a), `{\n  "known": [\n    ${JSON.stringify(a)}\n  ],\n  "extra": true\n}\n`);
    expect(listChange(shape.root, shape.base)).toBe("other");
    const alone = repo(pretty(a), pretty(a), "code.ts");
    expect(listChange(alone.root, alone.base)).toBe("none");
    expect([...knownRedFor(alone.root, alone.base)]).toEqual([a]);
  });

  it("is committed as a list the reader accepts", () => {
    expect(() => readKnownRed(join(import.meta.dirname, "../../.."), undefined)).not.toThrow();
  });
});
