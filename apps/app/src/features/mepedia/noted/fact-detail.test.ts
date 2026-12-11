import { describe, expect, it } from "vitest";

import { factDetailView } from "./fact-detail";
import type { NotedLine } from "./source";

const line = (rest: Partial<NotedLine> = {}): NotedLine => ({ id: "7", text: "Prefers the aisle seat", at: 1, by: "sylo", ...rest });
const read = { line: line(), doing: undefined, weighs: true, acts: true, name: "Max", revealed: false } as const;

describe("what a fact's sheet shows", () => {
  it("always offers the step, the acts and the hold where the source changes facts and keeps a figure", () => {
    const view = factDetailView(read);
    expect(view.acts).toBe(true);
    expect(view.weight).toEqual({ step: undefined, by: "Not set yet", locked: false });
    expect(view.forget).toEqual({ label: "Hold to forget", disabled: false });
  });

  it("reads the step from the figure, and whose word it is", () => {
    expect(factDetailView({ ...read, line: line({ importance: 20 }) }).weight).toMatchObject({ step: 0, by: "Max’s guess" });
    expect(factDetailView({ ...read, line: line({ importance: 50 }) }).weight?.step).toBe(1);
    expect(factDetailView({ ...read, line: line({ importance: 90, importanceBy: "you" }) }).weight).toMatchObject({ step: 2, by: "Set by you" });
  });

  it("shows a step just asked as if it had landed, kept offline or on its way", () => {
    const kept = factDetailView({ ...read, line: line({ importance: 20 }), doing: { kind: "weighing", held: "offline", pending: { importance: 85 } } });
    expect(kept.weight).toEqual({ step: 2, by: "Set by you", locked: false });
    const sent = factDetailView({ ...read, line: line({ importance: 20 }), doing: { kind: "weighing", pending: { importance: 85 } } });
    expect(sent.weight).toEqual({ step: 2, by: "Set by you", locked: true });
  });

  it("holds a forget back only while a change is on its way or it is itself, never for want of a connection", () => {
    expect(factDetailView({ ...read, doing: { kind: "forgetting", held: "offline" } }).forget).toEqual({ label: "Forgetting…", disabled: true });
    expect(factDetailView({ ...read, doing: { kind: "weighing", pending: { sensitive: true } } }).forget.disabled).toBe(true);
    expect(factDetailView({ ...read, doing: { kind: "weighing", held: "offline", pending: { sensitive: true } } }).forget.disabled).toBe(false);
    expect(factDetailView({ ...read, doing: { kind: "failed", what: "forget", why: "offline" } }).forget.disabled).toBe(false);
  });

  it("leaves the acts and the step out only for a source that only reads", () => {
    const view = factDetailView({ ...read, acts: false });
    expect(view.acts).toBe(false);
    expect(view.weight).toBeUndefined();
    expect(factDetailView({ ...read, weighs: false }).weight).toBeUndefined();
    expect(factDetailView({ ...read, weighs: false }).acts).toBe(true);
  });
});

describe("a sensitive fact's sheet", () => {
  const hushed = line({ sensitive: true });

  it("offers Show while its words are hidden, as the list's row does, and no pages or quote", () => {
    const view = factDetailView({ ...read, line: hushed });
    expect(view.show).toEqual({ label: "Show", hint: "Shows this sensitive fact" });
    expect(view.pages).toBe(false);
  });

  it("shows the words and the fact's pages once it is shown, and offers no Show", () => {
    const view = factDetailView({ ...read, line: hushed, revealed: true });
    expect(view.show).toBeUndefined();
    expect(view.pages).toBe(true);
  });

  it("offers Show on a fact that only reads too: nothing about showing needs an act", () => {
    expect(factDetailView({ ...read, line: hushed, acts: false }).show?.label).toBe("Show");
  });

  it("has nothing to show for a fact that is not sensitive", () => {
    const view = factDetailView(read);
    expect(view.show).toBeUndefined();
    expect(view.pages).toBe(true);
  });
});

describe("what a fact's sheet tells of its history", () => {
  const NOW = new Date(2026, 9, 13, 9, 41, 0).getTime();
  const old = line({ id: "1", text: "Lives in Austin", at: 1, replacedBy: "2", until: "2026-10-12" });
  const current = line({ id: "2", text: "Lives in Denver", at: 2 });
  const lines = [old, current];

  it("tells a replaced fact what took its place, and the current one what it replaced", () => {
    expect(factDetailView({ ...read, line: old, lines, now: NOW }).history).toMatchObject({ replaced: { by: "Lives in Denver" }, earlier: [] });
    expect(factDetailView({ ...read, line: current, lines, now: NOW }).history).toEqual({ earlier: ["Lives in Austin"] });
  });

  it("gives no history to a fact with none, or where the lines aren't known", () => {
    expect(factDetailView({ ...read, line: line({ id: "5" }), lines, now: NOW }).history).toBeUndefined();
    expect(factDetailView({ ...read, line: old }).history).toBeUndefined();
  });

  it("never gives the words of a sensitive fact", () => {
    const secret = line({ id: "3", text: "Has a heart condition", at: 1, sensitive: true, replacedBy: "4" });
    const next = line({ id: "4", text: "Heart condition cleared", at: 2, sensitive: true });
    const shown = { ...read, revealed: true, lines: [secret, next], now: NOW };
    expect(factDetailView({ ...shown, line: secret }).history).toEqual({ replaced: { label: "Replaced", by: undefined }, earlier: [] });
    expect(factDetailView({ ...shown, line: next }).history).toBeUndefined();
  });

  it("tells nothing of its past while a sensitive fact is still hidden", () => {
    const secret = line({ id: "3", text: "Has a heart condition", at: 1, sensitive: true, replacedBy: "4" });
    expect(factDetailView({ ...read, line: secret, lines: [secret], now: NOW }).history).toBeUndefined();
  });
});
