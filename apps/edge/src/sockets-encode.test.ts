import { decodeServerFrame, encodeServerFrame, FrameError } from "@sylo/protocol/client/codec";
import { type ServerFrame, SOURCES_MINOR, VIEW_HANDS_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { encodeViewFrame } from "./sockets.ts";

/** A connection that speaks `minor`: all `encodeViewFrame` reads of it is its attachment. */
function speaking(minor: number): WebSocket {
  return { deserializeAttachment: () => ({ phase: "open", role: "client", minor }) } as unknown as WebSocket;
}

const SEALED: ServerFrame = {
  type: "view_offer",
  requestId: "req-1",
  runId: "run-7",
  view: "view-1",
  session: "s".repeat(43),
  expires: 1_791_300_060_000,
  ice: [],
  iceExpires: 1_791_307_200_000,
  sealed: true,
};
const GRANTED: ServerFrame = { ...SEALED, hands: "AQIDBAUGBwg" };

describe("a frame as text for a connection (rule 766)", () => {
  it("the codec alone refuses the sealed offer's grant for a connection below its minor, so the offer would never be sent", () => {
    expect(() => encodeServerFrame(GRANTED, VIEW_HANDS_MINOR - 1)).toThrow(FrameError);
  });

  it("gives a connection below the grant's minor the sealed offer without the grant, which it reads", () => {
    for (const minor of [VIEW_HANDS_MINOR - 1, 112]) {
      const text = encodeViewFrame(speaking(minor), GRANTED);
      expect(JSON.parse(text)).not.toHaveProperty("hands");
      expect(decodeServerFrame(text)).toEqual({ ok: true, frame: SEALED });
    }
  });

  it("gives a connection of the grant's minor the offer with it", () => {
    const text = encodeViewFrame(speaking(VIEW_HANDS_MINOR), GRANTED);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame: GRANTED });
  });

  it("leaves a frame with no member the connection lacks as it was", () => {
    expect(encodeViewFrame(speaking(112), SEALED)).toBe(encodeServerFrame(SEALED, 112));
  });

  it("is no general stand-in for the codec: a sensitive fact below its minor is still refused, never sent without its mark", () => {
    const note: ServerFrame = { type: "note", note: 12, version: 1, at: 1_791_300_000_000, by: "you", text: "Allergic to penicillin", sensitive: true };
    expect(() => encodeServerFrame(note, SOURCES_MINOR - 1)).toThrow(FrameError);
    expect(() => encodeViewFrame(speaking(SOURCES_MINOR - 1), note)).toThrow(FrameError);
  });
});
