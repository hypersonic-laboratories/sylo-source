// Whether the Library's count of documents is a limit rides on the usage frame (client protocol, rule 430, capability `docs_in_drive`): a connection that did not
// say the capability is sent the frame without `docsInDrive`, which is the frame a 1.273 client already parses, and so reads the limits as it always did.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { forCaps, type ServerFrame } from "./frames.ts";

const flipped: ServerFrame = { type: "usage", requestId: "req-1", used: 6, limit: 7, docsInDrive: true };
const plain: ServerFrame = { type: "usage", requestId: "req-1", used: 3, limit: 5 };

describe("capability docs_in_drive", () => {
  it("is a named capability with no minor, advertised", () => {
    expect(CAPS.docs_in_drive).not.toHaveProperty("minor");
    expect(ADVERTISED_CAPS).toContain("docs_in_drive");
  });

  it("leaves docsInDrive off a usage frame for a connection that did not say it, and the frame still parses", () => {
    const lowered = forCaps(flipped, new Set());
    expect(lowered).not.toHaveProperty("docsInDrive");
    expect(lowered).toMatchObject({ used: 6, limit: 7 });
    expect(decodeServerFrame(encodeServerFrame(flipped, { minor: 273, caps: new Set<string>() })).ok).toBe(true);
    expect(JSON.parse(encodeServerFrame(flipped, { minor: 273, caps: new Set<string>() }))).not.toHaveProperty("docsInDrive");
  });

  it("keeps it on the wire for a connection that said it, and sends a frame with none unchanged", () => {
    expect(JSON.parse(encodeServerFrame(flipped, { minor: 273, caps: new Set(["docs_in_drive"]) }))).toMatchObject({ docsInDrive: true });
    expect(forCaps(flipped, new Set(["docs_in_drive"]))).toBe(flipped);
    expect(forCaps(plain, new Set())).toBe(plain);
  });

  it("refuses docsInDrive on a frame that has no used, and any value but true", () => {
    const bare = JSON.stringify({ v: 1, type: "usage", requestId: "req-1", docsInDrive: true });
    expect(decodeServerFrame(bare).ok).toBe(false);
    const no = JSON.stringify({ v: 1, type: "usage", requestId: "req-1", used: 1, limit: 2, docsInDrive: false });
    expect(decodeServerFrame(no).ok).toBe(false);
  });
});
