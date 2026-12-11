import { describe, expect, test } from "vitest";

import { callCard, clock, upFor } from "../call/model";
import { sampleAt } from "../call/sample";
import { POOL_CALL_SECONDS } from "../call/script";
import { heldFromRecord, listRow } from "./history";
import { sampleCalls } from "./sample";
import { buildPlayback, playerClock } from "./sync";

const now = Date.UTC(2026, 10, 5, 12, 0, 0);

describe("one length for each call, wherever it is shown", () => {
  const calls = sampleCalls(now);

  test("the list row, the detail's header, the card and the ended call all read the one number the record keeps", () => {
    for (const { ref, record } of calls) {
      expect(ref.seconds).toBe(record.seconds);
      const held = heldFromRecord(record);
      expect(upFor(held.call, now)).toBe(record.seconds * 1000);
      const card = callCard(held, { now, sylo: "Sylo" });
      if (record.seconds > 0) {
        expect(card.status.startsWith(clock(record.seconds * 1000))).toBe(true);
        expect(listRow(ref, now).length).toBeDefined();
      } else {
        expect(card.status.startsWith("0:")).toBe(false);
      }
    }
  });

  test("the booked pool call is one length in the chat's done card, the ended screen and the kept call", () => {
    const kept = calls.find((each) => each.ref.callId === "sample-call");
    const chat = sampleAt("booked", now);
    expect(kept?.record.seconds).toBe(POOL_CALL_SECONDS);
    expect(chat.call.seconds).toBe(POOL_CALL_SECONDS);
    expect(upFor(chat.call, now)).toBe(POOL_CALL_SECONDS * 1000);
  });

  test("a call's last words come before its length, in the chat's sample and the kept one", () => {
    const chat = sampleAt("booked", now);
    expect(chat.lines.at(-1)?.at ?? 0).toBeLessThan(POOL_CALL_SECONDS * 1000);
    const kept = calls.find((each) => each.ref.callId === "sample-call");
    expect(kept?.record.lines.at(-1)?.at ?? 0).toBeLessThan(POOL_CALL_SECONDS * 1000);
  });

  test("a kept call's recording runs to its length, so the player ends where the header says the call did", () => {
    for (const { record } of calls) {
      const end = record.parts.reduce((last, part) => Math.max(last, part.offsetMs + part.lengthMs), 0);
      if (record.parts.length > 0) expect(Math.abs(end - record.seconds * 1000)).toBeLessThan(1000);
    }
  });
});

describe("the player's clock", () => {
  const parts = [
    { place: { id: "a", offsetMs: 0, lengthMs: 4000 }, audio: new Uint8Array(4000 * 16) },
    { place: { id: "b", offsetMs: 6000, lengthMs: 4000 }, audio: new Uint8Array(4000 * 16) },
  ];

  test("is on the call's time against the call's one length, not the recording's own", () => {
    const playback = buildPlayback(parts);
    expect(playerClock(playback, 0, 12_000)).toEqual({ at: 0, total: 12_000 });
    expect(playerClock(playback, 10_000, 12_000)).toEqual({ at: 10_000, total: 12_000 });
  });

  test("a recording that starts after the answer reads from where it starts", () => {
    const playback = buildPlayback([{ place: { id: "a", offsetMs: 3000, lengthMs: 2000 }, audio: new Uint8Array(2000 * 16) }]);
    expect(playerClock(playback, 0, 9000)).toEqual({ at: 3000, total: 9000 });
  });

  test("never reads past the call's length, and falls back to the recording's end when no length was kept", () => {
    const playback = buildPlayback(parts);
    expect(playerClock(playback, 10_000, 8000)).toEqual({ at: 8000, total: 8000 });
    expect(playerClock(playback, 10_000, 0)).toEqual({ at: 10_000, total: 10_000 });
  });
});
