// The runtime's asks of its relay for the route between two people's Sylos (the home spec, rule 78; ./peers.ts): each `peer_ready` and `peer_put` is
// answered under its own `id`, an answer to nothing asked is dropped, and an ask with no tunnel, no answer in time, or a tunnel that closed while it
// waited ends with none, which the sender reports `waiting`.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PeerToRelayFrame } from "../home/frames.ts";
import { HomePeerLine, PEER_ASK_MS } from "./peers.ts";

const TO = new Uint8Array(32).fill(7);

afterEach(() => {
  vi.useRealTimers();
});

function line(open = true): { readonly line: HomePeerLine; readonly sent: PeerToRelayFrame[]; readonly state: { open: boolean } } {
  const sent: PeerToRelayFrame[] = [];
  const state = { open };
  return {
    line: new HomePeerLine({
      send: (frame) => {
        if (state.open) {
          sent.push(frame);
        }
        return state.open;
      },
    }),
    sent,
    state,
  };
}

describe("the runtime's asks of its relay", () => {
  it("are answered under their own ids, whatever order the answers come in, and an answer to nothing asked is dropped", async () => {
    const { line: peers, sent } = line();
    const ready = peers.ready(TO);
    const hand = peers.hand(TO, new Uint8Array([1, 2, 3]));
    expect(sent.map((frame) => frame.type)).toEqual(["peer_ready", "peer_put"]);
    const [asked, put] = sent as [Extract<PeerToRelayFrame, { type: "peer_ready" }>, Extract<PeerToRelayFrame, { type: "peer_put" }>];
    expect(asked.id).not.toBe(put.id);
    expect(decodeBase64url(put.item)).toEqual(new Uint8Array([1, 2, 3]));
    peers.answer({ type: "peer_put_result", id: 999, answer: "held" });
    peers.answer({ type: "peer_put_result", id: put.id, answer: "busy" });
    peers.answer({ type: "peer_card", id: asked.id, code: "no_contact" });
    expect(await ready).toEqual({ type: "peer_card", id: asked.id, code: "no_contact" });
    expect(await hand).toEqual({ type: "peer_put_result", id: put.id, answer: "busy" });
  });

  it("end with no answer when no tunnel carries them, when none comes in time, and when the tunnel closes", async () => {
    const closed = line(false);
    expect(await closed.line.ready(TO)).toBeUndefined();
    expect(closed.line.tell({ type: "peer_state", account: "A".repeat(43), state: "ok" })).toBe(false);

    vi.useFakeTimers();
    const slow = line();
    const waited = slow.line.ready(TO);
    await vi.advanceTimersByTimeAsync(PEER_ASK_MS);
    expect(await waited).toBeUndefined();

    const gone = line();
    const left = gone.line.hand(TO, new Uint8Array([1]));
    gone.line.closed();
    expect(await left).toBeUndefined();
    // An answer that comes after is to nothing asked.
    gone.line.answer({ type: "peer_put_result", id: 1, answer: "held" });
  });
});
