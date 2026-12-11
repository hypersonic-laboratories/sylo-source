import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { changeContext, changeMessage, judgeChange } from "./change.ts";
import { changedFiles, gitAnswers } from "./change-git.ts";
import { leftOutByCopy, trackedFiles } from "./copy-out.ts";
import { NAMES_FILE, readMachines, readOtherProducts, readPeople } from "./internal.ts";
import { readOwnHosts } from "./own-hosts.ts";
import { matchesRule } from "./paths.ts";

// This checkout's change, as the gate or a maintainer's machine has it, against the commit it starts from.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const context = changeContext(process.env, gitAnswers(REPO_ROOT));
if (!context.judge) {
  console.log(`the copy-out's change check is skipped: ${context.why}`);
}

// The title stays the same in every context: the gate's lists of known failures name a test by it.
test.skipIf(!context.judge)("this change adds nothing to what the copy-out's scrubber finds", () => {
  const base = context.judge ? context.base : undefined;
  const leavesOut = leftOutByCopy(REPO_ROOT, trackedFiles(REPO_ROOT), new Date().getUTCFullYear());
  const verdict = judgeChange(
    changedFiles(REPO_ROOT, base),
    readOtherProducts(REPO_ROOT),
    readPeople(REPO_ROOT),
    readOwnHosts(REPO_ROOT),
    leavesOut,
    readMachines(REPO_ROOT),
  );
  const message = changeMessage(verdict);
  expect(message.length === 0, `\n${message.join("\n")}\nJudged as ${context.why}.\n`).toBe(true);
});

test("every path where another product's name is allowed still names something tracked, so a move can't leave a stale exception", () => {
  const tracked = trackedFiles(REPO_ROOT);
  for (const product of readOtherProducts(REPO_ROOT)) {
    for (const rule of product.allowed) {
      expect(
        tracked.some((path) => matchesRule(path, rule)),
        `${rule.prefix} names nothing tracked: move its entry in ${NAMES_FILE} to where the file went, or remove it`,
      ).toBe(true);
    }
  }
});
