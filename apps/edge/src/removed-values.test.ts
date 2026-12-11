// The values the person took out of Personal Info, as the reads of their history meet them: a text that holds one shows it as taken out however it is written,
// a note that holds one is not recalled, and every other number, address and word is left as it was. The marks hold no value: these tests make them as the
// details' store does (`valueGone` under a fresh key) and read texts against them.
import { type RecallNote, recallBlock, recallIndex } from "@sylo/loop/recall";
import { type DetailType, type Gone, valueGone } from "@sylo/protocol/client/details";
import { describe, expect, it } from "vitest";
import { newMarkKey, RemovedValues, TAKEN_OUT, valueDigest, valueMarksKey, withoutRemoved } from "./removed-values.ts";

const NOW = Date.parse("2026-11-10T10:00:00Z");

async function marked(...values: (readonly [DetailType, string])[]): Promise<Gone[]> {
  const gone: Gone[] = [];
  for (const [type, value] of values) {
    const mark = await valueGone(gone, { type, value }, undefined, NOW, newMarkKey(), valueDigest);
    if (mark !== undefined) {
      gone.push(mark);
    }
  }
  return gone;
}

describe("a value they took out", () => {
  it("is shown as taken out wherever a text holds it, however it is written, and nothing else is", async () => {
    const removed = new RemovedValues(
      await marked(["id", "C83920174"], ["phone", "+44 7700 900123"], ["email", "ana@example.com"], ["address", "12 Baker Street, London NW1 6XE"]),
    );
    expect(await removed.scrub("save my passport number C83920174, it expires 2030")).toBe(`save my passport number ${TAKEN_OUT}, it expires 2030`);
    expect(await removed.scrub("it's c8392 0174 on the old one")).toBe(`it's ${TAKEN_OUT} on the old one`);
    expect(await removed.scrub("call 07700 900123 after six")).toBe(`call ${TAKEN_OUT} after six`);
    expect(await removed.scrub("mail <ANA@example.com>.")).toBe(`mail <${TAKEN_OUT}>.`);
    expect(await removed.scrub("I live at 12 Baker Street, London NW1 6XE now")).toBe(`I live at ${TAKEN_OUT} now`);
    // another number, another email, a passport of another number: left as written
    const other = "my licence is D1234567, flight BA117 at 0930, bob@example.com, 07700 900999";
    expect(await removed.scrub(other)).toBe(other);
    expect(await removed.holds(other)).toBe(false);
    expect(await removed.holds("Passport C83920174")).toBe(true);
  });

  it("is nothing to a filter with no marks, and a text too full of numbers to read is withheld whole once there are marks", async () => {
    const none = new RemovedValues([]);
    expect(none.none).toBe(true);
    const crowded = Array.from({ length: 900 }, (_, at) => `${at} ${at + 1}`).join(" ");
    expect(await none.scrub(crowded)).toBe(crowded);
    const removed = new RemovedValues(await marked(["id", "C83920174"]));
    expect(await removed.scrub(crowded)).toBe(TAKEN_OUT);
    expect(await removed.holds(crowded)).toBe(true);
  });

  it("tells one set of marks from another by their digests alone, never a value", async () => {
    const gone = await marked(["id", "C83920174"]);
    expect(valueMarksKey(gone)).not.toContain("c83920174");
    expect(valueMarksKey(gone)).not.toBe(valueMarksKey(await marked(["id", "C83920174"])));
    expect(valueMarksKey([{ key: "d::document", what: "Passport", at: NOW }])).toBe("");
  });

  it("is not recalled: a note that holds it is left out of what recall draws on, and the rest is recalled as before", async () => {
    const note = (id: number, text: string): RecallNote => ({ id, version: 1, at: NOW - 3_600_000, by: "sylo", said: true, importance: 0.5, text });
    const filler = ["Likes ramen on Fridays", "Gym session is on Monday morning", "Reading a biography from the winter list"];
    const notes: RecallNote[] = [
      ...Array.from({ length: 30 }, (_, at) => note(100 + at, `${filler[at % filler.length]} ${at}`)),
      note(1, "Gym membership C83920174 at the Leeds club"),
      note(3, "Adopted a beagle from the shelter in June"),
    ];
    const recalled = async (taken: RemovedValues, message: string) =>
      recallBlock({ index: recallIndex({ notes: await withoutRemoved(notes, taken), now: NOW, leaveOut: [] }), message, now: NOW });
    // (recall already leaves out a note that reads as a passport, a phone or an address: a membership number is one it draws on)
    expect((await recalled(new RemovedValues([]), "what's my gym membership number?"))?.text).toContain("C83920174");
    const removed = new RemovedValues(await marked(["id", "C83920174"]));
    const block = await recalled(removed, "what's my gym membership number?");
    expect(block?.text ?? "").not.toContain("C83920174");
    expect(block?.ids ?? []).not.toContain(1);
    expect((await recalled(removed, "how is the beagle doing?"))?.ids).toEqual([3]);
  });
});
