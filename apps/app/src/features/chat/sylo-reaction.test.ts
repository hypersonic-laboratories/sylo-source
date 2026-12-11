import { describe, expect, test } from "vitest";

import { sampleReaction, syloReacted, yourBubbleLabel } from "./sylo-reaction";

describe("your Sylo's reaction in words", () => {
  test("says who reacted, by the name you gave your Sylo, and with what", () => {
    expect(syloReacted("Sylo", "❤️")).toBe("Sylo reacted ❤️");
    expect(syloReacted("Bramble", "👍")).toBe("Bramble reacted 👍");
  });

  test("your bubble's label ends with it, after your words and after a full stop of their own or one it adds", () => {
    expect(yourBubbleLabel({ name: "Sylo", body: "ok thanks", reaction: "❤️" })).toBe("You: ok thanks. Sylo reacted ❤️");
    expect(yourBubbleLabel({ name: "Bramble", body: "Thanks, that’s perfect.", reaction: "❤️" })).toBe("You: Thanks, that’s perfect. Bramble reacted ❤️");
    expect(yourBubbleLabel({ name: "Sylo", body: "We got the flat!", reaction: "🎉" })).toBe("You: We got the flat! Sylo reacted 🎉");
  });

  test("a message about a routine says so, not that it replied to your Sylo", () => {
    expect(yourBubbleLabel({ name: "Sylo", body: "Edit this routine: Tuesdays", quote: "About this routine: Weekly review" })).toBe(
      "You, about this routine “Weekly review”: Edit this routine: Tuesdays",
    );
  });

  test("a message about a Hub item says its name and nothing of its kind or id, also one an earlier client sent with them", () => {
    const words = "Audit Book a table for me";
    for (const quote of ["About this hub item: Book a table", "About this hub item: Book a table (skill: book-a-table)"]) {
      expect(yourBubbleLabel({ name: "Sylo", body: words, quote })).toBe("You, about this hub item “Book a table”: Audit Book a table for me");
    }
  });

  test("a bubble your Sylo hasn't reacted to reads as it did, a reply and one not sent too", () => {
    expect(yourBubbleLabel({ name: "Sylo", body: "ok thanks" })).toBe("You: ok thanks");
    expect(yourBubbleLabel({ name: "Sylo", body: "The second one", quote: "Two places have room." })).toBe(
      "You, replying to Sylo “Two places have room.”: The second one",
    );
    expect(yourBubbleLabel({ name: "Sylo", body: "ok thanks", notSent: true })).toBe("You: ok thanks. Not sent");
    expect(yourBubbleLabel({ name: "Sylo", body: "The second one", quote: "Two places have room.", reaction: "👍" })).toBe(
      "You, replying to Sylo “Two places have room.”: The second one. Sylo reacted 👍",
    );
  });

  test("names no kind of software: the words are your Sylo's name and an emoji", () => {
    expect(yourBubbleLabel({ name: "Sylo", body: "ok", reaction: "👍" })).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?)\b/i);
  });
});

describe("the sample chat's Sylo", () => {
  test("answers a short thanks, a laugh or an ok with a reaction in place of words", () => {
    expect(sampleReaction("thanks")).toBe("❤️");
    expect(sampleReaction("Thanks, that’s perfect.")).toBe("❤️");
    expect(sampleReaction("  ok thanks!  ")).toBe("❤️");
    expect(sampleReaction("Thank you so much")).toBe("❤️");
    expect(sampleReaction("haha")).toBe("😂");
    expect(sampleReaction("lol nice one")).toBe("😂");
    expect(sampleReaction("ok")).toBe("👍");
    expect(sampleReaction("Sounds good.")).toBe("👍");
  });

  test("answers anything that asks, or says more than a few words, in words", () => {
    expect(sampleReaction("Thanks, can you also book the hotel")).toBeNull();
    expect(sampleReaction("thanks?")).toBeNull();
    expect(sampleReaction("Find me a flight to Lisbon")).toBeNull();
    expect(sampleReaction("okay then book it")).toBeNull();
    expect(sampleReaction("hi")).toBeNull();
    expect(sampleReaction("")).toBeNull();
  });
});
