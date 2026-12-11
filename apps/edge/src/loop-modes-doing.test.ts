// A turn reads no reply after it: a turn that wrote "On it, searching Google Flights now." and ended with no command ends there, no model is asked what the
// reply said and no more turn is opened.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabelModel } from "./note-labels.ts";
import { connect } from "./test-device.ts";
import { replied } from "./test-replied.ts";

const PROMISE = "On it, searching Google Flights now.";

const world = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  /** The instructions the turn's own model was asked under, after a turn, with the reply each read. */
  asks: [] as { readonly system: string; readonly user: string }[],
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => world.streamFn,
  labelModel: (): LabelModel => async (request) => {
    if (!request.system.startsWith("You read one text a person's Sylo")) {
      return { costUsd: 0 };
    }
    world.asks.push({ system: request.system, user: request.user });
    // A yes only to the question about work under way, for the reply that says it is searching.
    const doing = request.system.includes('{"doing":true}') && request.user.includes("searching Google Flights");
    return { text: doing ? '{"doing":true}' : '{"doing":false,"standing":false}', costUsd: 0.00001 };
  },
}));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
  world.streamFn = undefined;
  world.asks = [];
});

describe("a reply that says work is under way, in a turn that ran no command", () => {
  it("is not asked about once the turn is over, and no more turn is opened", { timeout: 40_000 }, async () => {
    const model = scriptedModel([{ text: [PROMISE] }, { commands: ["sylo note list"] }, { text: [""] }]);
    world.streamFn = model.streamFn;
    const device = await connect("modes-doing-lab", modes);
    await device.open(0, PROTOCOL_MINOR);
    device.send({ type: "send", clientMessageId: "m-1", text: "find me the cheapest round trip on Google Flights from Denver to Madrid" });
    await replied(device, PROMISE);
    // the ask used to follow the turn's end; give it time to come
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await device.drain();
    expect(world.asks).toEqual([]);
    expect(model.calls).toHaveLength(1);
  });
});
