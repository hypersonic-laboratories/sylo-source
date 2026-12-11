// Following a smoke call as the lab device sees its card, against a stand-in Sylo on a real local socket: a card approved long after the brief
// is followed to its end, and when the smoke stops watching it says why (a wait ran out, the connection was down, or it closed for good).
import { CALL_MINOR, type CallFrame } from "@sylo/protocol/client/call";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resultLines, smokeResult } from "./call-smoke.ts";
import { type WatchTimes, watchCall } from "./call-smoke-watch.ts";
import type { Credentials } from "./credentials.ts";
import { FakeSylo } from "./fake-sylo.ts";
import { LabClient } from "./lab-client.ts";

const TOKEN = "lab-token";
const TO = "+14152000100";
let fake: FakeSylo;
let client: LabClient;
let token: string;
let said: string[];

// Each stage's wait, shrunk; the approval comes after the propose and call waits together have passed, as on the first real call.
const TIMES: WatchTimes = { proposeMs: 400, approveMs: 3_000, callMs: 800, remindMs: 500 };

const credentials: Credentials = {
  source: "a lab device",
  userId: "lab-user",
  token: () => Promise.resolve(token),
  signer: () => Promise.resolve({ session: () => undefined }),
};

function card(state: CallFrame["state"], more: Partial<CallFrame> = {}): CallFrame {
  return {
    type: "call",
    callId: "c".repeat(22),
    state,
    opened: Date.now(),
    name: "Sylo Test Line",
    number: TO,
    topic: "Opening hours",
    voice: "aster",
    recording: true,
    minutes: 5,
    ...more,
  } as CallFrame;
}

function after(ms: number, then: () => void): void {
  setTimeout(then, ms);
}

function watch(times: WatchTimes = TIMES) {
  return watchCall(client, { to: TO, since: Date.now(), say: (line) => said.push(line), times });
}

beforeEach(async () => {
  token = TOKEN;
  said = [];
  fake = await FakeSylo.start([TOKEN]);
  fake.minor = CALL_MINOR;
  client = await LabClient.open({ url: fake.url, credentials, timeoutMs: 5000 });
});

afterEach(async () => {
  client.close();
  await fake.stop();
});

describe("a smoke call watched", () => {
  it("is followed to its end when the approval comes long after the brief", async () => {
    const opened = Date.now();
    after(50, () => fake.tell(card("approving", { opened })));
    after(1_400, () => fake.tell(card("starting", { opened, placed: "approval" })));
    after(1_450, () => fake.tell(card("live", { opened, placed: "approval", answered: Date.now() })));
    after(1_500, () => fake.tell(card("ended", { opened, placed: "approval", answered: Date.now() - 200, ended: Date.now(), seconds: 1, outcome: "done" })));
    const watched = await watch();
    expect(watched.stopped).toBeUndefined();
    expect(watched.call).toMatchObject({ state: "ended", outcome: "done" });
    expect(said[0]).toBe("  approve it on your phone (the call card in the thread)");
    expect(said.filter((line) => /^ {2}still waiting for your approval: \d+ s so far, of the 3 s the smoke waits$/u.test(line)).length).toBeGreaterThan(0);
    expect(said.at(-1)).toBe("  placed (approval): following it to its end");
  });

  it("says it stopped waiting for the approval, and that approving the open card later places a call this run won't follow", async () => {
    after(50, () => fake.tell(card("approving")));
    const watched = await watch({ ...TIMES, approveMs: 300 });
    expect(watched.call?.state).toBe("approving");
    expect(watched.stopped).toMatchObject({ stage: "approve", why: "timeout" });
    const result = smokeResult({ at: 1, ...watched, events: [], logs: true });
    expect(result.problems).toEqual([
      "stopped waiting for your approval after 1 s, with the call still approving: no answer came on the card in that time: the card stays open on " +
        "your phone, and approving it now places a call this run won't follow (decline it if you don't want the call)",
    ]);
    expect(result.problems.join("")).not.toContain("ended approving");
    expect(resultLines(0, result).slice(0, 2)).toEqual([
      "call 1: stopped watching, the call still approving",
      "  lines: none; recording: 0 parts, 0 s; log: 0 events",
    ]);
  });

  it("says no card came when your Sylo never proposed one", async () => {
    const watched = await watch({ ...TIMES, proposeMs: 200 });
    expect(watched).toMatchObject({ stopped: { stage: "propose", why: "timeout" } });
    expect(watched.call).toBeUndefined();
    expect(smokeResult({ at: 1, ...watched, events: [], logs: false }).problems[0]).toMatch(
      /^stopped waiting for your Sylo to propose the call after \d+ s, with no call proposed: no card came in that time: read the thread/u,
    );
  });

  it("says the connection was down when a wait runs out while it is", async () => {
    after(50, () => fake.tell(card("starting", { placed: "approval" })));
    after(200, () => void fake.stop());
    const watched = await watch({ ...TIMES, callMs: 600 });
    expect(watched.call?.state).toBe("starting");
    expect(watched.stopped).toMatchObject({ stage: "call", why: "offline" });
    expect(watched.stopped?.offlineMs).toBeGreaterThan(0);
    expect(smokeResult({ at: 1, ...watched, events: [], logs: false }).problems[0]).toMatch(
      /^stopped waiting for the call to end after \d+ s, with the call still starting: the connection to your Sylo was down for the last \d+ s of it: the call may still be going/u,
    );
  });

  it("says the connection closed for good when the edge refuses this device mid-call", async () => {
    after(50, () => fake.tell(card("ringing", { placed: "approval" })));
    after(150, () => {
      token = "revoked";
      fake.closeAll(1011);
    });
    const watched = await watch({ ...TIMES, callMs: 5_000 });
    expect(watched.call?.state).toBe("ringing");
    expect(watched.stopped).toMatchObject({ stage: "call", why: "closed" });
    expect(watched.stopped?.detail).toMatch(/401/u);
  });

  it("returns a call that reached a final state as it is, with nothing stopped", async () => {
    after(50, () => fake.tell(card("refused", { reason: "voip" })));
    const watched = await watch();
    expect(watched).toEqual({ call: expect.objectContaining({ state: "refused", reason: "voip" }) });
    expect(smokeResult({ at: 1, ...watched, events: [], logs: true }).problems).toEqual(["the call was refused (voip)"]);
  });
});
