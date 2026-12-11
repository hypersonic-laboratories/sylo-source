// The model sheet: what the header's circle opens (./SessionSettings.tsx), from the lists of ./settingsSheet.ts.
import { beforeEach, describe, expect, it } from "vitest";

import { usePicks } from "./choices";
import { harnessOf, type Model, type SessionSettings, settingsOf } from "./harness";
import { modelChoices, startModelOf } from "./models";
import { applyChoice, modelRows, noListWords, sectionsOfSettings } from "./settingsSheet";

const claude = harnessOf("claude");
// Claude Code 2.1.319's own list (the host reads value, displayName and description of it): aliases, one concrete id, Default naming what it resolves to
const LISTED = [
  { value: "default", name: "Default (recommended)", description: "Use the default model (currently Opus 5.5) · $4/$20 per Mtok" },
  { value: "opus", name: "Opus", description: "Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok" },
  { value: "opus[1m]", name: "Opus (1M context)", description: "Opus 5.5 with 1M context · Best for a very long session" },
  { value: "claude-fable-5[1m]", name: "Fable", description: "Fable 5 · Most capable for your hardest and longest-running tasks" },
  { value: "sonnet", name: "Sonnet", description: "Sonnet 5.5 · Efficient for routine tasks" },
  { value: "haiku", name: "Haiku", description: "Haiku 5.5 · Fastest for quick answers" },
  { value: "claude-opus-5-5", name: "Opus 5.5" },
] as const;
const choices = modelChoices(LISTED, claude.models);
const fallback = modelChoices(undefined, claude.models);

type Reported = { model?: string };
const base =
  (run: boolean, state: "live" | "ended" = "live") =>
  (picked?: { model?: string }, reported: Reported = { model: "claude-opus-5-5" }, forks?: boolean) =>
    settingsOf({ harness: claude, state, run, reported, picked, ...(forks === undefined ? {} : { forks }) });
const live = base(true);
const atComputer = base(false);

const rowsOf = (settings: SessionSettings, list = choices) => sectionsOfSettings(settings, claude, list, "Bison").find((s) => s.key === "model")?.rows ?? [];

describe("the model rows of the sheet", () => {
  it("are one row to a concrete model, each named with its version, and the session's model marked once", () => {
    const rows = rowsOf(live());
    const labels = rows.map((r) => r.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toEqual(["Opus 5.5", "Opus 5.5 (1M context)", "Fable 5 (1M context)", "Sonnet 5.5", "Haiku 5.5"]);
    for (const label of labels) expect(label).toMatch(/\d/);
    expect(rows.filter((r) => r.on).map((r) => r.label)).toEqual(["Opus 5.5"]);
    // the alias and the concrete id the host lists for the one model are one row; the row selects the model it names
    expect(rows.find((r) => r.label === "Opus 5.5")?.id).toBe("opus");
  });

  it("have no family or Default row beside the model the session is on, whatever the computer listed", () => {
    // the host told nothing: the fallback is Default, Opus, Sonnet, Haiku, and none of them is offered; the session's own model stands alone, once
    const rows = rowsOf(live(), fallback);
    expect(rows.map((r) => r.label)).toEqual(["Opus 5.5"]);
    expect(rows.every((r) => r.on)).toBe(true);
    // the same for a list whose descriptions name no version
    const gateway = modelChoices(
      [
        { value: "opus", name: "Opus" },
        { value: "sonnet", name: "Sonnet" },
      ],
      claude.models,
    );
    expect(rowsOf(live(), gateway).map((r) => r.label)).toEqual(["Opus 5.5"]);
  });

  it("say so in one line when no list was told", () => {
    const section = sectionsOfSettings(live(), claude, fallback, "Bison").find((s) => s.key === "model");
    expect(section?.note).toBe(noListWords("Bison"));
    expect(noListWords("Bison")).not.toMatch(/\b(agent|assistant|bot|worker)\b|—/i);
    expect(sectionsOfSettings(live(), claude, choices, "Bison").find((s) => s.key === "model")?.note).toBeUndefined();
  });

  it("show a pick for the next message in the session's place, and the Default that is not a model's row only while the session is on it", () => {
    expect(
      rowsOf(live({ model: "sonnet" }))
        .filter((r) => r.on)
        .map((r) => r.id),
    ).toEqual(["sonnet"]);
    const sonnetDefault = modelChoices(
      [
        { value: "default", name: "Default", description: "Use the default model (currently Sonnet 4.6)" },
        { value: "opus", name: "Opus", description: "Opus 5.5" },
      ],
      claude.models,
    );
    expect(sonnetDefault[0]).toMatchObject({ id: "", label: "Default (Sonnet 4.6)" });
    expect(modelRows(claude, sonnetDefault, "claude-opus-5-5", undefined, false, true).map((r) => r.id)).toEqual(["opus"]);
    expect(modelRows(claude, sonnetDefault, "claude-sonnet-4-6", undefined, false, true).map((r) => [r.id, r.on])).toEqual([
      ["", true],
      ["opus", false],
    ]);
  });
});

describe("the New session chip's model rows", () => {
  it("keep every row, the fixed three and Default included, where nothing is running to name", () => {
    expect(modelRows(claude, fallback, undefined, undefined, false).map((r) => r.label)).toEqual(["Default", "Opus", "Sonnet", "Haiku"]);
    // and a told list keeps its Default row, so a model picked for the next session can be taken back
    const sonnetDefault = modelChoices(
      [
        { value: "default", name: "Default", description: "Use the default model (currently Sonnet 4.6)" },
        { value: "opus", name: "Opus", description: "Opus 5.5" },
      ],
      claude.models,
    );
    expect(modelRows(claude, sonnetDefault, undefined, undefined, false).map((r) => r.id)).toEqual(["", "opus"]);
  });
});

describe("the sheet", () => {
  it("holds the model list alone: no permissions list, whatever state the session is in", () => {
    for (const settings of [live(), atComputer(), live(undefined, {}), base(false, "ended")(undefined, {})]) {
      expect(sectionsOfSettings(settings, claude, choices, "Bison").map((s) => s.key)).toEqual(["model"]);
    }
  });

  it("marks the standing row of the model list", () => {
    expect(modelRows(claude, choices, undefined, undefined, false).some((r) => r.on)).toBe(false);
  });

  it("say where a model is changed on a session started at the computer, and on none that can be carried on", () => {
    const fixed = atComputer();
    expect(sectionsOfSettings(fixed, claude, choices, "Bison")[0]?.note).toContain("Bison");
    expect(sectionsOfSettings(atComputer(undefined, undefined, true), claude, choices, "Bison")[0]?.note).toBeUndefined();
  });
});

describe("pressing a row", () => {
  beforeEach(() => usePicks.setState({ by: {} }));

  it("picks the model named by the row, takes the pick back for the model the session is on, and goes nowhere for a model that is fixed", () => {
    applyChoice("k", live(), choices, "sonnet");
    expect(usePicks.getState().by.k).toEqual({ model: "sonnet" });
    applyChoice("k", live(), choices, "opus");
    expect(usePicks.getState().by.k).toBeUndefined();
    applyChoice("c", atComputer(), choices, "sonnet" as Model);
    expect(usePicks.getState().by.c).toBeUndefined();
  });
});

describe("a running session's sheet always marks the model it runs", () => {
  const hostList = modelChoices(
    [
      { value: "default", name: "Default (recommended)", description: "Use the default model (currently Opus 5.5)" },
      { value: "opus", name: "Opus", description: "Opus 5.5 · Best for everyday, complex tasks" },
      { value: "claude-fable-5[1m]", name: "Fable", description: "Fable 5 · Most capable" },
      { value: "sonnet", name: "Sonnet", description: "Sonnet 5.5 · Efficient for routine tasks" },
      { value: "haiku", name: "Haiku", description: "Haiku 5.5 · Fastest for quick answers" },
    ],
    claude.models,
  );
  const marked = (reported: Reported, list = hostList) =>
    rowsOf(live(undefined, reported), list)
      .filter((r) => r.on)
      .map((r) => r.label);

  it("marks the program's own pick before the host has said which model a new run is on", () => {
    expect(marked({})).toEqual(["Opus 5.5"]);
    // a computer that listed no default row: the sheet still marks one
    expect(marked({}, fallback)).toEqual(["Default"]);
  });

  it("names a one-million-token variant by its family's version, a row of its own where not listed", () => {
    expect(marked({ model: "claude-opus-5-5[1m]" })).toEqual(["Opus 5.5 (1M context)"]);
    expect(marked({ model: "sonnet[1m]" })).toEqual(["Sonnet 5.5 (1M context)"]);
    expect(marked({ model: "claude-fable-5[1m]" })).toEqual(["Fable 5 (1M context)"]);
    expect(marked({ model: "claude-haiku-5-5-20260101" })).toEqual(["Haiku 5.5"]);
  });
});

describe("the model a new session is started on", () => {
  it("is the explicit row of the computer's default, so the session never starts on none", () => {
    const listed = modelChoices(
      [
        { value: "default", name: "Default (recommended)", description: "Use the default model (currently Opus 5.5)" },
        { value: "opus", name: "Opus", description: "Opus 5.5 · Best" },
        { value: "sonnet", name: "Sonnet", description: "Sonnet 5.5 · Efficient" },
      ],
      claude.models,
    );
    expect(startModelOf(listed, "")).toBe("opus");
    expect(startModelOf(listed, "sonnet")).toBe("sonnet");
    expect(startModelOf(fallback, "")).toBe("");
  });
});

describe("a session started at the computer that reports no model", () => {
  it("has the computer's default row ticked, once", () => {
    const rows = rowsOf(atComputer(undefined, {}));
    expect(rows.filter((r) => r.on).map((r) => r.label)).toEqual(["Opus 5.5"]);
  });
});
