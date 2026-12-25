// A call's media in the person's Sylo: listen-in reached through a real connection (refused `unavailable` here, where no media server is
// configured and no calls desk exists), and what a call's own object reports routed to the listen-ins and to the calls desk, or dropped
// for a call that isn't the person's.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { PhoneCallEvent } from "@sylo/call/contract";
import { CALL_MINOR } from "@sylo/protocol/client/call";
import { describe, expect, it } from "vitest";
import { syloStub } from "../sylo.ts";
import { connect } from "../test-device.ts";
import type { RecordingEvent } from "./live-calls.ts";
import { SyloCallMedia } from "./sylo-media.ts";

const CALL = "AAAAAAAAAAAAAAAAAAAAAA";

describe("listen-in through the person's Sylo", () => {
  it("is answered on the connection that asked, refused while listen-in can't be offered, and a stray close is dropped", async () => {
    const device = await connect("call-media-listen");
    await device.open(0, CALL_MINOR);
    await device.drain();
    device.send({ type: "call_listen", opId: "op-1", callId: CALL }, { type: "call_listen_close", listen: "listen-1" });
    const answer = await device.until((frame) => frame.type === "call_result");
    expect(answer.frame).toEqual({ type: "call_result", opId: "op-1", outcome: "refused", code: "unavailable" });
    expect((await device.drain()).filter((frame) => frame.type.startsWith("call_"))).toEqual([answer.frame]);
  });

  it("drops what a call's object reports while no calls desk knows the call", async () => {
    const event: PhoneCallEvent = { type: "stream_lost", call: CALL };
    await expect(syloStub(env, "call-media-events").phoneCallEvent(event)).resolves.toBeUndefined();
  });
});

describe("what a call's object reports", () => {
  it("goes to the listen-ins for the feed and to the calls desk for the recording, for the person's calls alone", async () => {
    await runInDurableObject(syloStub(env, "call-media-routing"), async (_instance, state) => {
      const media = new SyloCallMedia({
        env: {},
        storage: state.storage,
        keys: undefined,
        backend: undefined,
        intent: () => Promise.resolve(undefined),
        locked: () => false,
        rekey: () => undefined,
        send: () => undefined,
        log: () => undefined,
      });
      const told: RecordingEvent[] = [];
      const feeds: string[] = [];
      media.listens.feedChanged = (call, feed) => {
        feeds.push(`${call} ${feed.session ?? "down"}`);
        return Promise.resolve();
      };
      await media.phoneCallEvent({ type: "part_started", call: CALL, part: "p", sequence: 0, offsetMs: 0, gapMs: 0 });
      expect(told).toEqual([]);
      media.calls = {
        call: (id) => (id === CALL ? { up: true, records: true } : undefined),
        recording: (event) => {
          told.push(event);
          return Promise.resolve();
        },
        partNamed: () => false,
        partCut: () => false,
      };
      const started: PhoneCallEvent = { type: "part_started", call: CALL, part: "p", sequence: 1, offsetMs: 9000, gapMs: 4000 };
      await media.phoneCallEvent(started);
      await media.phoneCallEvent({ type: "listen_feed", call: CALL, session: "s-2", track: "t-2" });
      await media.phoneCallEvent({ type: "stream_lost", call: CALL });
      await media.phoneCallEvent({ type: "stream_lost", call: "BBBBBBBBBBBBBBBBBBBBBB" });
      expect(told).toEqual([started, { type: "stream_lost", call: CALL }]);
      expect(feeds).toEqual([`${CALL} s-2`, `${CALL} down`]);
      expect(media.ops.take(Date.now())).toBe(true);
    });
  });
});
