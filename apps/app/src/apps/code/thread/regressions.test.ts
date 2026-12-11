/**
 * Three things the one thread must do that the old one did: keep the person's reactions, come back to the place a session was left at, and say why a session
 * that is listed and not read cannot be opened.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const view = fs.readFileSync(filePathOf(new URL("./ThreadView.tsx", import.meta.url)), "utf8");

const { createThreadStore } = await import("../data/scopeStore");
const { keepReaction, useWords } = await import("../words");
const { listItemsOf } = await import("./items");
const { forgetPlaces, keepPlace, openAt, placeOf } = await import("./place");

const reply = { kind: "assistant", id: "r1", text: "Done", ts: "2026-11-19T10:00:00Z" } as never;

describe("reactions are kept", () => {
  beforeEach(() => useWords.getState().clear());

  it("the thread's store keeps a reaction for the session, and taking it back removes it", () => {
    const store = createThreadStore([], (turn, reaction) => keepReaction("s1", "h1", turn, reaction));
    store.getState().react("r1", "👍");
    expect(useWords.getState().runs.s1?.reacted).toEqual({ r1: "👍" });
    store.getState().react("r1", null);
    expect(useWords.getState().runs.s1?.reacted ?? {}).toEqual({});
  });

  it("a reply carries the reaction kept for it, and a reply without one carries none", () => {
    const [kept] = listItemsOf([reply], new Map(), 1_800_000_000_000, () => 1, { r1: "❤️" });
    expect(kept?.reaction).toBe("❤️");
    const [bare] = listItemsOf([reply], new Map(), 1_800_000_000_000, () => 1);
    expect(bare?.reaction).toBeUndefined();
  });

  it("a new reaction makes a new item for that row, so the row draws it", () => {
    const [first] = listItemsOf([reply], new Map(), 1_800_000_000_000, () => 1);
    const held = new Map([[first?.id ?? "", first as never]]);
    const [again] = listItemsOf([reply], held, 1_800_000_000_000, () => 1, { r1: "👍" });
    expect(again).not.toBe(first);
  });

  it("the thread builds its store with the keeper and hands the rows what is kept", () => {
    expect(view).toContain("keepReaction(sessionKey, now.hostId, turn, reaction)");
    expect(view).toContain("listItemsOf(thread.rows, held, Date.now(), atOf, reacted)");
  });
});

describe("a session's place is restored", () => {
  beforeEach(forgetPlaces);

  it("is the row the reader was at, found again once the list holds that row", () => {
    keepPlace("s1", "b5");
    expect(placeOf("s1")).toBe("b5");
    expect(openAt("s1", [{ id: "b9" }, { id: "b5" }])).toBe("b5");
    // a row not read yet is waited for, never guessed
    expect(openAt("s1", [{ id: "b9" }])).toBeUndefined();
  });

  it("is each session's own, and coming back to the foot keeps none", () => {
    keepPlace("s1", "b5");
    keepPlace("s2", "c1");
    expect(placeOf("s1")).toBe("b5");
    keepPlace("s1", null);
    expect(placeOf("s1")).toBeUndefined();
    expect(placeOf("s2")).toBe("c1");
  });

  it("the thread reports and restores it through the list", () => {
    expect(view).toContain("onPlace={onPlace}");
    expect(view).toContain("anchor={anchor}");
    expect(view).toContain("if (pinned) keepPlace(sessionKey, null);");
  });
});

describe("an unreadable session shows its notice", () => {
  it("a session the computer lists and does not read draws the notice and opens no stream", () => {
    expect(view).toContain("session?.readable === false");
    expect(view).toContain("useThread(unreadable ? undefined : watchKey");
    expect(view).toMatch(
      /const unreadableNow = session\.readable === false;[\s\S]*unreadableWords\(session, off\.has\(session\.hostId\), hostName, here\)[\s\S]*<Notice/,
    );
  });
});
