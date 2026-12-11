import { beforeEach, describe, expect, it } from "vitest";

import { DELETED_QUOTE, deletedHead, mergeDeleted, quoteGone, rememberedWords, replyTargetGone, useDeletedMessages } from "./deleted-quote";
import { quoteOf } from "./reply";

const long = "I found 4 flights to Lisbon. ".repeat(12).trim();

describe("a quote of a deleted message", () => {
  it("is gone when its words are those of a deleted message and no message in view has them", () => {
    expect(quoteGone("Two near you.", null, [{ words: "Two near you." }])).toBe(true);
    expect(quoteGone("Two near you.", null, [{ id: "m-2", words: "**Two** near you." }])).toBe(true);
    expect(DELETED_QUOTE()).toBe("Deleted message");
  });

  it("is gone for a long message quoted cut at its word, as a reply writes it", () => {
    expect(quoteGone(quoteOf(long), null, [{ words: long }])).toBe(true);
  });

  it("stays while a message in view still has the words (two the same, one deleted)", () => {
    expect(quoteGone("Thanks", "you", [{ words: "Thanks" }])).toBe(false);
  });

  it("is not a quote of a longer deleted message that merely starts the same way", () => {
    expect(quoteGone("Ok", null, [{ words: "Ok, see you then" }])).toBe(false);
    expect(quoteGone("", null, [{ words: "" }])).toBe(false);
    expect(quoteGone("Two near you.", null, [])).toBe(false);
  });

  it("says only who replied above it, never whose message it answered", () => {
    expect(deletedHead("you", "Mo")).toBe("You replied");
    expect(deletedHead("sylo", "Mo")).toBe("Mo replied");
  });
});

describe("the hook for a reply that carries the id of its target", () => {
  const deleted = [{ id: "m-2", words: "Two near you." }];
  it("is gone when the id is among the deleted, whatever the quote says", () => {
    expect(replyTargetGone({ messageId: "m-2", quote: "something else" }, deleted)).toBe(true);
    expect(replyTargetGone({ messageId: "m-9", quote: "Two near you." }, deleted)).toBe(false);
  });
  it("falls back to the quote's words for a reply with no id", () => {
    expect(replyTargetGone({ quote: "Two near you." }, deleted)).toBe(true);
    expect(replyTargetGone({ quote: "Two near you." }, deleted, "sylo")).toBe(false);
  });
});

describe("what is remembered", () => {
  it("is the words, or what a message with none was", () => {
    expect(rememberedWords({ text: "Hello" })).toEqual({ words: "Hello" });
    expect(rememberedWords({ text: "  ", quoteAs: "Voice message" })).toEqual({ words: "Voice message" });
  });

  it("counts a message once when both the connection and this device know of it, keeping the connection's id", () => {
    expect(mergeDeleted([{ id: "m-2", words: "A" }], [{ words: "A" }, { words: "B" }])).toEqual([{ id: "m-2", words: "A" }, { words: "B" }]);
  });

  beforeEach(() => useDeletedMessages.setState({ list: [], heard: [], local: [] }));

  it("is kept by the store: what was confirmed here shows at once, what the connection reports takes its place", () => {
    const store = useDeletedMessages.getState();
    store.remember({ words: "A" });
    expect(useDeletedMessages.getState().list).toEqual([{ words: "A" }]);
    useDeletedMessages.getState().hear([{ id: "m-1", words: "A" }]);
    expect(useDeletedMessages.getState().list).toEqual([{ id: "m-1", words: "A" }]);
  });
});
