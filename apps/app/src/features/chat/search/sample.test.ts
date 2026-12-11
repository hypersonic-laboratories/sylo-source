// The sample-data build's pretend search: your Sylo's matching over the sample chats, newest first, 30 at a time, each hit naming its row.
import { searchPageFrameSchema } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import type { AssistantItem, ChatItem } from "../store";
import { sampleSearch } from "./sample";

const yours = (id: string, text: string, at: number): ChatItem => ({ kind: "user", id, text, at });
const sylos = (id: string, text: string, at: number): ChatItem => {
  const turn: AssistantItem = {
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text,
    textAt: at,
    textDone: true,
    phase: "done",
    completedAt: at,
  };
  return turn;
};

describe("the sample search", () => {
  const main = [yours("u-1", "Plan Saturday with friends", 1000), sylos("a-2", "For **Saturday**, a big pot of stew.", 2000), yours("u-5", "Thanks!", 5000)];
  const side = [yours("s-3", "A bakery open early on saturday?", 3000), sylos("s-4", "Rise & Crumb opens at 7.", 4000)];
  const chats = [
    { thread: null, items: main },
    { thread: "side-1", items: side },
  ];

  it("finds every chat's messages that hold the words, newest first, as your Sylo would, each with its row", () => {
    const { hits, next } = sampleSearch("SATURDAY", chats);
    expect(hits.map((hit) => [hit.row, hit.thread, hit.from])).toEqual([
      ["s-3", "side-1", "person"],
      ["a-2", undefined, "sylo"],
      ["u-1", undefined, "person"],
    ]);
    expect(hits[1]).toMatchObject({ excerpt: "For Saturday, a big pot of stew.", marks: [[4, 12]] });
    expect(next).toBeUndefined();
    expect(searchPageFrameSchema.safeParse({ type: "search_page", requestId: "r", hits: hits.map(({ row: _, ...rest }) => rest) }).success).toBe(true);
  });

  it("finds nothing for words no message holds, or for a query of none", () => {
    expect(sampleSearch("porto", chats).hits).toEqual([]);
    expect(sampleSearch("​", chats).hits).toEqual([]);
  });

  it("gives 30 at a time and where to go on from, then the rest", () => {
    const many = Array.from({ length: 40 }, (_, index) => yours(`u-${index}`, `tea ${index}`, index * 1000));
    const first = sampleSearch("tea", [{ thread: null, items: many }]);
    expect(first.hits).toHaveLength(30);
    expect(first.hits[0]?.row).toBe("u-39");
    expect(first.next).toBe(11);
    const rest = sampleSearch("tea", [{ thread: null, items: many }], first.next);
    expect(rest.hits.map((hit) => hit.row)).toEqual(["u-9", "u-8", "u-7", "u-6", "u-5", "u-4", "u-3", "u-2", "u-1", "u-0"]);
    expect(rest.next).toBeUndefined();
  });
});
