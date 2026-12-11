/**
 * What one chunk of a streaming reply costs the screen: the real row hooks (./use-turn-row) on a stand-in store, 40 reply rows and one that streams,
 * in a headless React root (../../fx/test-hook-root). Words reach the screen in the chat's own 80 ms hand-overs and nothing between: a chunk is one
 * commit, it draws the words of the streaming row alone, and no row, streaming or not, keeps a clock of its own that commits between chunks.
 */
import { createElement, Profiler, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import type { AssistantItem } from "./store";
import { useChat } from "./store";
import { useTurnRow, useWords } from "./use-turn-row";

vi.mock("./store", () => {
  let state: { items: unknown[] } = { items: [] };
  const subscribers = new Set<() => void>();
  return {
    useChat: {
      getState: () => state,
      subscribe: (fn: () => void) => {
        subscribers.add(fn);
        return () => subscribers.delete(fn);
      },
      setState: (next: Partial<typeof state>) => {
        state = { ...state, ...next };
        for (const fn of subscribers) fn();
      },
    },
  };
});

const store = useChat as unknown as { setState(next: { items: AssistantItem[] }): void };

const turn = (id: string, text: string, textAt: number, textDone: boolean): AssistantItem => ({
  kind: "assistant",
  id,
  trigger: "message",
  startedAt: 1,
  firstEventAt: 1,
  steps: [],
  text,
  textAt,
  textDone,
  phase: textDone ? "done" : "writing",
  completedAt: textDone ? textAt : null,
});

const ids = Array.from({ length: 41 }, (_, i) => `turn-${i}`);
const STREAMING = "turn-40";
const draws = new Map<string, { row: number; words: number }>();
const bump = (id: string, kind: "row" | "words") => {
  const d = draws.get(id) ?? { row: 0, words: 0 };
  d[kind]++;
  draws.set(id, d);
};
function Row({ id }: { id: string }) {
  useTurnRow(id);
  bump(id, "row");
  return null;
}
function Words({ id }: { id: string }) {
  useWords(id);
  bump(id, "words");
  return null;
}
const rowsOf = (): ReactElement[] => ids.flatMap((id) => [createElement(Row, { key: `r-${id}`, id }), createElement(Words, { key: `w-${id}`, id })]);

let commits = 0;
let root: HookRoot;
// the finished replies are the same objects at every draw, as the chat store keeps them
const finished = new Map(ids.filter((id) => id !== STREAMING).map((id) => [id, turn(id, `Earlier reply ${id}.`, 10, true)]));
const items = (text: string, at: number, done = false) => ids.map((id) => finished.get(id) ?? turn(id, text, at, done));
const put = (next: AssistantItem[]) => {
  store.setState({ items: next });
  root.flush();
};

beforeEach(() => {
  draws.clear();
  commits = 0;
  root = hookRoot();
  store.setState({ items: items("Hello", 100) });
  root.render(
    createElement(
      Profiler,
      {
        id: "screen",
        onRender: () => {
          commits++;
        },
      },
      ...rowsOf(),
    ),
  );
  draws.clear();
  commits = 0;
});
afterEach(() => {
  root.unmount();
  store.setState({ items: [] });
});

describe("a chunk of a streaming reply", () => {
  it("is one commit, and draws the words of the streaming row alone", () => {
    put(items("Hello there, I looked at your", 180));
    expect(commits).toBe(1);
    expect([...draws].filter(([, d]) => d.words > 0 || d.row > 0)).toEqual([[STREAMING, { row: 0, words: 1 }]]);
  });

  it("twenty chunks are twenty commits and nothing commits between them", async () => {
    let text = "Hello";
    for (let i = 0; i < 20; i++) {
      text += ` word${i}`;
      put(items(text, 200 + i * 80));
    }
    expect(commits).toBe(20);
    // time passing with no chunk commits nothing: no clock runs behind the words
    await new Promise((r) => setTimeout(r, 120));
    root.flush();
    expect(commits).toBe(20);
    expect(draws.get(STREAMING)).toEqual({ row: 0, words: 20 });
    expect(draws.size).toBe(1);
  });

  it("the last word the stream held back, on the last commit, is one commit more", () => {
    put(items("Hello there", 180));
    commits = 0;
    put(items("Hello there friend.", 260, true));
    expect(commits).toBe(1);
  });
});

describe("the words' way to the screen", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string; existsSync(path: URL): boolean };

  it("has no reveal clock: no animation-frame loop between a chunk and the screen", () => {
    const text = fs.readFileSync(new URL("../../fx/StreamingText.tsx", import.meta.url), "utf8");
    expect(text).not.toContain("requestAnimationFrame");
    expect(text).not.toContain("useReveal");
    expect(fs.existsSync(new URL("../../fx/use-reveal.ts", import.meta.url))).toBe(false);
    expect(fs.existsSync(new URL("../../fx/reveal.ts", import.meta.url))).toBe(false);
  });

  it("leaves no animation on a block once it has arrived (an animation kept on a view held native memory for the life of the row: 3.5x the heap per reply)", () => {
    const text = fs.readFileSync(new URL("../../fx/StreamingText.tsx", import.meta.url), "utf8");
    // the table, code and rule blocks fade in as they arrive, and the fade comes off the view when it is over
    expect(text).toMatch(/const \[enter, setEnter\] = useState\(animate\);/);
    expect(text).toMatch(/setTimeout\(\(\) => setEnter\(false\), FADE \+ \d+\)/);
  });
});
