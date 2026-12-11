/**
 * A session's items keep the objects they had while they say the same (./items.ts `keepSame`): `itemsOf` rebuilds every item on every change, and the chat's rows
 * select by identity, so a rebuilt row that says the same is drawn again for nothing. These read the identity itself, over the real `itemsOf` and the stamps a
 * session keeps: the same rows twice are the same array and objects, one changed line is one new object, and a row that changed is never handed back as it was.
 */
import { describe, expect, it } from "vitest";

import type { AssistantItem, ChatItem } from "@/features/chat/store";

import { createStamps, itemsOf, keepSame } from "./items";
import type { ThreadRow } from "./model";

const talk = (count: number, last?: Partial<Extract<ThreadRow, { kind: "says" }>>): ThreadRow[] =>
  Array.from({ length: count }, (_, i): ThreadRow[] => [
    { kind: "you", key: `${i * 2}-u`, text: `question ${i}`, delivery: "sent", taken: true },
    { kind: "says", key: `${i * 2 + 1}-s`, text: `answer ${i}`, streaming: false, ...(i === count - 1 ? last : {}) },
  ]).flat();

/** What the thread does on each change: one set of stamps for the session, and the items it had last. */
function session() {
  const stamps = createStamps(Date.now, 0, 5);
  let kept: readonly ChatItem[] = [];
  return (rows: readonly ThreadRow[], over: { reacted?: Record<string, string> } = {}) => {
    const built = itemsOf(rows, { state: "waiting", stamps, scope: "k1" });
    const made = built.map((it) =>
      it.kind === "assistant" && over.reacted?.[it.id] !== undefined ? ({ ...it, reaction: over.reacted[it.id] } as ChatItem) : it,
    );
    kept = keepSame(kept, made);
    return kept as ChatItem[];
  };
}

describe("keepSame over a session's rebuilt items", () => {
  it("returns the same array, with the same objects, for the same rows built twice", () => {
    const draw = session();
    const first = draw(talk(40));
    const again = draw(talk(40));
    // rebuilt from nothing, equal in every field, and handed back as they were
    expect(again).toBe(first);
    expect(again.every((item, i) => item === first[i])).toBe(true);
  });

  it("keeps every object but the one a changed line made", () => {
    const draw = session();
    const first = draw(talk(40));
    const next = draw(talk(40, { text: "answer 39, and more" }));
    expect(next).not.toBe(first);
    expect(next).toHaveLength(first.length);
    const changed = next.filter((item, i) => item !== first[i]);
    expect(changed.map((item) => item.id)).toEqual(["79-s@k1"]);
    expect((changed[0] as AssistantItem).text).toBe("answer 39, and more");
  });

  it("a line that arrives adds its row, and only the row it closed is new besides", () => {
    const draw = session();
    const first = draw(talk(40));
    const next = draw([...talk(40), { kind: "you", key: "80-u", text: "one more", delivery: "sending" }]);
    expect(next).toHaveLength(first.length + 1);
    expect(next.slice(0, first.length).every((item, i) => item === first[i])).toBe(true);
    expect(next.at(-1)).toMatchObject({ kind: "user", text: "one more", delivery: "sending" });
  });

  it("a row that changed is a new object with its new content, in a long run of rows that did not", () => {
    const draw = session();
    const first = draw(talk(40));
    const next = draw(talk(40), { reacted: { "11-s@k1": "up" } });
    // the row and the row drawn under it (its gap and stamp read the row above), and no other
    expect(next.filter((item, i) => item !== first[i]).map((item) => item.id)).toEqual(["11-s@k1", "12-u@k1"]);
    expect((next[next.findIndex((it) => it.id === "11-s@k1")] as AssistantItem).reaction).toBe("up");
    // and the reaction taken back is a change again, never the old object handed over
    const back = draw(talk(40));
    expect(back.filter((item, i) => item !== next[i]).map((item) => item.id)).toEqual(["11-s@k1", "12-u@k1"]);
    expect((back[next.findIndex((it) => it.id === "11-s@k1")] as AssistantItem).reaction).toBeUndefined();
  });

  it("a row with another row above it than it had is a new object, for it is drawn under the row above", () => {
    const draw = session();
    const rows = talk(6);
    const first = draw(rows);
    // a line stands between two rows that were neighbours: the row under it is the same words, under another row
    const between: ThreadRow[] = [...rows.slice(0, 4), { kind: "note", key: "x-n", text: "Opened a link.", tone: "plain" }, ...rows.slice(4)];
    const next = draw(between);
    const moved = next.filter((item) => !first.includes(item)).map((item) => item.id);
    expect(moved).toContain("note:x-n@k1");
    expect(moved).toContain("4-u@k1");
    expect(moved).not.toContain("0-u@k1");
  });

  it("compares by value: an array or an object that is rebuilt equal is the same, one key more or fewer is not", () => {
    const base = { id: "a", list: [{ n: 1 }, { n: 2 }], deep: { x: { y: "z" } } };
    expect(keepSame([base], [{ id: "a", list: [{ n: 1 }, { n: 2 }], deep: { x: { y: "z" } } }])[0]).toBe(base);
    expect(keepSame([base], [{ id: "a", list: [{ n: 1 }, { n: 3 }], deep: { x: { y: "z" } } }])[0]).not.toBe(base);
    expect(keepSame([base], [{ id: "a", list: [{ n: 1 }], deep: { x: { y: "z" } } }])[0]).not.toBe(base);
    expect(keepSame([base], [{ id: "a", list: [{ n: 1 }, { n: 2 }], deep: { x: { y: "z", w: 1 } } } as typeof base])[0]).not.toBe(base);
    // a key that is undefined is not a key that is missing
    const bare: { id: string; v?: number } = { id: "b" };
    expect(keepSame([bare], [{ id: "b", v: undefined }])[0]).not.toBe(bare);
  });

  it("a row whose row above changed in value is drawn again, for its gap and its time stamp are read from that row; the rows further down are not", () => {
    const draw = session();
    const rows: ThreadRow[] = [
      { kind: "you", key: "0-u", text: "one", delivery: "sending" },
      { kind: "you", key: "1-u", text: "two", delivery: "sent", taken: true },
      { kind: "you", key: "2-u", text: "three", delivery: "sent", taken: true },
    ];
    const first = draw(rows);
    const failed = draw([{ ...rows[0], delivery: "failed" } as ThreadRow, rows[1], rows[2]]);
    expect(failed[0]).not.toBe(first[0]);
    // same id and same words, under a row that now says another thing
    expect(failed[1]).not.toBe(first[1]);
    expect(failed[2]).toBe(first[2]);
  });

  it("a change high in a long thread redraws two rows, never every row under it", () => {
    const draw = session();
    const first = draw(talk(200));
    const next = draw(talk(200), { reacted: { "1-s@k1": "up" } });
    expect(next.filter((item, i) => item !== first[i])).toHaveLength(2);
  });
});
