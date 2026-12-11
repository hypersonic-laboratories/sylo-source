// A page names the turn that wrote each of your Sylo's messages (client protocol, rule 172, capability `page_turns`): the member is on a page for a
// connection that said the capability, and lowered away for one that did not, so an older client never meets a member it refuses.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, type ServerFrame } from "./frames.ts";

const AT = Date.UTC(2026, 10, 7, 12, 0, 0);
const page: ServerFrame = {
  type: "messages_page",
  requestId: "r-1",
  messages: [
    { seq: 1, at: AT, from: "person", text: "Find flights", clientMessageId: "c-1" },
    { seq: 2, at: AT, from: "sylo", text: "On it, checking prices.", messageId: "m-1", turn: "t-1" },
    { seq: 3, at: AT, from: "sylo", text: "The cheapest is Lisbon.", messageId: "m-2", turn: "t-1" },
    { seq: 4, at: AT, from: "sylo", text: "Report.", messageId: "m-3", runId: "run-1" },
  ],
  found: true,
  moreBefore: false,
  moreAfter: false,
};
const SPEAKS = { minor: 273, caps: new Set(["page_turns"]) };
const SILENT = { minor: 273, caps: new Set<string>() };

describe("page_turns", () => {
  it("is a named capability with a lowering and no minor", () => {
    expect(CAPS.page_turns).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("page_turns");
  });

  it("names the turn on a page for a connection that speaks it, and round-trips", () => {
    const wire = encodeServerFrame(page, SPEAKS);
    expect(JSON.parse(wire).messages.map((message: { turn?: string }) => message.turn)).toEqual([undefined, "t-1", "t-1", undefined]);
    expect(decodeServerFrame(wire)).toEqual({ ok: true, frame: page });
  });

  it("leaves the turn off a page for a connection that does not, whatever its minor", () => {
    for (const speech of [SILENT, 273, 30]) {
      const wire = encodeServerFrame(page, speech);
      expect(wire, String(speech)).not.toContain('"turn"');
      expect(decodeServerFrame(wire).ok).toBe(true);
    }
  });

  it("lowers only a page, only the turn, and keeps the rest of every message", () => {
    const lowered = forCaps(page, new Set());
    expect(lowered).toMatchObject({
      type: "messages_page",
      messages: [{ seq: 1 }, { seq: 2, text: "On it, checking prices.", messageId: "m-1" }, { seq: 3 }, { runId: "run-1" }],
    });
    const other: ServerFrame = { type: "message", seq: 2, at: AT, from: "sylo", text: "ok", messageId: "m-1", turn: "t-1" };
    expect(forCaps(other, new Set())).toBe(other);
  });

  it("refuses a turn on a person's message of a page", () => {
    const person = { ...(page as { messages: object[] }).messages[0], turn: "t-1" };
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...page, messages: [person] })).ok).toBe(false);
  });
});
