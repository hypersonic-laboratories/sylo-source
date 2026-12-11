// Every connector of the table is named in the `connectors` frame (capability `connector_names`), so each name must pass that frame's bound: one line of at most
// `MAX_CONNECTOR_NAME`, which encodes. A longer or multi-line name fails here rather than making the frame refuse to encode.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeServerFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { MAX_CONNECTOR_NAME } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { CONNECTORS } from "./providers.ts";

const SAYS = { minor: CAPS_MINOR, caps: new Set(["connector_names"]) };

describe("the table's names in the connectors frame", () => {
  const entries = [...CONNECTORS.values()];

  it("lists some connector", () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(entries.map((entry) => [entry.id, entry.name] as const))("names %s in one line the frame encodes", (id, name) => {
    expect(name.length).toBeGreaterThan(0);
    expect(name.length).toBeLessThanOrEqual(MAX_CONNECTOR_NAME);
    expect(name).not.toMatch(/[\r\n]/u);
    const wire = encodeServerFrame({ type: "connectors", connectors: [{ id, offered: false, move: "off", name }] }, SAYS);
    expect(decodeServerFrame(wire)).toMatchObject({ ok: true, frame: { connectors: [{ id, name }] } });
  });
});
