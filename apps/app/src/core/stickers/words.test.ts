// The stickers' words: every catalog sticker and every pack has them, they're short and in Sylo's voice, earned says what happened and
// locked what earns it, and a secret or an unknown sticker never shows a blank or gives itself away.
import { EVERY_STICKER, isRetired, STICKERS, stickerPacks } from "@sylo/protocol/client/stickers";
import { describe, expect, test } from "vitest";

import { earnedSentence, GO_WORDS, guideFor, PACK_NAMES, STICKER_GUIDE, STICKER_WORDS, wordsFor } from "./words.ts";

describe("every catalog sticker and pack has its words", () => {
  // a book may hold a retired sticker, earned before, so the words cover every sticker ever shipped
  test("a name, an earned line and a locked line for each id (this fails when the catalog gains a sticker the app can't name)", () => {
    const missing = EVERY_STICKER.filter((each) => !STICKER_WORDS[each.id]).map((each) => each.id);
    expect(missing).toEqual([]);
  });

  test("no words for an id the catalog doesn't have, retired ones included (a typo would leave a sticker without them)", () => {
    const ids = new Set(EVERY_STICKER.map((each) => each.id));
    expect(Object.keys(STICKER_WORDS).filter((id) => !ids.has(id))).toEqual([]);
  });

  test("a name for every pack, one word each", () => {
    for (const pack of stickerPacks) {
      expect(PACK_NAMES[pack], pack).toMatch(/^[A-Z][a-z]+$/);
    }
    expect(Object.keys(PACK_NAMES).sort()).toEqual([...stickerPacks].sort());
  });
});

describe("the words", () => {
  test("short and in Sylo's voice: a name of a few words, one line ending in a full stop", () => {
    for (const [id, words] of Object.entries(STICKER_WORDS)) {
      expect(words.name.length, id).toBeLessThanOrEqual(22);
      for (const line of [words.earned, words.locked]) {
        expect(line.length, id).toBeLessThanOrEqual(52);
        expect(line.endsWith("."), id).toBe(true);
        expect(line).not.toMatch(/—/);
      }
    }
  });

  test("earned says what happened (past); locked what earns it (present), for every sticker whose verb changes", () => {
    expect(wordsFor("hello-connected", "earned")).toEqual({ name: "Plugged in", line: "You connected your first account." });
    expect(wordsFor("hello-connected", "locked")).toEqual({ name: "Plugged in", line: "You connect your first account." });
    expect(wordsFor("day-sent", "locked").line).toBe("I send your first email.");
    // a locked line is what earns it, never a claim that it's so already
    expect(wordsFor("mem-ten", "locked").line).toBe("I learn ten things about you.");
  });

  test("every sticker's earned and locked lines differ (the tense says which it is)", () => {
    for (const each of EVERY_STICKER.filter((sticker) => !sticker.secret)) {
      const words = STICKER_WORDS[each.id];
      expect(words?.earned, each.id).not.toBe(words?.locked);
    }
  });

  test("a secret one says nothing of itself until it's earned", () => {
    const secrets = EVERY_STICKER.filter((sticker) => sticker.secret);
    expect(secrets.length).toBeGreaterThan(0);
    for (const each of secrets) {
      expect(wordsFor(each.id, "secret")).toEqual({ name: "Secret sticker", line: "Keep going. It’ll find you." });
    }
    expect(wordsFor("sec-night-owl", "earned").name).toBe("Night owl");
  });

  test("an id the catalog doesn't know is a newer sticker, never a blank", () => {
    expect(wordsFor("party-hat", "earned")).toEqual({ name: "A newer sticker", line: "Update the app to see this one." });
    expect(wordsFor("party-hat", "locked").name).toBe("A newer sticker");
  });

  test("names an id that is a member every object has (a newer catalog could hold one) as a newer sticker, never as nothing", () => {
    expect(wordsFor("constructor", "earned")).toEqual({ name: "A newer sticker", line: "Update the app to see this one." });
    expect(wordsFor("constructor", "locked").name).toBe("A newer sticker");
  });

  test("no brand is named but a connection's own provider, and only on its own sticker", () => {
    const brands = /\b(Gmail|Outlook|Google|Microsoft|Apple|Mac)\b/;
    for (const [id, words] of Object.entries(STICKER_WORDS)) {
      if (id.startsWith("link-")) {
        continue;
      }
      for (const line of [words.name, words.earned, words.locked]) {
        expect(line, id).not.toMatch(brands);
      }
    }
  });
});

describe("the locked sheet's guide", () => {
  test("only for stickers the catalog has", () => {
    const ids = new Set(EVERY_STICKER.map((each) => each.id));
    expect(Object.keys(STICKER_GUIDE).filter((id) => !ids.has(id))).toEqual([]);
  });

  test("every sticker still awarded has one, and no retired sticker does (it is never offered locked, so nothing would read it)", () => {
    for (const each of STICKERS) {
      const guide = STICKER_GUIDE[each.id];
      expect(guide?.how, each.id).toBeTruthy();
      expect(guide?.value, each.id).toBeTruthy();
    }
    expect(Object.keys(STICKER_GUIDE).filter(isRetired)).toEqual([]);
  });

  test("how to earn it is a short request ending in a full stop; the value is a sentence or two that sells nothing", () => {
    for (const [id, guide] of Object.entries(STICKER_GUIDE)) {
      expect(guide.how.length, id).toBeLessThanOrEqual(52);
      expect(guide.how.endsWith("."), id).toBe(true);
      expect(guide.value.length, id).toBeGreaterThanOrEqual(30);
      expect(guide.value.length, id).toBeLessThanOrEqual(150);
      expect(guide.value.endsWith("."), id).toBe(true);
      for (const line of [guide.how, guide.value]) {
        expect(line, id).not.toMatch(/—|!|\b(AI|assistant|bot|agent|notes?)\b/i);
      }
      if (guide.go) {
        expect(GO_WORDS[guide.go].length, id).toBeLessThanOrEqual(24);
      }
    }
  });

  test("never a streak, a count or a time of day", () => {
    for (const [id, guide] of Object.entries(STICKER_GUIDE)) {
      expect(`${guide.how} ${guide.value}`, id).not.toMatch(/\b(streak|in a row|every day|night|morning|midnight|\d+)\b/i);
    }
  });

  test("an id from outside never finds an inherited member", () => {
    expect(guideFor("constructor")).toBeUndefined();
    expect(guideFor("toString")).toBeUndefined();
    expect(guideFor("day-routine")?.go).toBe("routine");
  });
});

describe("ids from outside", () => {
  test("an id that is a property every object has is still a newer sticker (ids come from the pod, never trusted as keys)", () => {
    for (const id of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(wordsFor(id, "earned"), id).toEqual({ name: "A newer sticker", line: "Update the app to see this one." });
      expect(wordsFor(id, "locked").name, id).toBe("A newer sticker");
    }
  });

  test("every sticker's name is its own (the book and a celebration tell them apart by it)", () => {
    const names = Object.values(STICKER_WORDS).map((each) => each.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("the earned sentence", () => {
  test("the name and how it was earned, as one sentence: what a celebration says and a screen reader hears", () => {
    expect(earnedSentence("hello-connected")).toBe("Plugged in. You connected your first account.");
    expect(earnedSentence("day-sent")).toBe("Sent! I sent your first email.");
  });

  test("a sticker this app doesn't know still says something whole", () => {
    expect(earnedSentence("party-hat")).toBe("A newer sticker. Update the app to see this one.");
  });
});
