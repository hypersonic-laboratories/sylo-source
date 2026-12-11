// A write to Google Sheets, Docs and Drive, end to end in an account's Sylo in workerd (commands spec, rule 149): after a read of outside content a write runs when every text it puts down is made of words the
// person said, is refused with nothing sent when any other text is among them, and the person's next message lifts the hold. No app is connected in this world, so a write that
// gets past the check ends at the line REACHED names (connector-write-wire.fixture.ts), which each test asserts of the write itself: not being refused is not the same as reaching the app.

import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRIVE, REACHED, SHEETS } from "./connector-write-wire.fixture.ts";
import { REFUSED, WEB, wireWorld } from "./notion-write-wire.fixture.ts";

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

describe("a write to the person's Google Sheets, Docs and Drive after a read", () => {
  it("adds a row of the person's own words after the web was read: milk and eggs", async () => {
    const { device } = await open();
    const { results } = await turn(device, "look up the hours, then add milk and eggs to my budget sheet", [{ commands: [WEB] }, { commands: [SHEETS.own] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("adds a row of the person's own words after their sheets were searched", async () => {
    const { device } = await open();
    const { results } = await turn(device, "find my budget sheet and add milk and eggs", [{ commands: [SHEETS.look] }, { commands: [SHEETS.own] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("saves a file under the name the person typed, a stop in it and all, after a Drive search: Packing list.txt", async () => {
    const { device } = await open();
    const { results } = await turn(device, "find my packing files and save my list as Packing list.txt with passport, charger in it", [
      { commands: [DRIVE.look] },
      { commands: [DRIVE.named] },
    ]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);
});
