// A note the person asked for is told as near an older one when the two share a subject word and the same date or time of day, or are close in words.
// The near check only changes what the receipt says; both notes are always kept. Dates and times are read with the real clock in the person's zone.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { NotesDesk, type NotesHost, type NoteWork } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { keptByKeeper } from "./test-kept.ts";

// Saturday 14 Nov 2026, noon: "next Tuesday" is Tue 17 Nov.
const NOW = Date.UTC(2026, 10, 14, 12);
const OLD = "the dentist appointment is next Tuesday at 2 pm";
const turn: NoteWork = { source: () => LEGACY_SOURCE, outside: () => false, thread: () => undefined, cause: "turn", turn: "t-1" };

/** Saves `stored` (the person's own note #1), then each of `texts` as a note they asked for; the numbers each was told near, `undefined` for none, and how many notes are kept. */
async function nearOf(name: string, stored: string, texts: readonly string[], zone?: string): Promise<{ told: (number | undefined)[]; kept: number }> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local").notes;
    const host: NotesHost = {
      storage: state.storage,
      notes: store,
      keeping: async () => ({ state: "default" }),
      now: () => NOW,
      ...(zone === undefined ? {} : { zone: () => zone }),
      ready: () => true,
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      keepAlive: () => undefined,
      oneNote: () => true,
    };
    const desk = keptByKeeper(new NotesDesk(host));
    await store.add(stored, NOW - 1000, { outside: false, by: "you" });
    const told: (number | undefined)[] = [];
    for (const [at, text] of texts.entries()) {
      const said: number[] = [];
      await desk.announcing(turn).add(text, NOW + at, { outside: false, ...{ asked: true, near: (id: number) => void said.push(id) } });
      told.push(said[0]);
    }
    return { told, kept: (await store.list({ limit: 50 })).length };
  });
}

describe("a note near an older one (lab, oneNote)", () => {
  it("6A guard 1: five rewordings of the dentist note keeping its subject and its time are near it, and every one is kept", async () => {
    const texts = [
      "I see the dentist next Tuesday at 2 pm",
      "dentist next Tuesday at 2 pm",
      "Dentist Tue 17 Nov 14:00",
      "the dentist is next Tuesday at 2 pm",
      "dentist appointment next Tuesday 2 pm",
    ];
    const { told, kept } = await nearOf("near-dentist", OLD, texts, "Europe/London");
    // each is near the first note, or the newest rewording before it: always some note, and the first of them is note 1
    expect(told[0]).toBe(1);
    expect(told.every((id) => id !== undefined)).toBe(true);
    expect(kept).toBe(texts.length + 1);
    // The keeper tidies a lead that only asks for a note, so "Note: I see ..." is the words of the first rewording: a repeat, kept once.
    await expect(
      nearOf("near-dentist-lead", OLD, ["I see the dentist next Tuesday at 2 pm", "Note: I see the dentist next Tuesday at 2 pm"], "Europe/London"),
    ).rejects.toThrow(/merge_not_allowed/u);
    // read alone against the one stored note, none of them needs another rewording to be near
    for (const [at, text] of texts.entries()) {
      expect((await nearOf(`near-dentist-${at}`, OLD, [text], "Europe/London")).told).toEqual([1]);
    }
  });

  it("6A guard 2: a note of another subject, or one that shares only a seed word or a word that places it in time, is not near", async () => {
    for (const text of [
      "Note: the plumber comes Friday at 10 am",
      "call Sam tomorrow at 9",
      "Sylo, a photo next Tuesday at 2 pm",
      "meeting this next Tuesday afternoon",
      "buy milk",
    ]) {
      expect((await nearOf(`near-not-${text.length}`, OLD, [text], "Europe/London")).told, text).toEqual([undefined]);
    }
    // a seed word shared and the same time of day still names no subject
    expect((await nearOf("near-seed", "pick up the photo at 2 pm Tuesday", ["a photo of the dog at 2 pm"])).told).toEqual([undefined]);
  });

  it("6A guard 3: a subject word alone, with another date and another time, is not near", async () => {
    expect((await nearOf("near-other-time", OLD, ["the dentist called me about the bill on Friday at 9 am"], "Europe/London")).told).toEqual([undefined]);
  });

  it("6A guard 4: the undated word test still holds, and the time is read in the person's zone", async () => {
    expect((await nearOf("near-undated", "my dentist is Dr. Park on Elm Street", ["Dr. Park on Elm Street is my dentist"])).told).toEqual([1]);
    // 2 pm one day later in Tokyo is a different date than the same words in London, but the time of day is the same wherever it is
    expect((await nearOf("near-tokyo", OLD, ["dentist next Tuesday 14:00"], "Asia/Tokyo")).told).toEqual([1]);
  });
});
