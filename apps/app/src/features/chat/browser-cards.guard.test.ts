// The chat draws no card for a browser task: no live preview, no "Used the browser" line, no "Stopped" under an empty row. The live view is in the task's detail
// (features/background/BrowserPreview.tsx), one tap from its row. What needs the person stays in the chat, as the "Your turn" card (a hand-over), the sign-in
// card or the payment card, never as a browser preview. The rows stay in the store: the detail, the full view and the Tasks tab read them there.
import { beforeEach, describe, expect, it } from "vitest";

import type { BrowserTask } from "@/core/browser/tasks";
import { filePathOf } from "../../../test-support/file-path";
import { browserTaskRows } from "./browser/live/items";
import { forgetListed, listedItems, withoutBrowserCards } from "./list-items";
import { startedRows } from "./started";
import type { ChatItem } from "./store";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};
const SRC = filePathOf(new URL("../../", import.meta.url));

const AT = Date.UTC(2026, 10, 7, 12, 0, 0);
const task = (change: Partial<BrowserTask> = {}): BrowserTask => ({
  runId: "run-1",
  title: "Buying a backpack",
  startedAt: AT,
  state: "running",
  visits: [],
  labels: [],
  asks: [],
  ...change,
});
const you = (id: string): ChatItem => ({ kind: "user", id, text: id, at: AT - 1 }) as ChatItem;
const rowsOf = (change: Partial<BrowserTask>) => browserTaskRows([task(change)], null);
const ids = (items: readonly ChatItem[]) => items.map((it) => it.id);

beforeEach(forgetListed);

describe("a browser task in the chat", () => {
  it("draws nothing while it works, waits in line, is held by the person, or has ended, however it ended", () => {
    for (const change of [
      {},
      { state: "waiting" as const },
      { state: "waiting" as const, control: { since: AT + 1 } },
      { ended: { outcome: "done" as const, at: AT + 5 } },
      { ended: { outcome: "stopped" as const, at: AT + 5 } },
      { ended: { outcome: "failed" as const, at: AT + 5 } },
    ]) {
      const items = [you("a"), ...rowsOf(change)];
      expect(ids(withoutBrowserCards(items)), JSON.stringify(change)).toEqual(["a"]);
    }
  });

  it("draws nothing for a browser opened for the person: an offer is not a need", () => {
    const asks = [{ id: "h1", since: AT + 1, open: true as const }];
    expect(ids(withoutBrowserCards(rowsOf({ open: true, state: "waiting", asks })))).toEqual([]);
  });

  it("keeps the card of what needs the person: a hand-over only they can take", () => {
    const rows = rowsOf({ state: "waiting", asks: [{ id: "h1", since: AT + 5 }] });
    expect(ids(withoutBrowserCards(rows))).toEqual(["browser-task:run-1"]);
  });

  it("keeps the card of a sign-in or a payment the task asks for", () => {
    const [row] = rowsOf({});
    const asking = (request: object) => ({ ...row, requests: [{ request, at: AT + 2 }] }) as ChatItem;
    expect(ids(withoutBrowserCards([asking({ kind: "signin", id: "s1", site: { domain: "a.com" } })]))).toEqual(["browser-task:run-1"]);
    expect(ids(withoutBrowserCards([asking({ kind: "card", id: "c1", site: { domain: "a.com" } })]))).toEqual(["browser-task:run-1"]);
  });

  it("keeps the task's chip in the chat, which opens its detail, where the live view is", () => {
    const run = {
      runId: "run-1",
      title: "Buying a backpack",
      kind: "browser" as const,
      state: "running" as const,
      startedAt: AT,
      thread: null,
      label: "",
      progress: 0,
    };
    const book = { going: [run], ended: [] } as unknown as Parameters<typeof startedRows>[0];
    const chip = startedRows(book, null);
    expect(chip.map((row) => row.started?.runId)).toEqual(["run-1"]);
    // the list hides the task's browser row and keeps its chip
    expect(ids(listedItems({ items: [...chip, ...rowsOf({})] }))).toEqual(["started:run-1"]);
  });

  it("leaves the row in the store for the task's detail, its full view and the Tasks tab", () => {
    const rows = rowsOf({});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.browser?.run).toBe("run-1");
  });

  it("is hidden by the one list every screen reads, and the neighbours of a hidden row are the rows that are drawn", () => {
    const items = [you("a"), ...rowsOf({}), you("b")];
    expect(ids(listedItems({ items }))).toEqual(["a", "b"]);
  });

  it("is the array itself when there is nothing to hide", () => {
    const items = [you("a"), you("b")];
    expect(withoutBrowserCards(items)).toBe(items);
  });
});

describe("the chat's renderers", () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}${entry.name}`;
      if (entry.isDirectory()) return walk(`${path}/`);
      return /\.tsx$/.test(entry.name) ? [path] : [];
    });

  it("draw no live picture of a browser: only the task's detail and the full view mount a live stage", () => {
    const users = walk(SRC)
      .filter((path) => /<(LiveStage|SketchStage)\b/.test(fs.readFileSync(path, "utf8")))
      .map((path) => path.slice(SRC.length))
      .filter((rel) => rel !== "features/chat/browser/SketchStage.tsx")
      .sort();
    expect(users).toEqual(["features/background/BrowserPreview.tsx", "features/chat/browser/LiveBrowserScreen.tsx", "features/mepedia/ImportFetch.tsx"]);
  });

  it("have no browser card in the transcript", () => {
    const messages = fs.readFileSync(`${SRC}features/chat/Messages.tsx`, "utf8");
    expect(messages).not.toMatch(/BrowserCard|turn\.browser/);
  });
});
