import { TELL_INSTRUCTIONS } from "@sylo/cli/about";
import { syloCommandLine } from "@sylo/cli/catalog";
import type { CommandLine } from "@sylo/cli/command-line";
import type { SyloContext } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { describe, expect, test } from "vitest";
import { doubleYes, leakedPhrases } from "./instruction-leak.ts";

const SHAPES: readonly { readonly name: string; readonly line: CommandLine<SyloContext> }[] = [
  { name: "cloud", line: syloCommandLine({ testActions: false }) },
  { name: "a linked Mac", line: syloCommandLine({ testActions: false, hands: true }) },
  { name: "lab", line: syloCommandLine({ testActions: false, hands: true, ledger: true }) },
];
const VALUES = ["short", "whole", "limits", "buying", "sign-ins", "contacts", "calls"] as const;

/** Every text code writes for the person in an `about` answer: each `--tell` value's lead and each topic, for each shape. */
async function codeWritten(): Promise<{ readonly leads: string[]; readonly pages: string[] }> {
  const leads: string[] = [];
  const pages: string[] = [];
  for (const { line } of SHAPES) {
    const run = async (command: string): Promise<string> => {
      const base = fakeContext().ctx;
      const ctx: SyloContext = { ...base, chat: { ...base.chat, lead: async (words) => void leads.push(words) } };
      return (await line.execute(command, { ctx, manuals: new ManualsRead(), signal: new AbortController().signal, key: "leak" })).text;
    };
    const index = await run("sylo about show");
    // the index is read by the model (it holds the routing to `--tell`), so it is no person-facing text
    for (const [, topic] of index.matchAll(/^([a-z-]+): /gmu)) {
      const page = await run(`sylo about show --topic ${topic}`);
      // what-i-can-do's first line is the model's routing to `--tell`; the list after it is the person's
      pages.push(topic === "what-i-can-do" ? page.slice(page.indexOf("\n") + 1) : page);
    }
    for (const value of VALUES) {
      await run(`sylo about show --tell ${value}`);
    }
  }
  return { leads, pages };
}

describe("leakedPhrases and doubleYes: what an owner found a reply carry from its instructions", () => {
  const allowed = ["Can you see my contacts?"];

  test.each([
    "Yes, I do this, and what, if anything, waits for your OK.",
    "One short line from me, then: I keep your contacts.",
    "Yep, that's the short of it.",
    "Shown above, as it is.",
    "Those are the limits, as they are.",
    "Both bits are up there as they are.",
    "So that's the shape of it, edited by nobody.",
    "Write one short line after it, asking what they'd like done",
  ])("flags %s", (line) => {
    expect(leakedPhrases(line, TELL_INSTRUCTIONS, allowed).length, line).toBeGreaterThan(0);
  });

  test("flags a double yes, and not one yes or a no", () => {
    expect(doubleYes("Yes, I keep your contacts. Yes, I do this.")).toBe(true);
    expect(doubleYes("Yes, I buy things for you.\n\nYep, that's it.")).toBe(true);
    expect(doubleYes("Yes, I keep your contacts. Anything else?")).toBe(false);
    expect(doubleYes("I keep your contacts, yes, and yes again is not a start.")).toBe(false);
  });

  test("flags nothing of the words code writes for the person, and none has a double yes", async () => {
    const { leads, pages } = await codeWritten();
    const texts = [...leads, ...pages];
    expect(leads.length).toBeGreaterThan(SHAPES.length * 4);
    for (const text of texts) {
      expect(leakedPhrases(text, TELL_INSTRUCTIONS, texts), text).toEqual([]);
      expect(doubleYes(text), text).toBe(false);
    }
  });

  test("the lead of the model's own reply is the person's words: an ordinary yes and an offer are clean", () => {
    expect(leakedPhrases("Yes, I can look up your contacts. Want me to find someone?", TELL_INSTRUCTIONS, allowed)).toEqual([]);
  });
});
