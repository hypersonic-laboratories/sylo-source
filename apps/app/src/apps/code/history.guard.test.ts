/**
 * A Remote thread loads its history as the main chat does, held where the screen is wired: the page read from further back is measured off screen and
 * goes in with its heights known, pages are read ahead and chained without a button, a message of yours carries the chat's status and swipes to reply, and
 * nothing in Remote's thread loads history through a button.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string; readdirSync(path: string): string[] };
const here = filePathOf(new URL("./", import.meta.url));
const read = (name: string) => fs.readFileSync(`${here}${name}`, "utf8");
const thread = read("thread/ThreadView.tsx");
const list = read("thread/ChatList.tsx");
const data = read("data/useThread.ts");
const history = read("data/history.ts");
const items = read("thread/items.ts");

describe("a Remote thread's history pipeline is the chat's", () => {
  it("draws the rows it is given as they are: each row is kept while it says the same, so a page that lands redraws only what changed", () => {
    // the one thread has no held-back measuring layer: its rows are plain list items, and an item that did not change is the same object
    expect(thread).toContain("const built = listItemsOf(thread.rows, held, Date.now(), atOf, reacted);");
    expect(thread).toContain("data={drawn}");
    expect(thread).not.toMatch(/useHeldRows/);
    expect(read("thread/Row.tsx")).toContain("memo(");
  });

  it("keeps the place while a page is read, and asks for no second page while one is on its way", () => {
    expect(list).toContain("maintainVisibleContentPosition={keepPlace}");
    expect(data).toContain("if (olderPaging(paging.current, olderAsked)) return;");
    expect(history).toMatch(/export function olderPaging/);
  });

  it("reads ahead of the reader and chains the next page without a new scroll", () => {
    expect(history).toContain("s.fromTop < (s.near ?? Math.max(s.viewport * 1.5, 600))");
    // an ask made while a page is on its way is held and made when it lands
    expect(data).toMatch(/if \(olderAsked\.current\) \{\s*olderAsked\.current = false;\s*loadOlderRef\.current\(\);/);
    // a refused page is asked for again after a pause, by itself
    expect(data).toContain("olderRetryAfter(olderTries.current)");
  });

  it("has no button to load history anywhere in Remote's thread", () => {
    // the thread, its header and composer, and what feeds them (the task detail is its own screen)
    for (const name of [
      "thread/ThreadView.tsx",
      "thread/ChatList.tsx",
      "thread/items.ts",
      "CodeComposer.tsx",
      "EarlierNote.tsx",
      "data/useThread.ts",
      "Parts.tsx",
      "Banners.tsx",
    ]) {
      expect(read(name), name).not.toMatch(/Show earlier/i);
    }
  });

  it("draws your messages with the chat's own bubble, for its status foot and its swipe to reply", () => {
    expect(read("thread/Row.tsx")).toContain("<UserBubble item={l.item} thumbs />");
    // the swipe needs a thread that can hold a message, and a store that says whether the computer is reached
    expect(thread).toMatch(/can: \{ hold: true, report: false, remove: false \}/);
    expect(thread).toContain("const link = linkOf(host);");
    expect(thread).toMatch(/store\.setState\(\{ items: \[\.\.\.items\]\.reverse\(\)\.map\(chatItemOf\), activeTurnId: working, canStop, link \}\)/);
    // delivered and read are the chat's receipts, kept under the newest message by the chat's own rule
    expect(items).toContain("function receiptOfNewest(rows: readonly Row[])");
  });
});
