// A foreground turn is taught `Map` where its mode lays places out on a map (lab), as a background run is, and is not where the mode doesn't (the default).
// The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis` as it starts.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, scriptedModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect } from "./test-device.ts";
import { replied } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** What `sylo ui show --component map` answers a foreground turn of the named account. */
async function mapPageOf(name: string): Promise<string> {
  holdClock();
  const device = await connect(name, modes);
  await device.open(0, PROTOCOL_MINOR);
  const conversation = scriptedModel([{ commands: ["sylo ui show --component map"] }, { text: ["Done."] }]);
  model.streamFn = conversation.streamFn;
  device.send({ type: "send", clientMessageId: "m-1", text: "wine bars near 775 Filbert St, San Francisco" });
  await replied(device, "Done.");
  return commandResults(conversation.calls[1]?.messages ?? []).join("\n");
}

describe("a foreground turn and the map", () => {
  it("is taught Map", { timeout: 60_000 }, async () => {
    const lab = await mapPageOf("dev-map-lab");
    expect(lab).toContain("Map(");
    expect(lab).not.toContain("no map component");
  });
});
