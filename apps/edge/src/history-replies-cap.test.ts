// Capability `history_replies` (client protocol, change `history_replies`) is said by a Sylo that reads the answers: the told pass runs in every object.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect } from "./test-device.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** The capabilities the welcome names, to a device that asked for a deep import with answers. */
async function welcomed(name: string): Promise<readonly string[]> {
  const device = await connect(name);
  const frames = await device.open(0, CAPS_MINOR, "test/1.0", ["history_import", "history_replies"]);
  return frames.flatMap((frame) => (frame.type === "welcome" ? (frame.caps ?? []) : []));
}

describe("history_replies in the welcome", () => {
  it("is said, where the import's reading keeps what the other side told the person", async () => {
    const caps = await welcomed("history-replies");
    expect(caps).toContain("history_import");
    expect(caps).toContain("history_replies");
  });
});
