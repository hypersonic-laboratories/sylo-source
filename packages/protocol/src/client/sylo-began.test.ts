// When your Sylo's own storage began, as `routines` lists it (capability `sylo_began`): a time alone, sent only to a connection that said the name.
import { describe, expect, it } from "vitest";

import { ADVERTISED_CAPS, CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, PROTOCOL_MINOR, type ServerFrame, serverFrameSchema } from "./frames.ts";

const AT = Date.UTC(2026, 11, 25, 12, 0, 0);
const list = (more: object = {}): ServerFrame => ({ type: "routines", routines: [], releases: { since: AT }, ...more }) as ServerFrame;
const SPEAKS = { minor: PROTOCOL_MINOR, caps: new Set(["sylo_began"]) };
const SILENT = { minor: PROTOCOL_MINOR, caps: new Set<string>() };

describe("sylo_began", () => {
  it("is a named capability with a lowering and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.sylo_began;
    expect(entry.minor).toBeUndefined();
    expect(ADVERTISED_CAPS).toContain("sylo_began");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("sylo_began");
  });

  it("holds a time and nothing else, 0 for a storage that is older than the record of its start", () => {
    for (const good of [AT, 0]) {
      expect(serverFrameSchema.safeParse(list({ began: good })).success).toBe(true);
    }
    for (const bad of ["yesterday", -1, 1.5, { at: AT }, null]) {
      expect(serverFrameSchema.safeParse(list({ began: bad })).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("is written to a connection that speaks it and to no other, with the rest of the list as it was", () => {
    const sent = decodeServerFrame(encodeServerFrame(list({ began: AT }), SPEAKS));
    expect(sent.ok && sent.frame).toEqual(list({ began: AT }));
    for (const other of [SILENT, CAPS_MINOR]) {
      const lowered = decodeServerFrame(encodeServerFrame(list({ began: AT }), other));
      expect(lowered.ok && lowered.frame).toEqual(list());
    }
  });
});
