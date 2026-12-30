/** Every state of a chat has its words, and only those: what the list, a message's place, the lines between, the box and a screen reader say. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { LastLine, ListedChat, PlaceRow, WhyNot, WordsRow } from "@/core/chats/face";
import { setLocale } from "@/i18n";
import {
  answeredWords,
  countShown,
  cutWords,
  lastWords,
  listedSpoken,
  listTime,
  lockedWords,
  lostWords,
  messageSpoken,
  noKeyWords,
  notYetWords,
  offlineWords,
  placeWords,
  quietWords,
  removeWords,
  standWords,
  startsElsewhereWords,
  stretchTime,
  tooManyWords,
  underWords,
  unsentWords,
  waitsWords,
  whyWords,
} from "./chat-words";

const at = (day: number, hour: number, minute = 0, month = 11, year = 2026) => new Date(year, month, day, hour, minute).getTime();
const NOW = at(23, 9, 41);
const NAME = "Sam Lee";

const words = (row: Partial<WordsRow> = {}): WordsRow => ({ is: "words", key: "m", mine: false, at: NOW, words: "See you", ...row });

describe("the list", () => {
  it("says the last line by whose it is and how it stands", () => {
    const line = (last: LastLine) => lastWords(last, NAME);
    expect(line({ as: "words", mine: false, words: "Hi\n\n  there" })).toBe("Hi there");
    expect(line({ as: "words", mine: true, words: "Hi" })).toBe("You: Hi");
    expect(line({ as: "words", mine: true, words: "Hi", state: "sending" })).toBe("You: Hi");
    expect(line({ as: "words", mine: true, words: "Hi", state: "waiting" })).toBe("Waiting: Hi");
    expect(line({ as: "words", mine: true, words: "Hi", state: "failed" })).toBe("Not sent: Hi");
    expect(line({ as: "unread_here", mine: false })).toBe("New message");
    expect(line({ as: "unread_here", mine: true })).toBe("You sent a message");
    expect(line({ as: "removed", mine: false })).toBe("Sam removed a message");
    expect(line({ as: "removed", mine: true })).toBe("You removed a message");
    expect(line({ as: "update", mine: false })).toBe("Update Sylo to see this message");
    expect(line({ as: "unchecked", mine: false })).toBe("This message can’t be checked");
  });

  it("tells the time by how long ago it was", () => {
    expect(listTime(at(23, 9, 38), NOW)).toMatch(/^9:38\sAM$/u);
    expect(listTime(at(22, 23, 59), NOW)).toBe("Yesterday");
    expect(listTime(at(21, 8), NOW)).toBe("Mon");
    expect(listTime(at(17, 8), NOW)).toBe("Thu");
    expect(listTime(at(16, 8), NOW)).toBe("Dec 16");
    expect(listTime(at(16, 8, 0, 11, 2025), NOW)).toBe("Dec 16, 2025");
    // a clock that runs ahead of this phone's is today, never a day to come
    expect(listTime(at(24, 1), NOW)).toMatch(/^1:00\sAM$/u);
  });

  it("is heard as one sentence: who, how many are new, the last line, when, and muted", () => {
    const chat: ListedChat = { account: "a", last: { as: "words", mine: false, words: "Deal" }, at: at(22, 9), unread: 2, muted: true };
    expect(listedSpoken(chat, NAME, NOW)).toBe("Sam Lee, 2 new messages, Deal, Yesterday, Muted");
    expect(listedSpoken({ ...chat, unread: 0, muted: false }, NAME, NOW)).toBe("Sam Lee, Deal, Yesterday");
    expect(listedSpoken({ ...chat, unread: 1, muted: false }, undefined, NOW)).toBe("Someone, 1 new message, Deal, Yesterday");
    // a long last message is heard as far as the row shows it, not all 4,000 characters
    const long = listedSpoken({ ...chat, last: { as: "words", mine: false, words: "word ".repeat(800) } }, NAME, NOW);
    expect(long.length).toBeLessThan(200);
    expect(long).toMatch(/^Sam Lee, 2 new messages, word word .*word…, Yesterday, Muted$/u);
  });

  it("cuts words for a screen reader at a space near the end, counting what a person counts", () => {
    expect(cutWords("short", 120)).toBe("short");
    expect(cutWords("ab cd ef", 7)).toBe("ab cd…");
    expect(cutWords("😀".repeat(10), 5)).toBe("😀😀😀😀…");
    expect([...cutWords("x".repeat(4000), 120)]).toHaveLength(120);
  });

  it("keeps a count to three characters", () => {
    expect([1, 99, 100, 4000].map(countShown)).toEqual(["1", "99", "99+", "99+"]);
  });

  it("says why it is no list", () => {
    expect(standWords("shut")).toEqual(["Your chats can’t be opened right now.", "Sylo keeps trying."]);
    expect(standWords("update")).toEqual(["Update Sylo to use chats on this phone"]);
  });
});

describe("a chat", () => {
  it("puts the day over its first message, and the clock alone over a later stretch of it", () => {
    expect(stretchTime(at(23, 9, 20), NOW, undefined)).toMatch(/^Today 9:20\sAM$/u);
    expect(stretchTime(at(23, 9, 20), NOW, at(23, 8))).toMatch(/^9:20\sAM$/u);
    expect(stretchTime(at(23, 9, 20), NOW, at(22, 23))).toMatch(/^Today 9:20\sAM$/u);
    expect(stretchTime(at(22, 9, 32), NOW, undefined)).toMatch(/^Yesterday 9:32\sAM$/u);
    expect(stretchTime(at(20, 16, 10), NOW, undefined)).toMatch(/^Sunday 4:10\sPM$/u);
    expect(stretchTime(at(3, 16, 10), NOW, undefined)).toMatch(/^Dec 3 at 4:10\sPM$/u);
    expect(stretchTime(at(3, 16, 10, 11, 2025), NOW, undefined)).toMatch(/^Dec 3, 2025 at 4:10\sPM$/u);
  });

  it("says what stands in a message's place", () => {
    const place = (is: PlaceRow["is"], more: Partial<PlaceRow> = {}) => placeWords({ is, mine: false, ...more }, NAME);
    expect(place("later")).toBe("Can’t check this message yet");
    expect(place("later", { many: true })).toBe("Can’t check these messages yet");
    expect(place("unchecked")).toBe("This message couldn’t be checked");
    expect(place("unchecked", { many: true })).toBe("These messages couldn’t be checked");
    expect(place("update")).toBe("Update Sylo to see this message");
    expect(place("update", { many: true })).toBe("Update Sylo to see these messages");
    expect(place("removed")).toBe("Sam removed a message");
    expect(place("removed", { mine: true })).toBe("You removed a message");
  });

  it("says a quiet line of what is missing or differs", () => {
    expect(quietWords({ is: "missing", mine: false }, NAME)).toBe("A message from Sam is missing");
    expect(quietWords({ is: "missing", mine: true }, NAME)).toBe("A message from you is missing");
    expect(quietWords({ is: "differs", mine: false }, NAME)).toBe("You and Sam may not see the same messages");
  });

  it("says under an own message what became of it, and nothing while it is on its way", () => {
    expect(underWords("sent")).toBe("Sent");
    expect(underWords("waiting")).toBe("Waiting");
    expect(underWords("failed")).toBe("Not sent");
    expect(underWords("failed", true)).toBe("Not sent.");
    expect(underWords("sending")).toBeUndefined();
    expect(underWords(undefined)).toBeUndefined();
  });

  it("has words for each reason nothing may be written", () => {
    const why: Record<WhyNot, readonly string[]> = {
      link_again: ["Link with Sam again to go on"],
      not_connected: ["Sam isn’t connected any more.", "You can still read this chat."],
      closed: ["This chat was closed"],
      broken: ["Something in this chat doesn’t match.", "Don’t trust what’s new."],
      update: ["Update Sylo to go on with this chat"],
      shut: ["This chat can’t be opened right now.", "Sylo keeps trying."],
      elsewhere: ["Start this chat in the Sylo app on your phone or computer.", "Then you can go on with it here."],
    };
    for (const [each, said] of Object.entries(why)) expect(whyWords(each as WhyNot, NAME), each).toEqual(said);
  });

  it("says under an empty chat what holds where it is: the spec's own words in a browser, and a phone's and the desktop app's as before (rule 55.9)", () => {
    expect(noKeyWords(false)).toBe("Your Sylo can’t read this chat.");
    expect(noKeyWords(true)).toBe("Your Sylo has no key to this chat. When it uses this computer, it can see this page and type in it.");
  });

  it("says what a browser's whole list is: locked, not given it just now, and where a new chat is started", () => {
    expect(lockedWords()).toBe("Unlock to read your chats");
    expect(standWords("update", true)).toEqual(["Your chats aren’t available in this browser right now."]);
    expect(standWords("shut", true)).toEqual(standWords("shut"));
    expect(standWords("update")).toEqual(["Update Sylo to use chats on this phone"]);
    expect(startsElsewhereWords()).toBe("Start chats and join groups in the Sylo app on your phone or computer.");
    expect(lostWords()).toBe("Not sent. Your words are back in the box.");
  });

  it("says over the box why messages wait, and that they go by themselves", () => {
    expect(waitsWords("for_them", NAME)).toEqual(["Sam can’t get messages right now.", "Yours will go by itself."]);
    expect(waitsWords("for_computer", NAME)).toEqual(["Your chats wait while your Sylo lives on your computer."]);
    expect(offlineWords()).toEqual(["Can’t reach Sylo right now.", "Yours will go by itself."]);
  });

  it("asks before Remove: for everyone and for good where it went, and just that it won't be sent where it didn't", () => {
    expect(removeWords("sent", NAME)).toEqual({ title: "Remove for everyone?", body: "Sam won’t see it any more. This can’t be undone." });
    expect(removeWords(undefined, NAME).title).toBe("Remove for everyone?");
    // one on its way may be with the chat already, so it is asked about as one that went
    expect(removeWords("sending", NAME).title).toBe("Remove for everyone?");
    for (const state of ["waiting", "failed"] as const) expect(removeWords(state, NAME)).toEqual({ title: "Remove message?", body: "It won’t be sent." });
  });

  it("counts what is over the longest message", () => {
    expect(tooManyWords(1)).toBe("1 character too many");
    expect(tooManyWords(1200)).toBe("1,200 characters too many");
  });

  it("is heard message by message: who, what, what it answers and how it stands", () => {
    expect(messageSpoken(words(), NAME)).toBe("Sam: See you");
    expect(messageSpoken(words({ mine: true, state: "sent" }), NAME)).toBe("You: See you. Sent");
    expect(messageSpoken(words({ mine: true, state: "sending" }), NAME)).toBe("You: See you. Sending");
    expect(messageSpoken(words({ answers: { key: "q", mine: true, words: "At 7?" } }), NAME)).toBe("Sam: See you. In answer to You: At 7?");
  });

  it("says that an answered message can't be shown when its words aren't here", () => {
    expect(answeredWords({ key: "q", mine: false }, NAME)).toEqual({ who: "Sam", words: "This message can’t be shown" });
  });
});

describe("elsewhere", () => {
  it("says a contact can't get messages yet, by their first name", () => {
    expect(notYetWords("Kim Ortega")).toBe("Kim can’t get messages yet");
  });

  it("says at sign-out how many messages won't be sent, that it can't tell, or nothing", () => {
    expect(unsentWords(0)).toBeUndefined();
    // a removal that hasn't gone is lost with the session too, and counted with the messages
    expect(unsentWords(1)).toBe("1 message or removal is waiting and won’t be sent.");
    expect(unsentWords(3)).toBe("3 messages or removals are waiting and won’t be sent.");
    expect(unsentWords(undefined)).toBe("Sylo can’t tell if anything is waiting to be sent. If it is, it won’t be sent.");
  });
});

for (const locale of ["ko", "es"] as const) {
  describe(`in ${locale}`, () => {
    beforeAll(() => setLocale(locale));
    afterAll(() => setLocale("en"));

    it("leaves no English in any state", () => {
      const said = [
        ...(["link_again", "not_connected", "closed", "broken", "update", "shut"] as const).flatMap((why) => whyWords(why, NAME)),
        ...(["later", "unchecked", "update", "removed"] as const).flatMap((is) => [
          placeWords({ is, mine: false }, NAME),
          placeWords({ is, mine: true, many: true }, NAME),
        ]),
        quietWords({ is: "missing", mine: false }, NAME),
        quietWords({ is: "missing", mine: true }, NAME),
        quietWords({ is: "differs", mine: false }, NAME),
        ...(["sent", "waiting", "failed"] as const).map((state) => underWords(state) as string),
        ...waitsWords("for_them", NAME),
        ...waitsWords("for_computer", NAME),
        ...offlineWords(),
        ...standWords("shut"),
        ...standWords("update"),
        notYetWords(NAME),
        unsentWords(2) as string,
        unsentWords(undefined) as string,
        tooManyWords(2),
        ...Object.values(removeWords("sent", NAME)),
        ...Object.values(removeWords("failed", NAME)),
      ];
      for (const each of said) expect(each).not.toMatch(/\b(the|this|you|your|message|messages|chat was|can’t|sent|waiting|again|right now)\b/iu);
    });
  });
}
