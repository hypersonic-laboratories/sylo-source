// What it costs to keep more than the plan gives rides on the usage frame (client protocol, rule 780, capability `storage_overage`): a connection that did
// not say the capability is sent the frame without `overage`, which is the frame a 1.273 client already parses.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { forCaps, type ServerFrame } from "./frames.ts";

const held: ServerFrame = { type: "usage", requestId: "req-1", used: 6, limit: 5, overage: { bytes: 1, monthly: 8, balance: 0, held: true } };
const SILENT = { minor: 273, caps: new Set<string>() };
const plain: ServerFrame = { type: "usage", requestId: "req-1", used: 3, limit: 5 };

describe("capability storage_overage", () => {
  it("is a named capability", () => {
    expect(Object.keys(CAPS)).toContain("storage_overage");
  });

  it("leaves overage off a usage frame for a connection that did not say it, and the frame still parses", () => {
    const lowered = forCaps(held, new Set());
    expect(lowered).not.toHaveProperty("overage");
    expect(lowered).toMatchObject({ used: 6, limit: 5 });
    expect(decodeServerFrame(encodeServerFrame(held, SILENT)).ok).toBe(true);
  });

  it("keeps it on the wire for a connection that said it", () => {
    expect(encodeServerFrame(held, { minor: 273, caps: new Set(["storage_overage"]) })).toContain('"overage"');
  });

  it("keeps it for a connection that did, and sends a frame with none unchanged", () => {
    expect(forCaps(held, new Set(["storage_overage"]))).toBe(held);
    expect(forCaps(plain, new Set())).toBe(plain);
  });

  it("refuses overage on a frame that has no used", () => {
    const wire = JSON.stringify({ v: 1, type: "usage", requestId: "req-1", overage: { bytes: 1, monthly: 0, balance: 0, held: false } });
    expect(decodeServerFrame(wire).ok).toBe(false);
  });
});
