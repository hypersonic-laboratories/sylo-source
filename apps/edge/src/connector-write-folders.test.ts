// A folder made in Dropbox and OneDrive, end to end in an account's Sylo in workerd (commands spec, rule 149): after a read of outside content a write runs when every text it puts down is made of words the
// person said, is refused with nothing sent when any other text is among them, and the person's next message lifts the hold. No app is connected in this world, so a write that
// gets past the check ends at the line REACHED names (connector-write-wire.fixture.ts), which each test asserts of the write itself: not being refused is not the same as reaching the app.

import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DROPBOX, ONEDRIVE, REACHED } from "./connector-write-wire.fixture.ts";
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

describe("a folder made in the person's Dropbox and OneDrive after a read", () => {
  it("makes the folder the person named after their Dropbox was searched: Lisbon in Trips", async () => {
    const { device } = await open();
    const { results } = await turn(device, "find my Trips folder and make a Lisbon folder in it", [{ commands: [DROPBOX.look] }, { commands: [DROPBOX.own] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("makes it in OneDrive after the web was read, the parent being a folder the person named", async () => {
    const { device } = await open();
    const { results } = await turn(device, "look up the hours, then make a Lisbon folder in my Trips", [{ commands: [WEB] }, { commands: [ONEDRIVE.own] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("makes a nested folder after a read when the person said every folder of its path", async () => {
    const { device } = await open();
    const { results } = await turn(device, "find my Trips folder and make Lisbon in Trips, then Lisbon in Trips in OneDrive", [
      { commands: [DROPBOX.look] },
      { commands: [DROPBOX.own] },
      { commands: [ONEDRIVE.own] },
    ]);
    for (const wrote of results.slice(1)) {
      expect(wrote).toContain(REACHED);
      expect(wrote).not.toContain(REFUSED);
    }
  }, 100_000);
});
