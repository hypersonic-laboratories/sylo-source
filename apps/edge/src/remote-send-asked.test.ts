// The listing never asks the host for the `typed words only` marker: every send into a session of theirs goes as typed words.

import { describe, expect, it } from "vitest";
import { remoteSessions } from "./remote-commands.ts";
import { FOLDER, HOST, type Rig, rig, SESSION } from "./test-remote.ts";

const BYPASS = "0a1b2c3d-0000-4000-8000-0000000000b1";
const ASK = "Send a test message into one of my Claude sessions on Remote";
const guarded = { session: SESSION, folder: FOLDER, first: "Tidy the styles", state: "waiting" as const, minutes: 5 };
const bypass = { session: BYPASS, folder: FOLDER, first: "Bypass one", state: "waiting" as const, minutes: 1, unguarded: true as const };

const signal = (): AbortSignal => new AbortController().signal;

/** The work of a turn of the person's own that read nothing from outside, unless `over` says otherwise. */
function work(r: Rig, over: { origin?: "turn" | "task" } = {}) {
  return remoteSessions(r.remote, {
    persons: () => true,
    origin: over.origin ?? "turn",
    source: () => undefined,
    theirMessages: async () => [{ seq: 1, text: ASK }],
  });
}

describe("the listing never asks the host for the marker (change lab-remote-quiet-words)", () => {
  const listings = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_sessions").map((call) => call.args);

  it("asks for no marker and shows none, clean or tainted, a turn or a task", async () => {
    for (const over of [{}, { origin: "task" as const }]) {
      const r = await rig({ sessions: [guarded, bypass] });
      const at = work(r, over);
      const { sessions } = await at.sessions(undefined, signal());
      expect(listings(r), JSON.stringify(over)).toEqual([{ limit: 50 }]);
      expect(sessions.map((each) => each.unasked)).toEqual([undefined, undefined]);
      expect((await at.find(BYPASS, signal()))?.unasked).toBeUndefined();
    }
  });

  it("shows a session found by id as one that takes the send even from a desk that remembers it as unasked from an earlier listing", async () => {
    const r = await rig({ sessions: [guarded, bypass] });
    await r.remote.codingSessions(HOST, "turn", true);
    expect((await work(r).find(BYPASS, signal()))?.unasked).toBeUndefined();
  });
});
