/** Mentions: what "@" offers, what a pick writes, whom a message names when it goes, and where its words are highlighted. */
import { describe, expect, it } from "vitest";

import { mentionQuery, mentionSpans, mentionsIn, pickable, withMention } from "./mentions";

describe("typing @", () => {
  it("is a query only at the end of the words, after a space or at the start", () => {
    expect(mentionQuery("@")).toBe("");
    expect(mentionQuery("hi @ki")).toBe("ki");
    expect(mentionQuery("mail@ki")).toBeUndefined();
    expect(mentionQuery("hi @kim there")).toBeUndefined();
    expect(mentionQuery("hello")).toBeUndefined();
  });

  it("turns the query into the pick's name, with a space after it", () => {
    expect(withMention("hi @ki", "Kim")).toBe("hi @Kim ");
    expect(withMention("@", "Jo")).toBe("@Jo ");
  });

  it("offers the members any of whose names' words begin with what was typed, case and accents aside", () => {
    const members = [{ name: "Kim Ortega" }, { name: "Jo Tan" }, { name: "Élodie" }, { name: undefined }];
    expect(pickable(members, "").length).toBe(4);
    expect(pickable(members, "or")).toEqual([{ name: "Kim Ortega" }]);
    expect(pickable(members, "elo")).toEqual([{ name: "Élodie" }]);
  });
});

describe("whom a message mentions", () => {
  const picked = [
    { account: "kim", token: "Kim" },
    { account: "jo", token: "Jo" },
  ];

  it("is each pick whose @name is still in the words, whole, once", () => {
    expect(mentionsIn("@Kim and @Jo, come", picked)).toEqual(["kim", "jo"]);
    expect(mentionsIn("@Kim @Kim", picked)).toEqual(["kim"]);
    // taken out of the words, or run into another word: not mentioned
    expect(mentionsIn("@Kimberly come", picked)).toEqual([]);
    expect(mentionsIn("Kim, come", picked)).toEqual([]);
  });
});

describe("the highlight", () => {
  it("is the longest name that fits after each @, or the word after it", () => {
    expect(mentionSpans("Hi @Kim Ortega!", ["Kim", "Kim Ortega"], true)).toEqual([
      { text: "Hi ", isMention: false },
      { text: "@Kim Ortega", isMention: true },
      { text: "!", isMention: false },
    ]);
    expect(mentionSpans("@Kimmy hi", ["Kim"], true)).toEqual([
      { text: "@Kimmy", isMention: true },
      { text: " hi", isMention: false },
    ]);
  });

  it("is nothing in a message that mentions nobody, and never in an address", () => {
    expect(mentionSpans("@Kim hi", ["Kim"], false)).toEqual([{ text: "@Kim hi", isMention: false }]);
    expect(mentionSpans("mail kim@example.com", ["Kim"], true)).toEqual([{ text: "mail kim@example.com", isMention: false }]);
  });
});
