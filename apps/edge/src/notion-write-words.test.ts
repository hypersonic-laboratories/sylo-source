// The words a write to the person's Notion may carry after a read (commands spec, rule 149), end to end in an account's Sylo in workerd: a search chooses the page, and the
// write still runs when every text it puts down is made of words the person said; any other text is refused with nothing sent.

import type { StreamFn } from "@sylo/loop/agent-run";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REACHED } from "./connector-write-wire.fixture.ts";
import { LOOK, PAGE, REFUSED, WRITE, wireWorld } from "./notion-write-wire.fixture.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => undefined }));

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

describe("a write after a search of the person's Notion", () => {
  it("writes the person's own words once the search found the page: milk goes on the groceries page in one turn", async () => {
    const { device } = await open();
    const { results } = await turn(device, "find my groceries page and add milk", [{ commands: [LOOK] }, { commands: [WRITE] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);

  it("writes several lines of their own words, a bullet and a line break among them: oat milk and eggs", async () => {
    const { device } = await open();
    const lines = `sylo app draft --tool notion.append --arg page=${PAGE} --arg "text=- oat milk\\n- eggs"`;
    const { results } = await turn(device, "find my groceries page and add oat milk and eggs", [{ commands: [LOOK] }, { commands: [lines] }]);
    expect(results.at(-1)).toContain(REACHED);
    expect(results.at(-1)).not.toContain(REFUSED);
  }, 100_000);
});
