// The first task finishing: the person is reading the reply they waited for, so the sticker moment must never cover it. A sticker earned by
// finished work (the Everyday pack) is a small note from the top (a banner), not the dialog that dims, blurs and locks the app under it.
import { STICKERS } from "@sylo/protocol/client/stickers";
import { beforeEach, describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";
import { coversApp, noteWords, presentationOf } from "./moment";
import { NO_PACING } from "./pacing";
import { EMPTY_QUEUE, type Show } from "./queue";
import { celebrate, finishShowing, keepShowing, onStickersSeen, setIntroduced, showNext, useCelebration } from "./store";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Every sticker the Everyday pack awards. */
const EVERYDAY = STICKERS.filter((each) => each.pack === "everyday").map((each) => each.id);

const NOON = new Date(2027, 2, 10, 12, 0, 0).getTime();

beforeEach(() => useCelebration.setState({ queue: EMPTY_QUEUE, introduced: true, onboarding: false, showing: null, queuedAt: 0, pacing: NO_PACING }));

const one = (id: string, first = false): Show => ({ kind: "one", sticker: { id, at: NOON }, first, kept: [] });

describe("the first task finishing", () => {
  it("shows the first sticker as a note over the chat, never the dialog that covers the app", () => {
    setIntroduced(false);
    celebrate([{ id: "day-done", at: NOON }]);
    expect(showNext(NOON)).toBe(true);
    const showing = useCelebration.getState().showing;
    expect(showing?.show).toMatchObject({ kind: "one", first: true, sticker: { id: "day-done" } });
    expect(showing?.presentation).toBe("note");
    // the chat under it is not blurred, hidden from screen readers or inert: the reply stays visible and interactive
    expect(coversApp(showing)).toBe(false);
  });

  it("still introduces the book and says the sticker seen once the note is kept or lets go", () => {
    const seen: [string[], boolean][] = [];
    const off = onStickersSeen((ids, { introduced }) => seen.push([ids, introduced]));
    setIntroduced(false);
    celebrate([{ id: "day-done", at: NOON }]);
    showNext(NOON);
    keepShowing();
    keepShowing();
    finishShowing(NOON);
    off();
    expect(seen).toEqual([[["day-done"], true]]);
    expect(useCelebration.getState().introduced).toBe(true);
  });

  it("every sticker finished work earns is a note, later ones too, a fan led by one too", () => {
    for (const id of EVERYDAY) {
      expect(presentationOf(one(id)), id).toBe("note");
    }
    expect(presentationOf({ kind: "fan", sticker: { id: "day-done", at: NOON }, rest: [{ id: "link-mac", at: NOON }], first: true })).toBe("note");
  });

  it("keeps the dialog for the moments that are not over a reply: the guide's hello, a connected Mac, the summary", () => {
    expect(presentationOf(one("hello-connected", true))).toBe("card");
    expect(presentationOf(one("link-mac"))).toBe("card");
    expect(presentationOf(one("mem-page-one"))).toBe("card");
    expect(presentationOf({ kind: "summary", stickers: [{ id: "day-done", at: NOON }] })).toBe("card");
    expect(coversApp({ presentation: "card" })).toBe(true);
    expect(coversApp(null)).toBe(false);
  });
});

describe("the note's words", () => {
  it("are plain: the first said first, the rest counted, the sticker's own line under it", () => {
    expect(noteWords(one("day-done", true))).toEqual({ label: "Your first sticker!", title: "I finished a task for you." });
    expect(noteWords(one("day-done"))).toEqual({ label: "New sticker", title: "I finished a task for you." });
    const fan: Show = {
      kind: "fan",
      sticker: { id: "day-done", at: NOON },
      rest: [
        { id: "day-sent", at: NOON },
        { id: "link-mac", at: NOON },
      ],
      first: false,
    };
    expect(noteWords(fan)).toEqual({ label: "New sticker and 2 more", title: "I finished a task for you." });
    expect(noteWords({ ...fan, first: true })).toEqual({ label: "Your first sticker! Plus 2 more", title: "I finished a task for you." });
  });

  it("never says agent, assistant, bot or worker, has no em or en dash, and its line fits the one line a note has at 390", () => {
    for (const id of EVERYDAY) {
      for (const first of [true, false]) {
        const { label, title } = noteWords(one(id, first));
        const words = `${label} ${title}`;
        expect(words, id).not.toMatch(/\b(agents?|assistants?|bots?|workers?)\b/i);
        expect(words, id).not.toMatch(/[–—]/);
        expect(title.length, id).toBeLessThanOrEqual(36);
      }
    }
  });
});

describe("the screens follow it", () => {
  const read = (name: string) => code(fs.readFileSync(filePathOf(new URL(name, import.meta.url)), "utf8"));

  it("the cover covers the app only for the card, and the host draws the note for finished work", () => {
    expect(read("CelebrationCover.tsx")).toContain("coversApp(s.showing)");
    expect(read("CelebrationCover.tsx")).not.toMatch(/s\.showing !== null/);
    expect(read("CelebrationHost.tsx")).toMatch(/presentation === "note" \? <CelebrationNote/);
  });

  it("the note is the app's Banner from the top (clear of the reply at the bottom and the composer), with no backdrop, modal or full-screen layer of its own", () => {
    const note = read("CelebrationNote.tsx");
    expect(note).toContain('from "@/ui/Banner"');
    expect(note).not.toContain("@/ui/Toast");
    expect(note).not.toMatch(/ModalBackdrop|aria-modal|accessibilityViewIsModal|absoluteFill/);
  });

  it("leads to the book: the note's tap and the card's See all open Your Sylo's Achievements, where every sticker is", () => {
    const opens = 'openYourSylo({ section: "achievements" })';
    expect(read("CelebrationNote.tsx")).toContain(opens);
    const card = read("Celebration.tsx");
    expect(card).toContain("label={seeAllLabel()}");
    expect(card).toContain(opens);
  });
});
