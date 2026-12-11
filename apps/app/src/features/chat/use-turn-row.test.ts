/** `useTurnRow` and `useWords`, the real hooks on a stand-in store, in a headless React root (./test-hook-root). */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import type { AssistantItem, ChatItem } from "./store";
import { useChat } from "./store";
import { useTurnRow, useWords } from "./use-turn-row";

// the real store drags react-native in; the hooks only read getState and subscribe, so this stand-in keeps that contract
vi.mock("./store", () => {
  let state: { items: unknown[] } = { items: [] };
  const subscribers = new Set<() => void>();
  const useChat = {
    getState: () => state,
    subscribe: (fn: () => void) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    setState: (next: Partial<typeof state>) => {
      state = { ...state, ...next };
      for (const fn of subscribers) fn();
    },
  };
  return { useChat };
});

const store = useChat as unknown as { setState(next: { items: ChatItem[] }): void };

const turn = (over: Partial<AssistantItem> = {}): AssistantItem => ({
  kind: "assistant",
  id: "t1",
  trigger: "message",
  startedAt: 1,
  firstEventAt: 1,
  steps: [],
  text: "Hey there, I looked",
  textAt: 100,
  textDone: false,
  phase: "writing",
  completedAt: null,
  ...over,
});
const step = (state: string) => ({ id: "s1", label: "Looked", state }) as never;

let root: HookRoot;
let rows: (AssistantItem | undefined)[] = [];
let live: ({ text: string; at: number } | null)[] = [];
function Probe(props: { id: string }) {
  rows.push(useTurnRow(props.id));
  live.push(useWords(props.id));
  return null;
}
const mount = (id: string) => root.render(createElement(Probe, { id }));
const put = (items: ChatItem[]) => {
  store.setState({ items });
  root.flush();
};
const lastRow = () => rows[rows.length - 1];
const lastWords = () => live[live.length - 1];

beforeEach(() => {
  rows = [];
  live = [];
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  store.setState({ items: [] });
});

describe("useTurnRow", () => {
  test("keeps the object across draws that only grow the words, and hands the words live", () => {
    put([turn({ text: "Hi" })]);
    mount("t1");
    const first = lastRow();
    put([turn({ text: "Hi there, I", textAt: 200 })]);
    put([turn({ text: "Hi there, I looked at", textAt: 300 })]);
    expect(lastRow()).toBe(first);
    expect(lastWords()).toEqual({ text: "Hi there, I looked at", at: 300 });
  });

  test("follows every later change: a step landing moves the baseline, a same-shape step change, textDone, a late commit", () => {
    put([turn({ text: "Hi" })]);
    mount("t1");
    const first = lastRow();
    put([turn({ text: "Hi there, I looked at it", textAt: 400, steps: [step("running")] })]);
    expect(lastRow()).not.toBe(first);
    expect(lastRow()?.steps.length).toBe(1);
    const afterStep = lastRow();
    put([turn({ text: "Hi there, I looked at it all", textAt: 500, steps: [step("running")] })]);
    expect(lastRow()).toBe(afterStep); // held again against the new baseline
    put([turn({ text: "Hi there, I looked at it all", textAt: 500, steps: [step("done")] })]);
    expect(lastRow()?.steps[0]).toEqual(step("done"));
  });

  test("textDone alone reaches the row (the bubble leaves 'is writing' and can be held)", () => {
    put([turn({ text: "Hi there, I looked" })]);
    mount("t1");
    const before = lastRow();
    expect(before?.textDone).toBe(false);
    put([turn({ text: "Hi there, I looked", textDone: true })]);
    expect(lastRow()).not.toBe(before);
    expect(lastRow()?.textDone).toBe(true);
  });

  test("a late frame on a finished turn (the committed text corrects the deltas) reaches the row", () => {
    put([turn({ text: "Hi there, I looked at it all", textDone: true, phase: "done" })]);
    mount("t1");
    put([turn({ text: "Hi there, I looked at it all.", textAt: 600, textDone: true, phase: "done" })]);
    expect(lastRow()?.text).toBe("Hi there, I looked at it all.");
  });

  test("a nested change of the same shape reaches the row while the words grow", () => {
    put([turn({ steps: [step("running")] })]);
    mount("t1");
    put([turn({ steps: [step("done")], text: "Hey there, I looked at", textAt: 200 })]);
    expect(lastRow()?.steps[0]).toEqual(step("done"));
  });

  test("the row follows when the id recycles to another turn", () => {
    put([turn({ id: "a", text: "Alpha one" }), turn({ id: "b", text: "Beta one two" })]);
    mount("a");
    expect(lastRow()?.id).toBe("a");
    mount("b");
    expect(lastRow()?.id).toBe("b");
  });

  test("a turn removed from the store reads undefined, and words null", () => {
    put([turn()]);
    mount("t1");
    put([]);
    expect(lastRow()).toBeUndefined();
    expect(lastWords()).toBeNull();
  });
});
