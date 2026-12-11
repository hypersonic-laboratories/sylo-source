// A reply's card as `reply-card.ts` addresses it must still be a card a device can read, whatever the size of the thread (client protocol, rule 748).
import type { Proposal } from "@sylo/cli/context";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { addressedAsReplyAll } from "./reply-card.ts";

const many = Array.from({ length: 70 }, (_, i) => `p${i}@example.com`);
const proposal = (extra: Partial<Proposal["members"]> = {}): Proposal => ({
  namespace: "mail",
  action: "send",
  kind: "send",
  connection: "conn-mail",
  card: true,
  members: { to: ["p0@example.com"], subject: "Re: All hands", text: "Thanks.", reply: "18c0000000000001", ...extra },
  thread: many,
  replyAll: { to: ["p0@example.com"], cc: many.slice(1) },
});

describe("a reply to a message with many people on it", () => {
  it("opens a card every connection can be sent", () => {
    const addressed = addressedAsReplyAll(proposal(), ["draft reply"]);
    const card: ServerFrame = {
      type: "card",
      cardId: "card-1",
      kind: "approval",
      state: "open",
      action: "AAAA",
      expires: 1_000,
      ...(addressed === undefined || addressed.leftOff.length === 0 ? {} : { leftOff: addressed.leftOff }),
    };
    expect(() => encodeServerFrame(card, { minor: PROTOCOL_MINOR, caps: new Set(["card_left_off"]) })).not.toThrow();
    expect(() => encodeServerFrame(card, PROTOCOL_MINOR)).not.toThrow();
  });

  it("names at most 40 addresses it left off, however many the model added", () => {
    const stray = Array.from({ length: 60 }, (_, i) => `x${i}@example.org`);
    expect(addressedAsReplyAll(proposal({ cc: stray }), ["draft reply"])?.leftOff).toHaveLength(40);
  });
});
