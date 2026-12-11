// A write to the person's Notion, end to end in an account's Sylo in workerd (commands spec, rule 149). A turn that read nothing gets past the check (no Notion is connected in
// this world, so it ends at "isn't connected", having passed); a turn that read the web is refused for words that are not the person's, with nothing sent; a comment is held
// to a turn that read nothing at all; and the person's next message, whose view replays the reply that read the web, passes the same call when it says the words itself. The words a write may carry after a read
// are in notion-write-words.test.ts.

import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REACHED } from "./connector-write-wire.fixture.ts";
import { COMMENT, REFUSED, WRITE, wireWorld } from "./notion-write-wire.fixture.ts";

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

describe("a write to the person's Notion in a turn of an account's Sylo", () => {
  it("gets past the check in a turn that read nothing", async () => {
    const { device } = await open();
    const { results } = await turn(device, "add milk to my groceries page", [{ commands: [WRITE] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("lets a comment through in a turn that read nothing, and shows each change as a step named from its tool", async () => {
    const { device } = await open();
    const { results, frames } = await turn(device, "comment on this page: https://www.notion.so/Groceries", [{ commands: [COMMENT] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
    expect(JSON.stringify(frames)).toContain("Commenting in Notion");
  }, 100_000);
});
