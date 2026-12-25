// A reply to the words selected in a message quotes the middle of it, so what is drawn over the bubble goes by the message's id: whose it is, and that it was
// deleted. The words alone name no message, or name another that opens with them.
import { describe, expect, it } from "vitest";

import { quoteGone, replyTargetGone } from "./deleted-quote";
import { type RepliedRow, whoseAnswered } from "./replied";

const mine = (id: string, text: string, replyToId?: string): RepliedRow => ({
  kind: "user",
  id: `p:${id}`,
  text,
  ...(replyToId === undefined ? null : { replyToId }),
});
const sylos = (id: string, text: string): RepliedRow => ({ kind: "assistant", id: `row-${id}`, serverId: `s:${id}`, text });

describe("whose words a reply to a selection answers", () => {
  const items = [sylos("m-1", "Booked for 8, by the window."), mine("c-1", "By the window is best"), mine("c-2", "> by the window\n\nno, the garden", "m-1")];

  it("is the message it names, not a later one that opens with those words", () => {
    expect(whoseAnswered("by the window", items, "p:c-2")).toBe("sylo");
    expect(whoseAnswered("window", [...items, mine("c-3", "> window\n\nor not", "c-1")], "p:c-3")).toBe("you");
  });

  it("is no message in view when the one it names is not held, and still found by its words when it names none", () => {
    expect(whoseAnswered("by the window", items.slice(1), "p:c-2")).toBeNull();
    expect(whoseAnswered("by the window", [...items, mine("c-3", "> by the window\n\nyes")], "p:c-3")).toBe("you");
    expect(whoseAnswered("By the window is best", [...items, sylos("m-2", "> By the window is best\n\nDone.")], "row-m-2")).toBe("you");
  });
});

describe("a quoted part of a message that was deleted", () => {
  it("is gone by the message's id, where its words are not the message's whole", () => {
    const deleted = [{ id: "m-1", words: "Booked for 8, by the window." }];
    expect(quoteGone("by the window", null, deleted)).toBe(false);
    expect(replyTargetGone({ messageId: "m-1", quote: "by the window" }, deleted)).toBe(true);
  });
});
