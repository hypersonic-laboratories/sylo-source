import type { RecordLine } from "@sylo/protocol/client/call";
import type { CallLine } from "@sylo/protocol/client/call-held";
import { describe, expect, test } from "vitest";

import { heldFromRecord } from "../calls/history";
import { transcriptRows } from "./transcript-rows";

const names = { sylo: "Sylo", business: "BlueWave Pool Service" };

const stored: RecordLine[] = [
  { id: 1, speaker: "them", kind: "said", text: "BlueWave Pool Service, this is Dana.", at: 600 },
  { id: 2, speaker: "sylo", kind: "said", text: "Hi Dana, this is Sylo, an AI calling for Carla.", at: 7000 },
  { id: 3, speaker: "you", kind: "note", text: "Ask if they do saltwater pools", at: 52_000 },
  { id: 4, speaker: "sylo", kind: "gap", at: 55_000, lengthMs: 4200 },
  { id: 5, speaker: "sylo", kind: "press", text: "2", at: 60_000 },
];

describe("one transcript for the live call, the ended call and a kept call", () => {
  test("the same call reads the same live as it does stored", () => {
    const live: CallLine[] = stored.map((line) => ({ type: "call_line", callId: "c", final: true, ...line }) as CallLine);
    expect(transcriptRows(live, names)).toEqual(transcriptRows(stored, names));
  });

  test("a held call rebuilt from its record reads the same too", () => {
    const record = { callId: "c", name: names.business, lines: stored } as Parameters<typeof heldFromRecord>[0];
    expect(
      transcriptRows(
        heldFromRecord({ ...record, parts: [], seconds: 70, outcome: "booked", opened: 0, number: "", topic: "", voice: "aster", more: false }).lines,
        names,
      ),
    ).toEqual(transcriptRows(stored, names));
  });

  test("names who spoke, and marks your own note as kept off the call", () => {
    const rows = transcriptRows(stored, names);
    expect(rows.map((row) => row.who)).toEqual(["BlueWave Pool Service", "Sylo", "You told Sylo", "Sylo", "Sylo"]);
    const note = rows[2];
    expect(note?.note).toBe(true);
    expect(note?.label).toBe("0:52. You told Sylo, not heard on the call: Ask if they do saltwater pools");
    expect(rows.filter((row) => row.note)).toHaveLength(1);
  });

  test("your Sylo's words and your notes read in your blue, the business's do not", () => {
    expect(transcriptRows(stored, names).map((row) => row.accent)).toEqual([false, true, true, true, true]);
  });

  test("a key pressed and a gap in the recording are worded", () => {
    const rows = transcriptRows(stored, names);
    expect(rows[3]?.text).toBe("Recording gap · 0:04");
    expect(rows[4]?.text).toBe("Pressed 2");
  });

  test("a line still being said is live; one that landed is not", () => {
    const [still, done] = transcriptRows(
      [
        { id: 1, speaker: "sylo", kind: "said", text: "Every other", at: 1000, final: false },
        { id: 2, speaker: "them", kind: "said", text: "Okay.", at: 2000, final: true },
      ],
      names,
    );
    expect(still?.live).toBe(true);
    expect(done?.live).toBe(false);
  });
});
