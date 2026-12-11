import { describe, expect, it } from "vitest";
import { alreadyNoted, asksToKeep, heldBy, type Said, wordsOf } from "./renote.ts";

const EARLIER = ["You should know I work at Acme Robotics.", "Big news: I left Acme Robotics and started at Lumen this week."];
const SAID_AGAIN = "You left Acme Robotics and started at Lumen this week.";
const MAYA: Said = { answered: ["My sister Maya lives in Porto."], context: [], earlier: EARLIER };

describe("the words of a note", () => {
  it("fold case, endings and little words, and keep a figure", () => {
    expect([...wordsOf("You worked at Acme Robotics until 2026.")].sort()).toEqual(["2026", "acme", "robo", "unti", "work"]);
    expect(wordsOf("Works")).toEqual(wordsOf("work"));
  });
});

describe("notes that already say a note", () => {
  it("hold it when one says exactly this: the same words in the same order, filler aside", () => {
    expect(heldBy("You work at Lumen now.", ["You work at Lumen."])).toEqual(["You work at Lumen."]);
    expect(heldBy(SAID_AGAIN, [SAID_AGAIN])).toEqual([SAID_AGAIN]);
    expect(heldBy("Maya lives in Porto, with Leo.", ["Maya lives in Porto with Leo!"])).toEqual(["Maya lives in Porto with Leo!"]);
  });

  it("hold nothing of a note that is a part of theirs, or says the same words in another order", () => {
    expect(heldBy("Maya lives in Porto, with Leo.", ["Maya lives in Porto, with Leo, in a flat by the river."])).toBeUndefined();
    expect(heldBy("Leo is allergic to peanuts.", ["Leo might be allergic to peanuts."])).toBeUndefined();
    expect(heldBy("You work at Lumen Labs.", ["You want to work at Lumen Labs."])).toBeUndefined();
    expect(heldBy("Maya moved from Porto to Berlin.", ["Maya moved from Berlin to Porto in 2020."])).toBeUndefined();
    expect(heldBy("Maya moved from Porto to Berlin.", ["Maya moved from Berlin to Porto."])).toBeUndefined();
    expect(heldBy("Anna reports to Tom at Lumen.", ["Tom reports to Anna at Lumen."])).toBeUndefined();
  });

  it("hold nothing of a note built from the words of several notes: that is a new fact", () => {
    const joined: [string, string[]][] = [
      ["Maya lives in Berlin.", ["Maya lives in Porto.", "Leo lives in Berlin."]],
      ["Leo's birthday is March 3.", ["Maya's birthday is March 3.", "Leo's birthday is in May."]],
      ["Your sister Maya is a doctor.", ["Your sister Maya lives in Porto.", "Your sister Anna is a doctor."]],
      ["Leo is allergic to cats.", ["Leo is allergic to peanuts.", "Maya is allergic to cats."]],
      ["Tom is your boss at Lumen.", ["Tom is your colleague at Lumen.", "Anna is your boss at Lumen."]],
      [
        "You left Acme Robotics and started at Lumen in October 2026.",
        ["You used to work at Acme Robotics; you left in October 2026.", "You work at Lumen; you started there in October 2026."],
      ],
    ];
    for (const [added, kept] of joined) {
      expect(heldBy(added, kept), added).toBeUndefined();
    }
  });

  it("hold nothing when the new note adds a word, the opposite, an earlier time, a different name or a figure", () => {
    const cases: [string, string][] = [
      ["Leo has no peanut allergy.", "Leo has a peanut allergy."],
      ["Leo doesn't have a peanut allergy.", "Leo has a peanut allergy."],
      ["Your sister Maya no longer lives in Porto.", "Your sister Maya lives in Porto."],
      ["You worked at Acme Robotics.", "You work at Acme Robotics."],
      ["Daniel is your ex-husband since March.", "Daniel is your husband since March."],
      ["Marianne runs the design team.", "Maria runs the design team."],
      ["Your sister Maya moved to Porto in 2026.", "Your sister Maya moved to Porto."],
      ["Your late husband Daniel loved jazz records.", "Your husband Daniel loved jazz records."],
      ["Your future husband Daniel works at Lumen.", "Your husband Daniel works at Lumen."],
      ["Tom, your brother-in-law, lives in Busan.", "Tom, your brother, lives in Busan."],
      ["You want to work at Lumen Labs.", "You work at Lumen Labs."],
      ["Your sister Maya almost moved to Porto.", "Your sister Maya moved to Porto."],
      ["Leo is hardly allergic to peanuts.", "Leo is allergic to peanuts."],
      ["Leo is mildly allergic to peanuts.", "Leo is allergic to peanuts."],
    ];
    for (const [added, kept] of cases) {
      expect(heldBy(added, [kept]), added).toBeUndefined();
    }
    // Words from other notes that only look alike: the new note's "from" and "with" are in no note.
    expect(heldBy("Maya moved from Porto to Berlin with Leo.", ["Leo moved to Berlin.", "Maya lives in Porto."])).toBeUndefined();
  });

  it("are not held to a note that the new note turns over: the kept note says 'late' or 'no' and the new one does not", () => {
    expect(heldBy("Daniel is your husband.", ["Daniel is your late husband."])).toBeUndefined();
    expect(heldBy("Leo has a peanut allergy.", ["Leo has no peanut allergy."])).toBeUndefined();
    expect(heldBy("Leo has a peanut allergy today.", ["Leo has a peanut allergy today", "Leo has no peanut allergy"])).toEqual([
      "Leo has a peanut allergy today",
    ]);
  });
});

describe("the history noted again", () => {
  it("is refused when a note says the same and one earlier message said it, naming that note", () => {
    expect(alreadyNoted(MAYA, SAID_AGAIN, [SAID_AGAIN])).toEqual([SAID_AGAIN]);
    expect(alreadyNoted(MAYA, "You left Acme Robotics and started at Lumen this week now.", ["Gate code 4521", SAID_AGAIN])).toEqual([SAID_AGAIN]);
    // A change is judged on what it adds, against the other notes.
    const edited = alreadyNoted(MAYA, SAID_AGAIN, [SAID_AGAIN], "You worked at Acme Robotics.");
    expect(edited).toEqual([SAID_AGAIN]);
  });

  it("is never refused when no note says it: the check is made on the store, not assumed from a sweep that may not have run", () => {
    expect(alreadyNoted(MAYA, SAID_AGAIN, [])).toBeUndefined();
    expect(alreadyNoted(MAYA, SAID_AGAIN, ["Maya lives in Porto.", "You like soju."])).toBeUndefined();
    // Two notes that hold parts of it do not say it.
    expect(
      alreadyNoted(MAYA, "You left Acme Robotics and now work at Lumen.", ["You worked at Acme Robotics until October 2026.", "You work at Lumen."]),
    ).toBeUndefined();
  });

  it("is never refused when the note it resembles says something else: the opposite, another time, a name, a figure", () => {
    const said: Said = {
      answered: ["what should I cook for dinner tonight"],
      context: [],
      earlier: ["Leo has a peanut allergy.", "Your sister Maya lives in Porto.", "I work at Acme Robotics."],
    };
    for (const [note, held] of [
      ["Leo has no peanut allergy.", "Leo has a peanut allergy."],
      ["Your sister Maya no longer lives in Porto.", "Your sister Maya lives in Porto."],
      ["You worked at Acme Robotics.", "You work at Acme Robotics."],
      ["Your sister Maya moved to Porto in 2026.", "Your sister Maya lives in Porto."],
    ] as const) {
      expect(alreadyNoted(said, note, [held]), note).toBeUndefined();
    }
  });

  it("is never refused for a short answer to Sylo's own question: the question it answers is part of the turn", () => {
    const said: Said = {
      answered: ["Tuesdays, after work"],
      context: ["When are your piano lessons?"],
      earlier: ["I started piano lessons last month.", "I like jazz."],
    };
    const kept = ["You started piano lessons last month."];
    expect(alreadyNoted(said, "You have piano lessons on Tuesdays, after work.", kept)).toBeUndefined();
    expect(alreadyNoted(said, "You started piano lessons last month, on Tuesdays after work.", kept)).toBeUndefined();
    expect(alreadyNoted(said, "You started piano lessons last month.", kept)).toBeUndefined();
    // And with a yes to Sylo's offer: the offer's words are the turn's own.
    const offered: Said = { answered: ["yes please"], context: ["Want me to note that you work at Lumen now?"], earlier: EARLIER };
    expect(alreadyNoted(offered, "You started at Lumen this week.", ["You started at Lumen this week."])).toBeUndefined();
  });

  it("is never refused for a request to remember or save, in English, Korean or Japanese, though a note says the same", () => {
    const requests = [
      "Please save that.",
      "Remember what I told you about my job.",
      "Don't forget I work at Lumen.",
      "Can you note that down?",
      "note what I told you about Maya",
      "add the Porto thing to my notes",
      "keep track of what I said",
      "you forgot what I said about Maya",
      "did you get that down?",
      "내가 말한 거 기억해줘",
      "그거 노트에 넣어줘",
      "그거 저장해 주세요",
      "覚えておいて",
      "记住这个",
      "apunta lo que te dije",
    ];
    for (const request of requests) {
      expect(asksToKeep({ ...MAYA, answered: [request] }), request).toBe(true);
      expect(alreadyNoted({ ...MAYA, answered: [request] }, SAID_AGAIN, [SAID_AGAIN]), request).toBeUndefined();
    }
  });

  it("is never refused for a correction, or for a reply pointing back at a message", () => {
    const earlier = ["I live in Porto with my sister Maya and her husband Tom."];
    const note = "You live in Porto with your sister Maya and her husband Tom.";
    const kept = [note];
    const was = "You live in Lisbon with your sister Maya and her husband Tom.";
    for (const answered of ["Wrong city, fix it please.", "Actually it is not Lisbon but Porto.", "그건 틀렸어요, 고쳐 주세요", "それは間違いです"]) {
      expect(alreadyNoted({ answered: [answered], context: [], earlier }, note, kept, was), answered).toBeUndefined();
    }
    const reply: Said = { answered: ["that one, yes"], context: ["You live in Porto with Maya"], earlier, replying: true };
    expect(alreadyNoted(reply, note, kept)).toBeUndefined();
  });

  it("needs the words to come almost entirely from one earlier message: a third of them, or many messages together, is not enough", () => {
    const many: Said = {
      answered: ["I enjoy hiking on weekends."],
      context: [],
      earlier: ["I have a dog called Rex.", "I live in Porto.", "I work at Lumen as a designer."],
    };
    const joined = "You have a dog called Rex, live in Porto and work at Lumen as a designer.";
    expect(alreadyNoted(many, joined, [joined])).toBeUndefined();
    // The same words in the messages of one: refused.
    expect(alreadyNoted({ ...many, earlier: [`I have a dog called Rex, live in Porto and work at Lumen as a designer.`] }, joined, [joined])).toEqual([joined]);
  });

  it("lets through a note the new message says, even beside the earlier ones", () => {
    expect(alreadyNoted(MAYA, "Maya is your sister and she lives in Porto.", ["Maya is your sister and she lives in Porto."])).toBeUndefined();
    const tom: Said = { answered: ["Maya is married to Tom."], context: [], earlier: EARLIER };
    expect(alreadyNoted(tom, "Maya is married to Tom.", ["Maya is married to Tom."])).toBeUndefined();
  });

  it("judges nothing when the turn has too few words of its own, or the note adds too few", () => {
    expect(alreadyNoted({ answered: ["ok"], context: [], earlier: EARLIER }, SAID_AGAIN, [SAID_AGAIN])).toBeUndefined();
    expect(alreadyNoted(MAYA, "You work at Lumen.", ["You work at Lumen."])).toBeUndefined();
  });

  it("is not seeded by a long pasted text: it is no single message the note came from", () => {
    const filler = Array.from({ length: 60 }, (_, index) => `topic${String.fromCodePoint(97 + (index % 26))}${index}`).join(" ");
    const pasted = `${EARLIER[1]} ${filler}`;
    expect(alreadyNoted({ ...MAYA, earlier: [pasted] }, SAID_AGAIN, [SAID_AGAIN])).toBeUndefined();
  });

  it("never judges a note in a script written without spaces", () => {
    // biome-ignore lint/security/noSecrets: words in Chinese, which only look random.
    const chinese = "我在 Lumen 工作，离开了 Acme Robotics";
    const said: Said = { answered: ["마야는 포르투에 살아요"], context: [], earlier: [chinese] };
    expect(alreadyNoted(said, chinese, [chinese])).toBeUndefined();
    expect(alreadyNoted(said, "あなたはLumenで働いています", ["あなたはLumenで働いています"])).toBeUndefined();
  });
});
