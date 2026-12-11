// What the page of an older message shows for each answer your Sylo can give.
import type { MessagesPageFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import { AROUND_EACH_SIDE, aroundRequest, canRetry, pageFrom, pageWords, stateWords } from "./open-message-page";

const person = (seq: number, text: string) => ({ seq, at: 1000 + seq, from: "person" as const, text, clientMessageId: `c-${seq}` });
const page = (over: Partial<MessagesPageFrame>): MessagesPageFrame => ({
  type: "messages_page",
  requestId: "r",
  messages: [person(2, "a"), person(3, "b")],
  found: true,
  moreBefore: false,
  moreAfter: true,
  ...over,
});
const answered = (over: Partial<MessagesPageFrame> = {}) => ({
  kind: "messages_around" as const,
  requestId: "r",
  outcome: "answered" as const,
  page: page(over),
});
const refused = (code: string) => ({ kind: "messages_around" as const, requestId: "r", outcome: "refused" as const, code });

describe("the request", () => {
  it("asks for the most each side of the message, and names a side chat only for one", () => {
    expect(aroundRequest({ seq: 3 })).toEqual({ seq: 3, before: AROUND_EACH_SIDE, after: AROUND_EACH_SIDE });
    expect(aroundRequest({ seq: 3, thread: "side-1", quote: "never sent" })).toEqual({ seq: 3, thread: "side-1", before: 20, after: 20 });
    // a read of the one message alone asks for no neighbours
    expect(aroundRequest({ seq: 3 }, 0)).toEqual({ seq: 3, before: 0, after: 0 });
  });
});

describe("the page's state", () => {
  it("shows the messages around the one opened", () => {
    expect(pageFrom(answered(), 3)).toEqual({ kind: "page", messages: [person(2, "a"), person(3, "b")], seq: 3, found: true });
  });

  it("shows what is around a message that can't be opened yet, saying so", () => {
    const state = pageFrom(answered({ found: false }), 4);
    expect(state).toMatchObject({ kind: "page", found: false });
  });

  it("says a message is gone for the code gone, and for a page with nothing in it", () => {
    expect(pageFrom(refused("gone"), 3)).toEqual({ kind: "gone" });
    expect(pageFrom(answered({ messages: [], found: false, moreAfter: false }), 3)).toEqual({ kind: "gone" });
  });

  it("asks again later for busy, no keys, a wait that ran out, and any code it doesn't know", () => {
    for (const code of ["busy", "no_keys", "timeout", "somethingNew"]) expect(pageFrom(refused(code), 3)).toEqual({ kind: "later" });
  });

  it("says offline and unsupported as they are", () => {
    expect(pageFrom({ kind: "messages_around", requestId: "r", outcome: "offline" }, 3)).toEqual({ kind: "offline" });
    expect(pageFrom({ kind: "messages_around", requestId: "r", outcome: "unsupported" }, 3)).toEqual({ kind: "unsupported" });
  });
});

describe("the words for a state", () => {
  it("says each plainly", () => {
    expect(stateWords({ kind: "offline" })).toBe("Can’t open it right now. You’re offline.");
    expect(stateWords({ kind: "gone" })).toBe("That message isn’t here anymore.");
    expect(stateWords({ kind: "unsupported" })).toBe(pageWords().unsupported);
    expect(stateWords({ kind: "later" })).toBe(pageWords().later);
    expect(stateWords({ kind: "loading" })).toBe(pageWords().loading);
  });

  it("says nothing over a page of messages", () => {
    expect(stateWords({ kind: "page", messages: [], seq: 3, found: true })).toBeNull();
  });

  it("offers Try again where asking again could help, and not where the message is gone or can't be read here", () => {
    expect(canRetry({ kind: "offline" })).toBe(true);
    expect(canRetry({ kind: "later" })).toBe(true);
    expect(canRetry({ kind: "gone" })).toBe(false);
    expect(canRetry({ kind: "unsupported" })).toBe(false);
    expect(canRetry({ kind: "loading" })).toBe(false);
  });
});
