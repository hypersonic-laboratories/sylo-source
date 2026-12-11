import { describe, expect, it } from "vitest";

import { referenceLead } from "./reference";
import { quotedHead, whoseQuoteBefore, wordlessQuote } from "./reply";
import { REPLY_AT, REPLY_MAX, swipeTravel } from "./SwipeReply.web";

describe("the swipe's travel (1:1 to 56 pt, a band to 80 pt)", () => {
  it("follows the finger 1:1 up to where a reply is armed", () => {
    expect(swipeTravel(0)).toBe(0);
    expect(swipeTravel(30)).toBe(30);
    expect(swipeTravel(REPLY_AT)).toBe(REPLY_AT);
  });

  it("resists past it, and never goes farther than the cap", () => {
    expect(swipeTravel(REPLY_AT + 20)).toBeGreaterThan(REPLY_AT);
    expect(swipeTravel(REPLY_AT + 20)).toBeLessThan(REPLY_AT + 20);
    expect(swipeTravel(2000)).toBeLessThanOrEqual(REPLY_MAX);
    expect(swipeTravel(2000)).toBeGreaterThan(REPLY_MAX - 1);
  });

  it("is the same without the weight of a pull to the left", () => {
    expect(swipeTravel(-40)).toBe(0);
  });
});

describe("replying to a message with no words", () => {
  it("quotes a voice message, a picture or a file as what it is", () => {
    expect(wordlessQuote({ voice: { ms: 4000 } })).toBe("Voice message");
    expect(wordlessQuote({ attachments: [{ kind: "image" }] })).toBe("Photo");
    expect(wordlessQuote({ attachments: [{ kind: "file" }] })).toBe("File");
    expect(wordlessQuote({ attachments: [{ kind: "image" }, { kind: "image" }] })).toBe("2 photos");
    expect(wordlessQuote({ attachments: [{ kind: "image" }, { kind: "file" }] })).toBe("2 files");
    expect(wordlessQuote({})).toBe("");
  });

  it("is found as yours when a later reply quotes it", () => {
    const items = [
      { kind: "user", id: "a", text: "", voice: { ms: 4000 } },
      { kind: "assistant", id: "b", text: "Got it." },
      { kind: "user", id: "c", text: "> Voice message\n\nyes that one" },
    ];
    expect(whoseQuoteBefore("Voice message", items, "c")).toBe("you");
  });
});

describe("replying to your own message", () => {
  it("says so over the quote and in the composer", () => {
    expect(quotedHead("you", "Sylo", "you")).toBe("You replied to yourself");
    expect(quotedHead("you", "Sylo", "sylo")).toBe("You replied to Sylo");
    expect(referenceLead({ kind: "reply", who: "you" }, "Sylo")).toBe("Replying to yourself");
    expect(referenceLead({ kind: "reply", who: "sylo" }, "Sylo")).toBe("Replying to Sylo");
  });
});
