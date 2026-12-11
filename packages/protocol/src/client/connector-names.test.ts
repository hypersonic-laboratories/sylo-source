// A connector's name in the connectors frame (capability `connector_names`, change `changes/connector_names.md`): sent to a connection that said it, lowered away
// for one that did not, and held to one line of display text.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { MAX_CONNECTOR_NAME, type ServerFrame } from "./frames.ts";

const SAYS = { minor: CAPS_MINOR, caps: new Set(["connector_names"]) };
const frame = (name: string): ServerFrame => ({
  type: "connectors",
  connectors: [
    { id: "gmail", offered: true, backend: "native", levels: ["read"], move: "off", name: "Gmail" },
    { id: "notes-later", offered: false, move: "off", name },
  ],
});

describe("connector_names", () => {
  it("is a named capability the build says in its hello", () => {
    expect(ADVERTISED_CAPS).toContain("connector_names");
  });

  it("names each connector to a connection that said it, and to no other", () => {
    const named = JSON.parse(encodeServerFrame(frame("Notes Later"), SAYS));
    expect(named.connectors.map((connector: { name?: string }) => connector.name)).toEqual(["Gmail", "Notes Later"]);
    const unnamed = JSON.parse(encodeServerFrame(frame("Notes Later"), CAPS_MINOR));
    expect(unnamed.connectors).toEqual([
      { id: "gmail", offered: true, backend: "native", levels: ["read"], move: "off" },
      { id: "notes-later", offered: false, move: "off" },
    ]);
  });

  it("is one line of display text, no longer than its bound", () => {
    const decoded = (name: string) => decodeServerFrame(encodeServerFrame(frame(name), SAYS));
    expect(decoded("N".repeat(MAX_CONNECTOR_NAME))).toMatchObject({ ok: true, frame: { type: "connectors" } });
    for (const name of ["N".repeat(MAX_CONNECTOR_NAME + 1), "Notes\nLater", " Notes", ""]) {
      expect(() => encodeServerFrame(frame(name), SAYS), JSON.stringify(name)).toThrow();
    }
  });
});
