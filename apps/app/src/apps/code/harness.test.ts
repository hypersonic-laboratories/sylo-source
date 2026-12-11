// What a Remote session is: the person's own run, always without asking, so a program offers no mode to choose and the wire is sent the one full-auto value.
import { describe, expect, it } from "vitest";

import { fixedModelWords, forkModelWords, harnessOf, parseHostBlock, settingsOf } from "./harness";

describe("a program offers no permission choice", () => {
  it("has models and no modes, for Claude Code and Codex alike", () => {
    for (const id of ["claude", "codex"] as const) expect(harnessOf(id)).not.toHaveProperty("modes");
  });

  it("reads no mode from the host's started or now lines", () => {
    expect(parseHostBlock("started: model opus, session abc, permissions acceptEdits")).toEqual({ kind: "started", model: "opus" });
    expect(parseHostBlock("now: permissions acceptEdits")).toBeUndefined();
  });
});

describe("the program's lines in what it says and what the person typed", () => {
  it("turns the host's line break back into a line feed in says and you said text only", () => {
    expect(parseHostBlock("says: a\u2028\u2028b")).toEqual({ kind: "says", text: "a\n\nb" });
    expect(parseHostBlock("you said: a\u2028\u2028b")).toEqual({ kind: "you", text: "a\n\nb" });
    expect(parseHostBlock("says: ```\u2028    indented\u2028```")).toEqual({ kind: "says", text: "```\n    indented\n```" });
    expect(parseHostBlock("uses X: a\u2028b")).toEqual({ kind: "tool", name: "X", detail: "a\u2028b" });
    expect(parseHostBlock("tool returned: a\u2028b")).toEqual({ kind: "result", failed: false, text: "a\u2028b" });
    expect(parseHostBlock("finished (success): a\u2028b; 1 turns, 2s")).toMatchObject({ kind: "finished", text: "a\u2028b" });
  });
});

describe("the person's words with the host's note about their files", () => {
  const note =
    "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/.sylo-attachments/s/a.webp (picture)";
  it("reads the words only, never the note or the paths in it", () => {
    expect(parseHostBlock(`you said: what is this?${note}`)).toEqual({ kind: "you", text: "what is this?" });
    expect(parseHostBlock(`you said: one\u2028two${note}`)).toEqual({ kind: "you", text: "one\ntwo" });
    expect(parseHostBlock("you said: look\u2028\u2028The person attached these in Sylo. They are…")).toEqual({ kind: "you", text: "look" });
  });
  it("leaves words alone that only mention it", () => {
    const mention = "you said: the note says The person attached these in Sylo. They are saved";
    expect(parseHostBlock(mention)).toEqual({ kind: "you", text: mention.slice(10) });
  });
});

describe("what a session's model chip says (the host's word, and nothing else)", () => {
  const claude = harnessOf("claude");
  const settings = (over: Partial<Parameters<typeof settingsOf>[0]> = {}) =>
    settingsOf({ harness: claude, state: "live", run: true, reported: {}, picked: undefined, ...over });

  it("reads the host's now: model line as a piece of its own", () => {
    expect(parseHostBlock("now: model opus[1m]")).toEqual({ kind: "now", model: "opus[1m]" });
  });

  it("offers a live run its model and nothing else: a pick is the next change only, and carried only while it differs from what the host said", () => {
    const same = settings({ reported: { model: "opus" }, picked: { model: "opus" } });
    expect(same.nextModel).toBeUndefined();
    expect(same.change).toBeUndefined();
    const differs = settings({ reported: { model: "opus" }, picked: { model: "haiku" } });
    expect(differs.model).toBe("opus");
    expect(differs.nextModel).toBe("haiku");
    expect(differs.change).toEqual({ model: "haiku" });
    expect(Object.keys(differs).sort()).toEqual(["change", "kind", "model", "nextModel"]);
  });

  it("shows a live session of the person's own the model the host reported, with nothing to send, and a program that takes no model no chips", () => {
    const own = settings({ run: false, reported: { model: "opus" }, picked: { model: "haiku" } });
    expect(own).toMatchObject({ kind: "fixed", model: "opus", nextModel: undefined, change: undefined });
    // the host has not said yet: the chip still stands, saying only "Model"
    expect(settings({ run: false, reported: {} })).toMatchObject({ kind: "fixed", model: undefined, change: undefined });
    expect(fixedModelWords("Bison")).toBe("Claude Code on Bison keeps the model it started with. Change it there with /model.");
    expect(settingsOf({ harness: harnessOf("codex"), state: "live", run: false, reported: {}, picked: undefined }).kind).toBe("closed");
    expect(settingsOf({ harness: harnessOf("codex"), state: "live", run: true, reported: {}, picked: undefined }).kind).toBe("closed");
    expect(settings({ state: "closed" }).kind).toBe("closed");
  });

  it("makes the model of a live session of the person's own pickable only under the capability, and then only the model goes with the words", () => {
    const base = { run: false, reported: { model: "opus" }, picked: { model: "haiku" } } as const;
    // without it the pick goes nowhere, so the words go to the session's inbox as they are
    expect(settings({ ...base, forks: false })).toMatchObject({ kind: "fixed", nextModel: undefined, change: undefined });
    expect(settings(base).forks).toBeUndefined();
    // with it a different model is the change, and the words say they carry the conversation on
    const forks = settings({ ...base, forks: true });
    expect(forks).toMatchObject({
      kind: "fixed",
      forks: true,
      model: "opus",
      nextModel: "haiku",
      change: { model: "haiku" },
    });
    // the model it is on, and no pick, change nothing
    expect(settings({ ...base, picked: { model: "opus" }, forks: true })).toMatchObject({ nextModel: undefined, change: undefined });
    expect(settings({ ...base, picked: undefined, forks: true })).toMatchObject({ nextModel: undefined, change: undefined });
    expect(forkModelWords("Opus 5.5", "Bison")).toBe("Your next message continues this on Opus 5.5 as a new session. The one on Bison keeps going.");
    // a run, an ended session and a program that takes no model are unchanged by it
    expect(settings({ reported: { model: "opus" }, picked: { model: "haiku" }, forks: true })).toMatchObject({
      kind: "live",
      change: { model: "haiku" },
    });
    expect(settings({ state: "ended", run: false, forks: true }).kind).toBe("carry-on");
    expect(settingsOf({ harness: harnessOf("codex"), state: "live", run: false, reported: {}, picked: undefined, forks: true }).kind).toBe("closed");
  });

  it("shows an ended session the model it will run on, and carries it on with that alone", () => {
    const none = settings({ state: "ended", run: false });
    expect(none.kind).toBe("carry-on");
    expect(none.change).toBeUndefined();
    expect(settings({ state: "ended", run: false, picked: { model: "haiku" } }).change).toEqual({ model: "haiku" });
  });
});
