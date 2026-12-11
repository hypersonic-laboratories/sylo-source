// A lab reply is streamed as it is written and stands as written: the claim check does not take it back, so the edge sends no replace (capability `delta_replace`, client protocol
// rule 22) for it; a connection that can take a reply back and one that cannot see the same message.

import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect, type Device } from "./test-device.ts";
import { isReply, PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, verdicts: [] as string[] }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  // The claim check's model: it says what the test queued, for the one call whose instruction names an unbacked claim.
  labelModel: () => async (request: { readonly system: string }) => ({
    text: request.system.includes("unbacked") ? (model.verdicts.shift() ?? '{"unbacked":false}') : undefined,
  }),
}));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const FALSE = "Done, I booked it for Friday. ";
const TRY_BOOKING = "sylo schedule run --id not-a-routine";
const FIXED = "I could not book it, so it is not done.";

beforeEach(() => holdClock());
afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  model.streamFn = undefined;
  model.verdicts = [];
});

/** A device that says `delta_replace` in its hello, or one that does not. */
async function open(name: string, takesBack: boolean): Promise<Device> {
  const device = await connect(name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", ...(takesBack ? { caps: ["delta_replace" as const] } : {}) });
  await device.drain();
  return device;
}

const deltas = (device: Device): Extract<ServerFrame, { type: "delta" }>[] =>
  device.arrivals.flatMap((arrival) => (arrival.frame.type === "delta" ? [arrival.frame] : []));

describe("a lab reply that streams, in your Sylo's object", () => {
  // Guard G5: a lab reply streams as it is written and stands as written: the claim check does not take it back, so no connection is sent a replace, however many can take one back, and
  // each is left with the one message that streamed. The act that stands in the run's ledger (the booking was tried and refused) is read after the turn, not in it.
  it("streams a reply and commits it as written to a connection that can take a reply back and to one that cannot, with no replace", async () => {
    const can = await open("dr-lab", true);
    const cannot = await open("dr-lab", false);
    model.verdicts = ['{"unbacked":true}'];
    model.streamFn = scriptedModel([{ commands: [TRY_BOOKING] }, { text: [FALSE, PAST_HOLD] }]).streamFn;
    can.send({ type: "send", clientMessageId: "m-1", text: "Book it for Friday" });
    await can.until(isReply(FALSE.trim()), WAIT_MS);
    await cannot.until(isReply(FALSE.trim()), WAIT_MS);
    const messages = (device: Device) =>
      device.arrivals.flatMap((arrival) =>
        arrival.frame.type === "message" && arrival.frame.from === "sylo" && arrival.frame.text.includes("booked") ? [arrival.frame] : [],
      );
    expect(messages(can)).toHaveLength(1);
    expect(messages(cannot)).toHaveLength(1);
    expect(messages(can)[0]?.messageId).toBe(deltas(can)[0]?.messageId);
    expect(deltas(can).some((delta) => delta.replace === true)).toBe(false);
    expect(deltas(cannot).some((delta) => delta.replace === true)).toBe(false);
  }, 60_000);

  it("sends a reply the check lets stand to both, streamed to the one that can take it back and committed once for each", async () => {
    const can = await open("dr-lab-ok", true);
    const cannot = await open("dr-lab-ok", false);
    model.verdicts = ['{"unbacked":false}'];
    model.streamFn = scriptedModel([{ text: [FIXED, PAST_HOLD] }]).streamFn;
    can.send({ type: "send", clientMessageId: "m-1", text: "How do I book it?" });
    await can.until(isReply(FIXED), WAIT_MS);
    await cannot.until(isReply(FIXED), WAIT_MS);
    expect(deltas(can).filter((delta) => delta.replace === true)).toEqual([]);
    expect(
      deltas(can)
        .map((delta) => delta.text)
        .join(""),
    ).toContain(FIXED);
    expect(deltas(cannot)).toEqual([]);
  }, 60_000);
});
