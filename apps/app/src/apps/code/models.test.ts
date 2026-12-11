// The picker's choices for a computer's models (client protocol, rule 1044), and what is kept of them.
import { describe, expect, it } from "vitest";

import { HARNESSES } from "./harness";
import {
  askAgainIn,
  bounded,
  choiceName,
  fresh,
  isKeptModels,
  isModelPick,
  KEEP_HOSTS,
  MODELS_AGAIN_MS,
  MODELS_STALE_MS,
  modelChoices,
  modelName,
  sameModel,
  withStanding,
} from "./models";

const fallback = HARNESSES.claude.models;

// The `models` of Claude Code 2.1.319's own `initialize` answer, captured on 2026-11-08 the way host-core's models.rs asks (one control request, no message sent):
// only each model's value, displayName and description, which is all the host reads of it.
const CLAUDE_CODE_2_1_319 = [
  { value: "default", name: "Default (recommended)", description: "Use the default model (currently Opus 5.5) \u00b7 $4/$20 per Mtok" },
  { value: "opus", name: "Opus", description: "Opus 5.5 \u00b7 Best for everyday, complex tasks \u00b7 $4/$20 per Mtok" },
  { value: "claude-fable-5[1m]", name: "Fable", description: "Fable 5 \u00b7 Most capable for your hardest and longest-running tasks \u00b7 $10/$50 per Mtok" },
  { value: "sonnet", name: "Sonnet", description: "Sonnet 5.5 \u00b7 Efficient for routine tasks \u00b7 $2/$10 per Mtok" },
  { value: "haiku", name: "Haiku", description: "Haiku 5.5 \u00b7 Fastest for quick answers \u00b7 $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)" },
] as const;

describe("the model choices", () => {
  it("offers Default and the fixed three while a computer has told none", () => {
    for (const none of [undefined, []]) {
      expect(modelChoices(none, fallback).map((c) => [c.id, c.label])).toEqual([
        ["", "Default"],
        ["opus", "Opus"],
        ["sonnet", "Sonnet"],
        ["haiku", "Haiku"],
      ]);
    }
  });

  it("names each listed model by its exact name and version, one row to a model, with no description line or price", () => {
    const choices = modelChoices(CLAUDE_CODE_2_1_319, fallback);
    // Default reads as the model it resolves to, and is one row with the Opus that names the same model: the explicit pick stands in its place and answers to ""
    expect(choices).toEqual([
      { id: "opus", label: "Opus 5.5", also: "" },
      { id: "claude-fable-5[1m]", label: "Fable 5 (1M context)" },
      { id: "sonnet", label: "Sonnet 5.5" },
      { id: "haiku", label: "Haiku 5.5" },
    ]);
    for (const choice of choices) expect(choice).not.toHaveProperty("line");
    expect(JSON.stringify(choices)).not.toMatch(/\$|Mtok|Best for/);
  });

  it("keeps the Default row when no other row is its model, and reads its name from the description", () => {
    const choices = modelChoices(
      [
        { value: "default", name: "Default (recommended)", description: "Use the default model (currently Sonnet 4.6) · $3/$15 per Mtok" },
        { value: "opus", name: "Opus", description: "Opus 5.5 · Best for everyday, complex tasks" },
      ],
      fallback,
    );
    expect(choices).toEqual([
      { id: "", label: "Default (Sonnet 4.6)", exact: "Sonnet 4.6" },
      { id: "opus", label: "Opus 5.5" },
    ]);
    // a Default that says nothing of its model is the generic Default
    expect(modelChoices([{ value: "default", name: "Default", description: "The usual one" }], fallback)).toEqual([
      { id: "", label: "Default", generic: true },
    ]);
  });

  it("marks the rows that name a family or Default and no version as generic, and no row that names a model", () => {
    expect(modelChoices(undefined, fallback).every((c) => c.generic === true)).toBe(true);
    expect(modelChoices(CLAUDE_CODE_2_1_319, fallback).some((c) => c.generic === true)).toBe(false);
    // a computer whose descriptions name no version (a gateway): the aliases stay generic, a full id does not
    const gateway = modelChoices(
      [
        { value: "opus", name: "Opus" },
        { value: "claude-sonnet-4-6", name: "Sonnet 4.6" },
      ],
      fallback,
    );
    expect(gateway.map((c) => [c.id, c.generic === true])).toEqual([
      ["", true],
      ["opus", true],
      ["claude-sonnet-4-6", false],
    ]);
  });

  it("collapses rows that resolve to the same name to the first", () => {
    const listed = [
      { value: "opus", name: "Opus", description: "Opus 5.5 · Best for everyday" },
      { value: "claude-opus-5-5", name: "Opus 5.5" },
      { value: "opus[1m]", name: "Opus (1M context)", description: "Opus 5.5 with 1M context" },
    ];
    expect(modelChoices(listed, fallback).map((c) => [c.id, c.label])).toEqual([
      ["", "Default"],
      ["opus", "Opus 5.5"],
      ["opus[1m]", "Opus 5.5 (1M context)"],
    ]);
  });

  it("puts a Default first when the list has none of its own, and never names `default` to the host", () => {
    const choices = modelChoices([{ value: "sonnet", name: "Sonnet" }], fallback);
    expect(choices).toEqual([
      { id: "", label: "Default", generic: true },
      { id: "sonnet", label: "Sonnet", generic: true },
    ]);
    expect(modelChoices([{ value: "default", name: "Default" }], fallback).map((c) => c.id)).toEqual([""]);
  });
});

describe("asking a computer for its list again", () => {
  it("is done while it is online and has told none, so a first ask that missed does not stand for the whole session", () => {
    expect(askAgainIn(false, true)).toBe(MODELS_AGAIN_MS);
    expect(askAgainIn(true, true)).toBeUndefined();
    expect(askAgainIn(false, false)).toBeUndefined();
    // each ask that told none waits longer, to the ten minutes a list is kept
    expect(askAgainIn(false, true, 1)).toBe(2 * MODELS_AGAIN_MS);
    expect(askAgainIn(false, true, 9)).toBe(MODELS_STALE_MS);
  });
});

describe("what is kept of the lists", () => {
  const held = {
    at: 1000,
    models: [
      { value: "opus[1m]", name: "Opus (1M context)", description: "Long" },
      { value: "sonnet", name: "Sonnet" },
    ],
  };

  it("takes a list in the wire's form and nothing else", () => {
    expect(isKeptModels({ v: 1, hosts: { h1: held } })).toBe(true);
    expect(isKeptModels({ v: 1, hosts: {} })).toBe(true);
    expect(isKeptModels({ v: 2, hosts: {} })).toBe(false);
    expect(isKeptModels({ v: 1, hosts: { h1: { ...held, at: "now" } } })).toBe(false);
    expect(isKeptModels({ v: 1, hosts: { h1: { ...held, models: [{ value: "bad value", name: "x" }] } } })).toBe(false);
    expect(isKeptModels({ v: 1, hosts: { h1: { ...held, models: [{ value: "a", name: "" }] } } })).toBe(false);
    expect(isKeptModels({ v: 1, hosts: { h1: { ...held, models: Array.from({ length: 21 }, (_, i) => ({ value: `m${i}`, name: "M" })) } } })).toBe(false);
  });

  it("keeps the newest computers, and counts a list as fresh for ten minutes", () => {
    const many = Object.fromEntries(Array.from({ length: KEEP_HOSTS + 3 }, (_, i) => [`h${i}`, { at: i, models: [] }]));
    expect(Object.keys(bounded(many))).toHaveLength(KEEP_HOSTS);
    expect(bounded(many).h0).toBeUndefined();
    expect(bounded(many)[`h${KEEP_HOSTS + 2}`]).toBeDefined();
    expect(fresh(held, held.at + MODELS_STALE_MS - 1)).toBe(true);
    expect(fresh(held, held.at + MODELS_STALE_MS)).toBe(false);
    expect(fresh(undefined, 0)).toBe(false);
  });
});

describe("a kept pick of a model", () => {
  // the composer's chip keeps the last pick for the next session: any name a computer listed stands, `default` never does (it is "" here)
  it("is the program's own (\"\") or a model name in the wire's form", () => {
    for (const pick of ["", "opus", "opus[1m]", "claude-opus-5-5", "anthropic/claude-sonnet-4"]) expect(isModelPick(pick), pick).toBe(true);
    for (const pick of ["default", "-opus", "opus 4", "x".repeat(65), 5, undefined, null]) expect(isModelPick(pick), String(pick)).toBe(false);
  });
});

describe("a model's exact name", () => {
  it("comes from the id when it is a full id", () => {
    const cases: [string, string][] = [
      ["claude-opus-5-5", "Opus 5.5"],
      ["claude-sonnet-4-6", "Sonnet 4.6"],
      ["claude-fable-5", "Fable 5"],
      ["claude-fable-5[1m]", "Fable 5 (1M context)"],
      ["claude-opus-5-5[1m]", "Opus 5.5 (1M context)"],
      ["anthropic/claude-haiku-4.5", "Haiku 4.5"],
      ["claude-opus-4-1-20250805", "Opus 4.1"],
      ["claude-3-5-sonnet-20241022", "Sonnet 3.5"],
      ["us.anthropic.claude-sonnet-4-5-20250929-v1:0", "Sonnet 4.5"],
    ];
    for (const [id, name] of cases) expect(modelName(id), id).toBe(name);
  });

  it("comes from the version the listed description names for an alias's family, and for Default the model it resolves to", () => {
    expect(modelName("opus", CLAUDE_CODE_2_1_319)).toBe("Opus 5.5");
    expect(modelName("sonnet", CLAUDE_CODE_2_1_319)).toBe("Sonnet 5.5");
    expect(modelName("", CLAUDE_CODE_2_1_319)).toBe("Opus 5.5");
    expect(modelName("default", CLAUDE_CODE_2_1_319)).toBe("Opus 5.5");
    expect(modelName("opus[1m]", [{ value: "opus[1m]", name: "Opus (1M context)", description: "Opus 4.6 with 1M context" }])).toBe("Opus 4.6 (1M context)");
    // an alias whose description names no version is its family; nothing names Default without a description
    expect(modelName("haiku", [{ value: "haiku", name: "Haiku", description: "Fastest" }])).toBe("Haiku");
    expect(modelName("opus")).toBe("Opus");
    expect(modelName("")).toBeUndefined();
    expect(modelName("", [{ value: "default", name: "Default", description: "The usual one" }])).toBeUndefined();
  });

  it("reads Default's 1M from its description too, and names no id that is not Claude's", () => {
    const one = [{ value: "default", name: "Default (recommended)", description: "Use the default model (currently Opus 5.5 with 1M context)" }];
    expect(modelName("", one)).toBe("Opus 5.5 (1M context)");
    expect(modelName("default", [{ value: "default", name: "Default", description: "Use the default model (currently Opus 5.5)" }])).toBe("Opus 5.5");
    // no name can be made: the caller shows the word as it came
    expect(modelName("gpt-5-codex")).toBeUndefined();
    expect(modelName("gpt-5-codex", CLAUDE_CODE_2_1_319)).toBeUndefined();
  });

  it("is what a choice list calls the model an id stands for, Default and the full id the host reports included", () => {
    const choices = modelChoices(CLAUDE_CODE_2_1_319, fallback);
    expect(choiceName(choices, "")).toBe("Opus 5.5");
    expect(choiceName(choices, "opus")).toBe("Opus 5.5");
    expect(choiceName(choices, "claude-opus-5-5")).toBe("Opus 5.5");
    expect(choiceName(choices, "claude-sonnet-4-6")).toBe("Sonnet 4.6");
    expect(choiceName(modelChoices(undefined, fallback), "")).toBe("Default");
  });

  it("is the same model whatever names it, so a pick of the one it is on is no change", () => {
    const choices = modelChoices(CLAUDE_CODE_2_1_319, fallback);
    expect(sameModel(choices, "opus", "claude-opus-5-5")).toBe(true);
    expect(sameModel(choices, "", "claude-opus-5-5")).toBe(true);
    expect(sameModel(choices, "sonnet", "claude-opus-5-5")).toBe(false);
    expect(sameModel(choices, "claude-fable-5[1m]", "claude-opus-5-5")).toBe(false);
    expect(sameModel(choices, "opus", undefined)).toBe(false);
  });
});

describe("a model the picker's list does not hold (the scripted host's `claude-sonnet`)", () => {
  it("a family id with no version names as the family, never the raw id", () => {
    expect(modelName("claude-sonnet")).toBe("Sonnet");
    expect(modelName("sonnet")).toBe("Sonnet");
    expect(modelName("claude-opus")).toBe("Opus");
    // a full id still carries its version
    expect(modelName("claude-sonnet-4-6")).toBe("Sonnet 4.6");
  });

  it("is a marked row at the top when none of the rows is on, and no extra row when one is", () => {
    const row = (id: string) => ({ id, label: modelName(id) ?? id, on: true });
    const rows = [
      { id: "", label: "Default", on: false },
      { id: "claude-opus-5-5", label: "Opus 5.5", on: false },
    ];
    expect(withStanding(rows, "claude-sonnet", row)).toEqual([{ id: "claude-sonnet", label: "Sonnet", on: true }, ...rows]);
    const marked = [{ ...rows[0], on: true }, rows[1]] as typeof rows;
    expect(withStanding(marked, "claude-sonnet", row)).toBe(marked);
    expect(withStanding(rows, undefined, row)).toBe(rows);
    expect(withStanding(rows, "", row)).toBe(rows);
  });
});
