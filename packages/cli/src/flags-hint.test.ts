// The answer to a flag an action doesn't have: the action's real flags in one line, enough to retry right without `sylo help` (overhaul-3, flags).
import { describe, expect, test } from "vitest";
import type { ActionDefinition } from "./definition.ts";
import { readFlags } from "./flags.ts";
import { browserCommandLine, syloCommandLine } from "./namespaces/catalog.ts";
import { tokenize } from "./parse.ts";

const ACTIONS: readonly ActionDefinition[] = [
  ...syloCommandLine({ testActions: true, hands: true, sandbox: true, ledger: true }).catalog.actions,
  ...browserCommandLine().catalog.actions,
];

function action(namespace: string, name: string): ActionDefinition {
  const found = ACTIONS.find((each) => each.namespace === namespace && each.action === name);
  if (found === undefined) {
    throw new Error(`no such action: ${namespace} ${name}`);
  }
  return found;
}

function refusal(definition: ActionDefinition, line: string): { readonly code: string; readonly message: string; readonly hint: string } {
  const tokens = tokenize(line);
  if (!tokens.ok) {
    throw new Error(`refused: ${tokens.problem}`);
  }
  const read = readFlags(definition, tokens.words);
  if (read.ok) {
    throw new Error(`accepted: ${line}`);
  }
  return { code: read.error.code, message: read.error.message, hint: read.error.hint ?? "" };
}

describe("a guessed flag is answered with the real flags", () => {
  // The guesses of the 11-09 bench, and the flag that action needed.
  test.each([
    ["calc", "eval", "--input 2+2", "--expr"],
    ["browser", "scroll", "--amount 500", "--screens"],
    ["browser", "scroll", "--down", "--direction"],
    ["task", "finish", "--summary done", "--note"],
    ["task", "steer", "--say hi", "--text"],
    ["browser", "open", "--find cats", "--url"],
  ])("sylo %s %s %s names %s in one line", (namespace, name, line, needed) => {
    const answer = refusal(action(namespace ?? "", name ?? ""), line ?? "");
    expect(answer.code).toBe("unknown_flag");
    expect(answer.hint).toContain(needed);
    expect(answer.hint).not.toContain("help");
    expect(answer.hint).not.toContain("\n");
  });

  test("a word that is a value of a flag is answered with that flag and the value", () => {
    expect(refusal(action("browser", "scroll"), "--down").hint).toMatch(/^Did you mean --direction down\? /);
    expect(refusal(action("browser", "scroll"), "--left").hint).toMatch(/^Did you mean --direction left\? /);
  });

  test("a close spelling comes first and the usage line still follows", () => {
    expect(refusal(action("web", "search"), "--query a --limt 3").hint).toMatch(/^Did you mean --limit\? Usage: sylo web search /);
  });

  test("an action whose usage line is too long for a hint gets its flags by name, required ones marked, in one line", () => {
    const answer = refusal(action("schedule", "create"), "--foo x");
    expect(answer.hint).toMatch(/^Flags: --title \(needed\), --instructions \(needed\), --at \(needed\), --days, --dates, --tz, /);
    expect(answer.hint).not.toContain("help");
  });

  test("a close spelling on an action with a long usage line leads the flags by name and the line still fits", () => {
    for (const [namespace, name, typed, meant] of [
      ["schedule", "create", "--tzs", "--tz"],
      ["schedule", "update", "--tzs", "--tz"],
      ["remind", "add", "--zon", "--zone"],
    ]) {
      const answer = refusal(action(namespace ?? "", name ?? ""), `${typed} x`);
      expect(answer.hint.startsWith(`Did you mean ${meant}? Flags: `)).toBe(true);
      expect([...answer.hint].length).toBeLessThanOrEqual(200);
    }
  });

  test("every action: the answer to a flag it doesn't have never sends to help while its flags fit, and names every required flag that fits", () => {
    for (const definition of ACTIONS) {
      // A read that never fails on a flag it was not given (note list, search) has no refusal to word.
      if (readFlags(definition, ["--zzqx", "value"]).ok) {
        continue;
      }
      const answer = refusal(definition, "--zzqx value");
      const names = (definition.flags ?? []).map((flag) => `--${flag.name}`);
      expect(answer.code).toBe("unknown_flag");
      expect(answer.hint, `${definition.namespace} ${definition.action}`).not.toContain("sylo help");
      expect(answer.hint).not.toContain("prints its manual");
      expect(answer.hint).not.toContain("\n");
      expect([...answer.hint].length).toBeLessThanOrEqual(200);
      expect(answer.hint).not.toContain("zzqx");
      // The first flag the action needs is always named, so the retry is right whatever was cut.
      const needed = (definition.flags ?? []).find((flag) => flag.type !== "boolean" && flag.required === true);
      if (needed !== undefined) {
        expect(answer.hint, `${definition.namespace} ${definition.action}`).toContain(`--${needed.name}`);
      }
      // Whatever it names is a real flag of this action.
      for (const mentioned of answer.hint.match(/--[a-z][a-z-]*/g) ?? []) {
        expect([...names, "--offset"]).toContain(mentioned);
      }
    }
  });
});
