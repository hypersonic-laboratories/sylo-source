import { describe, expect, it } from "vitest";
import { chatTotals, rowFacts } from "./row-facts";
import { endsRun, rowOver, STAMP_GAP } from "./stamps";
import type { AssistantItem, ChatItem, UserItem } from "./store";

const NOW = Date.UTC(2026, 9, 19, 14, 0);

const you = (id: string, at: number, more: Partial<UserItem> = {}): ChatItem => ({ kind: "user", id, text: "Hi", at, ...more });
const sylo = (id: string, at: number, more: Partial<AssistantItem> = {}): ChatItem => ({
  kind: "assistant",
  id,
  trigger: "message",
  startedAt: at,
  firstEventAt: at,
  steps: [],
  text: "Hello",
  textAt: at,
  textDone: true,
  phase: "done",
  completedAt: at,
  ...more,
});

/** A chat with every kind of neighbour: runs, a time between, Not sent, a quote, the dots, a question, an answer. */
function chat(): ChatItem[] {
  const asked = { request: { kind: "choice", id: "c1", question: "Which?", options: [], multi: false }, at: NOW } as NonNullable<
    AssistantItem["requests"]
  >[number];
  return [
    you("u1", NOW),
    you("u2", NOW + 1000),
    sylo("s1", NOW + 2000),
    sylo("s2", NOW + 3000, { requests: [asked] }),
    sylo("s3", NOW + 4000, { trigger: "answer" }),
    you("u3", NOW + STAMP_GAP + 4000, { delivery: "not_sent" }),
    you("u4", NOW + STAMP_GAP + 5000),
    you("u5", NOW + STAMP_GAP + 6000, { text: "> Hello\n\nWhich one?" }),
    sylo("s4", NOW + STAMP_GAP + 7000),
    sylo("w", NOW + STAMP_GAP + 8000, { text: "", textDone: false, phase: "waiting" }),
  ];
}

describe("each row's facts about its neighbours", () => {
  it("say what endsRun, rowOver and the end of the chat say, for every row", () => {
    const items = chat();
    for (const [at, item] of items.entries()) {
      expect(rowFacts(items, item.id), item.id).toEqual({
        item,
        tail: endsRun(items, item.id),
        over: rowOver(items, item.id),
        isLast: at === items.length - 1,
      });
    }
  });

  it("say a row that isn't there ends no run, has nothing over it and isn't the end", () => {
    expect(rowFacts(chat(), "u9")).toEqual({ item: undefined, tail: true, over: null, isLast: false });
    expect(rowFacts([], "u9")).toEqual({ item: undefined, tail: true, over: null, isLast: false });
  });

  it("are worked out once for a list, whichever rows ask, and again for the next list", () => {
    const items = chat();
    const facts = rowFacts(items, "w");
    expect(rowFacts(items, "w")).toBe(facts);
    const next = [...items, sylo("s5", NOW + STAMP_GAP + 9000)];
    expect(rowFacts(next, "w")).not.toBe(facts);
    expect(rowFacts(next, "w")?.tail).toBe(false);
    expect(rowFacts(next, "w")?.isLast).toBe(false);
    expect(rowFacts(next, "s5")?.isLast).toBe(true);
    expect(chatTotals(next)).toBe(chatTotals(next));
  });

  it("count the rows the screen counts: your messages, your Sylo's turns, and the turns that answer a card", () => {
    expect(chatTotals(chat())).toEqual({ users: 5, turns: 5, answers: 1 });
    expect(chatTotals([])).toEqual({ users: 0, turns: 0, answers: 0 });
  });

  it("find a row far up the list as they find one at its end", () => {
    const long: ChatItem[] = Array.from({ length: 300 }, (_, i) => (i % 2 === 0 ? you(`u${i}`, NOW + i * 1000) : sylo(`s${i}`, NOW + i * 1000)));
    for (const id of ["u0", "s1", "u150", "s299"]) {
      expect(rowFacts(long, id)).toEqual({
        item: long.find((it) => it.id === id),
        tail: endsRun(long, id),
        over: rowOver(long, id),
        isLast: id === "s299",
      });
    }
    expect(rowFacts(long, "u9")).toEqual({ item: undefined, tail: true, over: null, isLast: false });
  });
});
