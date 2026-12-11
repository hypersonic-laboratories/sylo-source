/**
 * How a Remote thread loads, held where the source can be read: the screen asks for nothing above its lines until the top is reached, keeps the rows on
 * screen where they are while a page lands, shows bones only while its first read is on its way, and says why when a read was refused.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const thread = read("./thread/ThreadView.tsx");
const list = read("./thread/ChatList.tsx");
const data = read("./data/useThread.ts");

describe("a Remote thread's load", () => {
  it("reads the page above when the top is reached, and holds the rows on screen in place while it lands", () => {
    expect(thread).toContain("hasOlder={thread.hasOlder}");
    expect(thread).toContain("loadingOlder={thread.loadingOlder}");
    expect(thread).toContain("onNearOldest={thread.loadOlder}");
    // the list holds the first visible row still while rows land above it, unless the reader is at the foot
    expect(list).toContain("const keepPlace = atBottom ? undefined : MAINTAIN;");
    expect(list).toContain("maintainVisibleContentPosition={keepPlace}");
  });

  it("keys a row by its own id, so what is shown does not change key when lines come in above", () => {
    expect(thread).toContain("const keyExtractor = useCallback((l: ListItem) => l.id, []);");
    expect(thread).toContain("keyExtractor={keyExtractor}");
  });

  it("walks nowhere by itself: the plane has one page ask, and the list asks for it only when its top is reached", () => {
    expect(data.match(/transport\.page\(/g)?.length).toBe(1);
    expect(list).toMatch(/if \(wantsOlderPage\(\{[^}]*\}\)\) asksOlder\.current\?\.\(\);/);
  });

  it("draws bones only while the first read is on its way and nothing is kept to show, and a refusal in words with Try again", () => {
    expect(thread).toContain('thread.phase === "loading" && items.length === 0 && !thread.refusal ? <StillReading');
    expect(thread).toContain("action={unread ? undefined : t`Try again`}");
    expect(thread).toContain("onAction={unread ? undefined : tryAgain}");
    expect(thread).toContain("readRefusalWords(thread.refusal?.code");
  });

  it("puts nothing back in the field for words that were not taken: they stay as the person's bubble with its try again", () => {
    expect(thread).not.toContain("draft.set(");
    expect(thread).toContain("resend: (id) => latest.current.retry(keyOfPending(id))");
  });

  it("takes the thread to its end when words are sent, as the bubble they become is placed there", () => {
    expect(thread).toMatch(
      /void latest\.current\.send\(text, attached \? \[\.\.\.attached\] : undefined, uploading\);\s*listRef\.current\?\.scrollToBottom\(true\);/,
    );
  });
});
