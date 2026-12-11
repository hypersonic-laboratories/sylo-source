// A task added in Todoist and Google Tasks, end to end in an account's Sylo in workerd (commands spec, rule 149): after a read of outside content a write runs when every text it puts down is made of words the
// person said, is refused with nothing sent when any other text is among them, and the person's next message lifts the hold. No app is connected in this world, so a write that
// gets past the check ends at the line REACHED names (connector-write-wire.fixture.ts), which each test asserts of the write itself: not being refused is not the same as reaching the app.

import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GOOGLE_TASKS, REACHED, TODOIST } from "./connector-write-wire.fixture.ts";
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

describe("a task added in the person's Todoist and Google Tasks after a read", () => {
  it("adds the person's own words after their Todoist was read: buy milk", async () => {
    const { device } = await open();
    const { results } = await turn(device, "check my tasks and add buy milk", [{ commands: [TODOIST.look] }, { commands: [TODOIST.own] }]);
    expect(results).toHaveLength(2);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("adds it to Google Tasks after the web was read", async () => {
    const { device } = await open();
    const { results } = await turn(device, "look up the hours, then add buy milk to my tasks", [{ commands: [WEB] }, { commands: [GOOGLE_TASKS.own] }]);
    expect(results).toHaveLength(2);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("completes a task by its id in a turn that read nothing, since a task of the person's own is theirs", async () => {
    const { device } = await open();
    const { results } = await turn(device, "mark buy milk done in Todoist and in Google Tasks", [
      { commands: [TODOIST.complete] },
      { commands: [GOOGLE_TASKS.complete] },
    ]);
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result).toContain(REACHED);
      expect(result).not.toContain(REFUSED);
    }
  }, 100_000);
});
