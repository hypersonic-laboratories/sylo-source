// The tunnel's frames of the route between two people's Sylos (the home spec, rules 77 and 78; its frame tables): each encodes as the other side reads
// it, at the minor that brought it and not before, and what a table can't say (`peer_state`'s number with `ahead` alone, `peer_list`'s pin with a
// contact's `add` alone) is refused both ways. The vectors (docs/specs/home/v1.vectors.json) hold each member missing, unknown and at its bounds.
import { describe, expect, it } from "vitest";
import { checkRelayFrame, encodeRelayFrame, HOME_SPEC_MINOR, PEER_BY_MINOR, PEERS_MINOR, type ToHomeFrame, type ToRelayFrame } from "./frames.ts";

const ACCOUNT = "A".repeat(43);
const ID = "B".repeat(22);

const TO_HOME: readonly ToHomeFrame[] = [
  { type: "peer_item", from: ACCOUNT, at: 5, item: "AAAA", pin: "AAAA", first: "AAAA", line: ["AAAA", "BBBB"], cards: ["CCCC"] },
  { type: "peer_card", id: 7, code: "no_contact" },
  { type: "peer_card", id: 7, pin: "AAAA", first: "AAAA", line: [], card: "CCCC", own: "DDDD" },
  { type: "peer_put_result", id: 7, answer: "held" },
  { type: "peer_put_result", id: 7, answer: "stale_key", card: "CCCC", first: "AAAA", line: ["AAAA"] },
  { type: "peer_put_result", id: 7, answer: "refused", code: "reach_limit" },
  { type: "peer_self", at: 9, restricted: false, termsOk: true, testPeers: [ACCOUNT], card: "CCCC" },
  { type: "peer_self", at: 9, restricted: false, termsOk: true, testPeers: [], blocked: [ACCOUNT], more: true },
];

const TO_RELAY: readonly ToRelayFrame[] = [
  { type: "peer_ack", from: ACCOUNT, id: ID, outcome: "unknown_key" },
  { type: "peer_ready", id: 1, to: ACCOUNT },
  { type: "peer_put", id: 1, to: ACCOUNT, item: "AAAA" },
  { type: "peer_state", account: ACCOUNT, state: "moved" },
  { type: "peer_state", account: ACCOUNT, state: "ahead", n: 4, line: ACCOUNT },
  { type: "peer_list", list: "contacts", op: "add", account: ACCOUNT, pin: "AAAA" },
  { type: "peer_list", list: "blocked", op: "remove", account: ACCOUNT },
  { type: "peer_snapshot", part: 0, last: true, contacts: [ACCOUNT], pins: ["AAAA"], states: ["moved"], blocked: [ACCOUNT], muted: [] },
];

describe("the route's frames on the tunnel", () => {
  it("encode as the other side reads them, at the minor that brought them", () => {
    expect([PEERS_MINOR, PEER_BY_MINOR]).toEqual([29, HOME_SPEC_MINOR]);
    for (const frame of TO_HOME) {
      const checked = checkRelayFrame("to_home", PEERS_MINOR, encodeRelayFrame("to_home", frame, PEERS_MINOR));
      expect(checked, frame.type).toEqual({ ok: true, frame });
    }
    for (const frame of TO_RELAY) {
      const checked = checkRelayFrame("to_relay", PEERS_MINOR, encodeRelayFrame("to_relay", frame, PEERS_MINOR), "open");
      expect(checked, frame.type).toEqual({ ok: true, frame });
    }
  });

  it("say which answer to a put is the relay's own only from the minor that brought it", () => {
    const frame: ToHomeFrame = { type: "peer_put_result", id: 7, answer: "busy", by: "relay" };
    expect(checkRelayFrame("to_home", PEER_BY_MINOR, encodeRelayFrame("to_home", frame, PEER_BY_MINOR))).toEqual({ ok: true, frame });
    expect(() => encodeRelayFrame("to_home", frame, PEER_BY_MINOR - 1)).toThrow();
  });

  it("are never sent on a tunnel of an earlier minor, nor read there", () => {
    for (const frame of TO_HOME) {
      expect(() => encodeRelayFrame("to_home", frame, PEERS_MINOR - 1), frame.type).toThrow();
      expect(checkRelayFrame("to_home", PEERS_MINOR - 1, encodeRelayFrame("to_home", frame))).toEqual({ ok: false, code: "unknown_frame" });
    }
    for (const frame of TO_RELAY) {
      expect(() => encodeRelayFrame("to_relay", frame, PEERS_MINOR - 1), frame.type).toThrow();
      expect(checkRelayFrame("to_relay", PEERS_MINOR - 1, encodeRelayFrame("to_relay", frame), "open"), frame.type).toEqual({
        ok: false,
        code: "unknown_frame",
      });
    }
  });

  it("refuse what their tables can't say, both ways: a number without `ahead`, a pin on a block, a contact's add with no pin", () => {
    const wrong = [
      { type: "peer_state", account: ACCOUNT, state: "ok", n: 1, line: ACCOUNT },
      { type: "peer_state", account: ACCOUNT, state: "ahead" },
      { type: "peer_list", list: "blocked", op: "add", account: ACCOUNT, pin: "AAAA" },
      { type: "peer_list", list: "contacts", op: "add", account: ACCOUNT },
      { type: "peer_list", list: "contacts", op: "remove", account: ACCOUNT, pin: "AAAA" },
      { type: "peer_snapshot", part: 0, last: true, contacts: [ACCOUNT], pins: [], states: ["ok"], blocked: [], muted: [] },
    ] as unknown as readonly ToRelayFrame[];
    for (const frame of wrong) {
      expect(() => encodeRelayFrame("to_relay", frame), JSON.stringify(frame)).toThrow();
      expect(checkRelayFrame("to_relay", PEERS_MINOR, JSON.stringify({ v: 1, ...frame }), "open")).toEqual({ ok: false, code: "invalid_frame" });
    }
    // Half of what the relay holds for `to` is no answer, nor a refusal with it.
    const half = { v: 1, type: "peer_card", id: 2, pin: "AAAA", first: "AAAA", line: [], card: "CCCC" };
    expect(checkRelayFrame("to_home", PEERS_MINOR, JSON.stringify(half))).toEqual({ ok: false, code: "invalid_frame" });
    expect(checkRelayFrame("to_home", PEERS_MINOR, JSON.stringify({ ...half, own: "DDDD", code: "no_card" }))).toEqual({ ok: false, code: "invalid_frame" });
  });

  it("hold an envelope's 65536 bytes and a line of 256 statements within the tunnel's frame", () => {
    const item = "A".repeat(87_382);
    const frame: ToHomeFrame = {
      type: "peer_item",
      from: ACCOUNT,
      at: 1,
      item,
      pin: "A".repeat(2731),
      first: "A".repeat(2731),
      line: [],
      cards: ["A".repeat(5462), "A".repeat(5462)],
    };
    expect(checkRelayFrame("to_home", PEERS_MINOR, encodeRelayFrame("to_home", frame)).ok).toBe(true);
    const line = Array.from({ length: 256 }, () => "AAAAAAAA");
    expect(checkRelayFrame("to_home", PEERS_MINOR, encodeRelayFrame("to_home", { ...frame, item: "AAAA", line })).ok).toBe(true);
    expect(() => encodeRelayFrame("to_home", { ...frame, item: "AAAA", line: [...line, "AAAA"] })).toThrow();
  });
});
