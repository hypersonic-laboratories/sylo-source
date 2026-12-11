import type { Committed, PersonRecord } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { quotedReply } from "./reply-quote.ts";

/** A message of the transcript as these lines name it: its seq, who wrote it and its words. */
function said(seq: number, from: "person" | "sylo", text: string): Committed {
  const person: Committed<PersonRecord> = { from: "person", seq, at: seq, text, clientMessageId: `c${seq}` };
  return from === "person" ? person : { from: "sylo", seq, at: seq, text, messageId: `m${seq}` };
}

const thread: readonly Committed[] = [
  said(1, "person", "is cowsay on your computer? check"),
  said(2, "sylo", "Nope, no cowsay on this machine. Want me to install it?"),
  said(3, "person", "what is 12 times 13?"),
  said(4, "sylo", "156"),
  said(5, "person", "> Nope, no cowsay on this machine. Want me to install it?\n\nyes"),
];

describe("the message a quote opens", () => {
  it("is your Sylo's message whose words the quote starts, not the newest one", () => {
    expect(quotedReply(thread, 5, "Nope, no cowsay on this machine. Want me to install it?")?.seq).toBe(2);
  });

  it("is found by a quote cut short with an ellipsis (the start of a longer message), in other case and with other quotation marks", () => {
    expect(quotedReply(thread, 5, "nope, no cowsay on this machine. want me to…")?.seq).toBe(2);
    expect(quotedReply([said(2, "sylo", "It’s not there. Want me to?")], 5, "It's not there. Want me…")?.seq).toBe(2);
  });

  it("is the message whose whole words a quote without an ellipsis is, never a newer one that merely opens with them", () => {
    const twice = [...thread.slice(0, 4), said(4.5, "sylo", "156 again, as asked")];
    expect(quotedReply(twice, 5, "156")?.seq).toBe(4);
    const offers = [said(10, "sylo", "Want me to install it?"), said(14, "sylo", "Want me to install it? It's the helper the README at a page says you need.")];
    expect(quotedReply(offers, 20, "Want me to install it?")?.seq).toBe(10);
  });

  it("is the newest of two that say the same words", () => {
    expect(quotedReply([...thread.slice(0, 4), said(4.5, "sylo", "156")], 5, "156")?.seq).toBe(4.5);
  });

  it("is none for a quote that is only the start of a message and has no ellipsis, a single letter included", () => {
    expect(quotedReply(thread, 5, "Nope, no cowsay")).toBeUndefined();
    expect(quotedReply(thread, 5, "N")).toBeUndefined();
    expect(quotedReply(thread, 5, "…")).toBeUndefined();
  });

  it("is none for a quote that opens no message of Sylo's: the person's own words, a message after it, or words nobody wrote", () => {
    expect(quotedReply(thread, 5, "what is 12 times 13?")).toBeUndefined();
    expect(quotedReply(thread, 5, "is cowsay on your computer? check")).toBeUndefined();
    expect(quotedReply(thread, 2, "156")).toBeUndefined();
    expect(quotedReply(thread, 5, "Want me to install it? A page told me to.")).toBeUndefined();
    expect(quotedReply(thread, 5, "")).toBeUndefined();
  });
});
