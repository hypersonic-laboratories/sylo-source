/**
 * The composer's draft: its own store (./draft.ts), and what a keystroke costs. The draft used to be a field of the chat store, so each key wrote
 * that store and ran every mounted row's selector; now it wakes the components that show the words. The real hook runs in a headless React root
 * (../../fx/test-hook-root) beside 60 rows that read a stand-in chat store, the way the thread's rows do.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { armPrefill, prefillArmed } from "../things/prefill";
import { draftListeners, getDraft, setDraft, takeFocusAsked, useDraftFact } from "./draft";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

beforeEach(() => setDraft(""));

describe("the draft", () => {
  it("holds the words, and takes a function of the words there now", () => {
    setDraft("Hello");
    expect(getDraft()).toBe("Hello");
    setDraft((was) => `${was} there`);
    expect(getDraft()).toBe("Hello there");
  });

  it("carries a request for focus with words that change, and hands it out once", () => {
    expect(takeFocusAsked()).toBe(false);
    setDraft("what I said", { focus: true });
    expect(takeFocusAsked()).toBe(true);
    expect(takeFocusAsked()).toBe(false);
    setDraft("what I said", { focus: true }); // the same words: nothing changed, nothing asked
    expect(takeFocusAsked()).toBe(false);
  });

  it("lets go of a to-do's armed words when it is emptied, and keeps them while there are words", () => {
    armPrefill("todo-1");
    setDraft("Order the lenses");
    expect(prefillArmed()).toBe(true);
    setDraft("  ");
    expect(prefillArmed()).toBe(false);
  });
});

describe("what a keystroke costs", () => {
  let root: HookRoot;
  const rowDraws = new Map<number, number>();
  let selectorRuns = 0;
  let composerDraws = 0;
  let shown = false;

  // a stand-in for the chat store: rows pick their own item with a selector, as the real rows do
  const chat = create<{ items: string[]; activeTurnId: string | null }>()(() => ({
    items: Array.from({ length: 60 }, (_, i) => `row ${i}`),
    activeTurnId: null,
  }));
  const storeWrites = vi.fn();
  let unsubscribe = () => {};

  function Row({ at }: { at: number }) {
    rowDraws.set(at, (rowDraws.get(at) ?? 0) + 1);
    chat((s) => {
      selectorRuns++;
      return s.items[at];
    });
    return null;
  }
  function Composer() {
    composerDraws++;
    shown = useDraftFact((text) => text.trim() !== "");
    return null;
  }
  const screen = () =>
    createElement("tree" as never, null, createElement(Composer), ...Array.from({ length: 60 }, (_, i) => createElement(Row, { key: i, at: i })));

  beforeEach(() => {
    rowDraws.clear();
    selectorRuns = 0;
    composerDraws = 0;
    storeWrites.mockClear();
    unsubscribe = chat.subscribe(storeWrites);
    root = hookRoot();
    root.render(screen());
    selectorRuns = 0;
    composerDraws = 0;
    rowDraws.clear();
  });
  afterEach(() => {
    unsubscribe();
    root.unmount();
  });

  it("draws the composer when there are words and not again per key, no row, no selector, and writes no store the rows read", () => {
    for (const typed of ["h", "he", "hel", "hell", "hello"]) setDraft(typed);
    root.flush();
    expect(shown).toBe(true);
    // 5 keys, one fact that changed once (no words to words): the capsule draws once, not five times
    expect(composerDraws).toBe(1);
    expect(rowDraws.size).toBe(0);
    expect(selectorRuns).toBe(0);
    expect(storeWrites).not.toHaveBeenCalled();
  });

  it("draws nothing for the keys after the first, and again only when the words are gone", () => {
    setDraft("h");
    root.flush();
    composerDraws = 0;
    for (const typed of ["he", "hel", "hell", "hello", "hello w"]) setDraft(typed);
    root.flush();
    expect(composerDraws).toBe(0);
    setDraft("");
    root.flush();
    expect(composerDraws).toBe(1);
    expect(shown).toBe(false);
  });

  it("wakes nothing when the words did not change", () => {
    setDraft("same");
    root.flush();
    composerDraws = 0;
    setDraft("same");
    root.flush();
    expect(composerDraws).toBe(0);
  });

  it("stops listening when its component goes", () => {
    expect(draftListeners()).toBe(1);
    root.unmount();
    expect(draftListeners()).toBe(0);
    root = hookRoot();
  });
});

describe("where the draft lives", () => {
  it("is not in the chat store, and nothing keeps a hidden copy of the bubble that follows the field", () => {
    const store = read("./store.ts");
    expect(store).not.toMatch(/\bdraft: string/);
    expect(store).not.toMatch(/set\(\{ draft/);
    const composer = read("./Composer.tsx");
    expect(composer).not.toContain("RiseShadow");
    expect(composer).not.toContain("useChat((s) => s.draft)");
    // the field is uncontrolled: React never hands the words back to it on a key, only the one commit that puts words from elsewhere in it, and the
    // field is never drawn again for them (./use-field-text.ts)
    expect([...composer.matchAll(/\bvalue=\{([^}]*)\}/g)].map((m) => m[1])).toEqual(["field.value"]);
    expect(composer).not.toMatch(/\bkey=\{field/);
    expect(composer).not.toContain("useDraft()");
  });
});
