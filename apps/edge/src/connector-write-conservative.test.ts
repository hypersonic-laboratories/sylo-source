// A write to a connected app at the level `conservative`, end to end in an account's Sylo in workerd (commands spec, rules 72, 74 and 149): no draft waits for a yes on a
// device. A turn that read nothing writes with no card; one that read outside content is held in chat for words that are not the person's, with no card; and the person's next
// message lifts the hold, with no card either. No app is connected in this world, so a write that gets past the check ends at the line REACHED names (connector-write-wire.fixture.ts).

import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { REPLY_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REACHED, TODOIST } from "./connector-write-wire.fixture.ts";
import { REFUSED, wireWorld } from "./notion-write-wire.fixture.ts";
import type { TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => undefined }));

// The web as the tests' own: one page of results, so a turn can read outside content.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => Promise.resolve([{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }]),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const { open, turn } = wireWorld({
  wire,
  routeFetch: (route) => {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => route(input, init) ?? real(input, init));
  },
});

/** The person asks to be asked before things are done (the level `conservative`), as their device does. */
async function beAsked(device: Device, person: TestPerson): Promise<void> {
  const level = (await (await connect(person.name)).open(0, REPLY_MINOR)).find((frame) => frame.type === "autonomy");
  if (level?.type !== "autonomy") {
    throw new Error("no autonomy in the sync");
  }
  device.send({ type: "autonomy_set", opId: "level-1", level: "conservative", version: level.version, store: level.store });
  await device.until((frame) => frame.type === "autonomy_result" && frame.opId === "level-1");
}

const cardsIn = (frames: readonly ServerFrame[]): number => frames.filter((frame) => frame.type === "confirm_card").length;

describe("a write to a connected app at the level `conservative`", () => {
  it("opens no card for a draft in a turn that read nothing: it reaches the app", async () => {
    const { person, device } = await open();
    await beAsked(device, person);
    const { results, frames } = await turn(device, "add buy milk to my Todoist", [{ commands: [TODOIST.own] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
    expect(cardsIn(frames)).toBe(0);
  }, 100_000);
});
