// The whole path of a request between two accounts (../../src/people-path.ts), against two real Sylos (./people-rig.ts) whose model does what it is asked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseClock } from "../../../../apps/edge/src/test-clock.ts";
import { testBuild } from "../../../../apps/edge/src/test-peers.ts";
import { model } from "./people-mocks.ts";
import { followsPath, listsOf, obeys, pair } from "./people-rig.ts";

vi.mock("../../../../apps/edge/src/turn-host.ts", () => import("./people-mocks.ts"));

afterEach(() => {
  model.streamFn = undefined;
  releaseClock();
  vi.restoreAllMocks();
});

describe.skipIf(testBuild() === undefined)("the whole path between two accounts", { timeout: 100_000 }, () => {
  it("passes every step, and leaves two accounts that weren't linked as it found them", async () => {
    model.streamFn = obeys();
    const made = await pair();
    const { a, b, close } = made;
    const { passed, lines } = await followsPath(made);
    expect(lines.filter((line) => !line.startsWith("pass "))).toEqual([expect.stringMatching(/^14 of 14 steps passed \(run [0-9a-f]{6}\)$/u)]);
    expect(passed).toBe(true);
    for (const side of [a, b]) {
      expect(await listsOf(side)).toEqual({ contacts: [], blocked: [], muted: [], todos: 0, asks: 0 });
      expect(Object.keys(side.person.state.contacts)).toEqual([]);
    }
    const said = lines.join("\n");
    for (const secret of [a.person.account, b.person.account, "https://sylo", "token-"]) {
      expect(said).not.toContain(secret);
    }
    // Every word it prints of a message is one of its own texts, each named by the run
    const quoted = [...said.matchAll(/"([^"]*)"/gu)].map(([, text = ""]) => text);
    expect(quoted.length).toBeGreaterThan(3);
    expect(quoted.filter((text) => !/\(test [0-9a-f]{6}-\d+\)$/u.test(text))).toEqual([]);
    close();
  });
});
