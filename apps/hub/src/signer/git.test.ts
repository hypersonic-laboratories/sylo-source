import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { historyOf } from "./git.ts";

const dir = mkdtempSync(join(tmpdir(), "hub-git-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const git = (...args: string[]): string =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
  }).trim();
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const commit = (message: string): string => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};

describe("historyOf, on a real repository", () => {
  const E = "community/souls/friend";
  git("init", "-q", "-b", "main");
  put(`${E}/entry.json`, "{}");
  put(`${E}/v1/body.txt`, "kind");
  const first = commit("add v1");
  put(`${E}/v1/report.json`, "r1");
  put(`${E}/v1/report.md`, "r1");
  const report = commit("report");
  put(`${E}/v2/body.txt`, "kind");
  const second = commit("add v2");
  const history = historyOf(dir);

  test("the introducing commit and the first version ever", () => {
    expect(history.introducedBy(`${E}/v1`)).toBe(first);
    expect(history.firstVersionBy(E)).toBe(first);
  });

  test("a report-only commit and a later version are not changes of v1 or of the entry", () => {
    const ignoreV1 = ["report.md", "report.json"].map((name) => `${E}/v1/${name}`);
    expect(history.changedAfter(first, `${E}/v1`, ignoreV1)).toEqual([]);
    expect(history.changedAfter(first, E, [`${E}/v*/**`])).toEqual([]);
    expect(report).not.toBe(second);
  });

  test("a swap of the bytes, a delete and a re-add, and a change of entry.json are each found; the first version stays after the delete", () => {
    const ignoreV1 = ["report.md", "report.json"].map((name) => `${E}/v1/${name}`);
    put(`${E}/v1/body.txt`, "unkind");
    put(`${E}/v1/report.json`, "r1b");
    const swap = commit("swap");
    expect(history.changedAfter(first, `${E}/v1`, ignoreV1)).toEqual([swap]);
    git("rm", "-r", "-q", `${E}/v1`);
    const removed = commit("delete");
    put(`${E}/v1/body.txt`, "kind");
    const readded = commit("re-add");
    expect(history.changedAfter(first, `${E}/v1`, ignoreV1)).toEqual([swap, removed, readded]);
    expect(history.introducedBy(`${E}/v1`)).toBe(first);
    put(`${E}/entry.json`, '{"a":1}');
    const retitle = commit("retitle");
    expect(history.changedAfter(second, E, [`${E}/v*/**`])).toEqual([retitle]);
    expect(history.firstVersionBy(E)).toBe(first);
  });

  test("the owners record the bot writes after a merge is not a change of the entry once it is ignored", () => {
    const before = git("rev-parse", "HEAD");
    put(`${E}/owners.json`, '[{"github":1}]');
    const owners = commit("owners");
    expect(history.changedAfter(before, E, [`${E}/v*/**`])).toEqual([owners]);
    expect(history.changedAfter(before, E, [`${E}/v*/**`, `${E}/owners.json`])).toEqual([]);
  });
});
