/**
 * A session left at its end comes back at its end, and a compaction is one small line. Where the screen is wired: what is kept follows the list's pin
 * (`onAwayChange`), the session left with its list at its end keeps nothing, and the thread draws a compaction as a notice row.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const here = filePathOf(new URL("./", import.meta.url));
const thread = fs.readFileSync(`${here}thread/ThreadView.tsx`, "utf8");
const items = fs.readFileSync(`${here}data/rows.ts`, "utf8");

describe("the place a Remote session is left at", () => {
  it("follows the list's pin: the thread says whether the reader is away from the end, and keeps the place through ./thread/place.ts", () => {
    expect(thread).toContain("onPinnedChange={onPinnedChange}");
    expect(thread).toMatch(/const \{ away, fresh, onPinnedChange: onAway \} = useAway\(items\[0\]\?\.id\);/);
    expect(thread).not.toMatch(/setPlace|placeToKeep|useKept/);
  });

  it("opens at its end: the newest rows are the foot of an inverted list, and a send scrolls to it", () => {
    expect(thread).toContain("listRef.current?.scrollToBottom(true)");
    expect(thread).toMatch(/<ChatList\s[^>]*\bdata=\{drawn\}/s);
  });
});

describe("a compaction in a Remote thread", () => {
  it("is a notice row, never a message", () => {
    // a compaction boundary is a notice row drawn as a rule, never a message of the person's
    expect(items).toMatch(/b\.kind === "notice"[\s\S]*b\.subtype === "compact_boundary" \? \{ rule: true \}/);
  });
});

describe("a Remote session's rows are its own to the list", () => {
  it("builds the thread's items scoped to the session, and reads its stores by the id a row has within it", () => {
    expect(thread).toContain("chat: sessionKey");
    expect(thread).toContain("resend: (id) => latest.current.retry(keyOfPending(id))");
    expect(thread).toContain("discard: (id) => latest.current.discard(keyOfPending(id))");
    expect(thread).toContain("can: { hold: true, report: false, remove: false }");
  });
});
