// A refusal's hint is read by the model, which repeats what it scripts. A hint states the fact only: what was not done, and why. It never
// scripts a hand-back to Settings, never tells the model to ask the person to name a place and never to ask whether to go on (rules-audit R3, N7).
// The guard walks the source: every `hint:` in packages/cli/src and apps/edge/src that holds such a line is counted in LEFT, the hints no lane has converted yet.
// LEFT can only shrink: a new scripted hint fails, and so does a converted one still counted.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { session } from "./namespaces/session.fixture.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
/** The lines a hint never holds. */
const SCRIPTED = /Tell them .*Settings|name that place|ask whether/i;

/**
 * The hints that still hold such a line, by file and how many, with the lane that converts them. This is a ceiling, not a licence: nothing is added to it.
 * The rest are inventory #42-#44 and #57, the next wave.
 */
const LEFT: Readonly<Record<string, number>> = {
  "apps/edge/src/box/browser-tasks.ts": 1,
  "apps/edge/src/box/mac-route.ts": 2,
  "apps/edge/src/vault-requests.ts": 3,
  "packages/cli/src/namespaces/browser.ts": 1,
  "packages/cli/src/namespaces/task.ts": 1,
  "packages/cli/src/namespaces/vault.ts": 1,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.(test|fixture|live\.test)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const isHintProperty = (node: ts.Node): node is ts.PropertyAssignment =>
  ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === "hint";

function walkFile(path: string, left: Map<string, number>): void {
  const file = relative(ROOT, path);
  const text = readFileSync(path, "utf8");
  if (!text.includes("hint")) {
    return;
  }
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (isHintProperty(node) && SCRIPTED.test(node.initializer.getText(tree))) {
      left.set(file, (left.get(file) ?? 0) + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

function walk(): Map<string, number> {
  const left = new Map<string, number>();
  for (const path of [...sources(join(ROOT, "packages/cli/src")), ...sources(join(ROOT, "apps/edge/src"))]) {
    walkFile(path, left);
  }
  return left;
}

describe("a refusal hint states the fact only", () => {
  test("no hint scripts a hand-back to Settings, a place to name or a question whether to go on, beyond the ones still counted", () => {
    const left = walk();
    expect(Object.fromEntries([...left].sort(([a], [b]) => a.localeCompare(b)))).toEqual(LEFT);
  });

  test("sylo note forget refuses with the fact only", async () => {
    const outcomes = ["not_allowed", "full", "unavailable"] as const;
    for (const outcome of outcomes) {
      const forgetting = { forget: async () => ({ outcome }) } as never;
      const said = await session({ forgetting }).run("sylo note forget --about Marco");
      expect(said).toMatch(/\nhint: Nothing /);
      expect(said).not.toMatch(SCRIPTED);
      expect(said).not.toMatch(/Settings|Leave out/);
    }
    expect(await session().run("sylo note forget --about Marco")).toBe(
      "error not_allowed: A subject is forgotten only when the person asks in the conversation, in a turn that read nothing from outside.\nhint: Nothing changed: forgetting a subject needs the person's own message in a turn that read nothing from outside. Single notes can be removed with sylo note remove.",
    );
  });
});
