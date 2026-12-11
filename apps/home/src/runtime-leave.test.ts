// Your Sylo leaving the person's computer for the cloud, at the computer, end to end in the workerd a home ships (docs/specs/home/v1.md, rules 65
// and 68): the runtime holds for the leave and, at its statement's end, reads the chain from the relay once before it lets go, as a leave the window
// never committed does; once a head it pinned names no home after it, from the relay as it passes it on or read after the keeper's `not_home`, it
// drops every key, never lets go and refuses the agent's `stay`. What it does with a `not_home` no head confirms is runtime-leave-doubt.test.ts's.

import { rmSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, it } from "vitest";
import { leaving, logged, past, readyAfterLeaving } from "./test-leave.ts";
import { buildOnce, type Home, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

// Each case waits for its statement to end, so they run side by side, each on a home of its own.
describe.concurrent("a leave for the cloud, at the computer", () => {
  const root = testRoot();
  let built: ReturnType<typeof buildOnce>;
  const homes: Home[] = [];

  beforeAll(() => {
    built = buildOnce(root);
  }, 60_000);

  afterAll(async () => {
    for (const home of homes) {
      await home.stop();
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("reads the chain once at the statement's end, and lets go while no head without the home came", async ({ expect }) => {
    const { home, ends } = await leaving(root, built, homes);
    const asked = home.relay.of("heads_get").length;
    await past(ends);
    await until(() => logged(home, "home.leave", "stayed").length === 1, 20_000, "the hold's end");
    expect(home.relay.of("heads_get").length).toBeGreaterThan(asked);
    expect(logged(home, "home.leave", "looked")).toEqual([{ event: "home.leave", step: "looked", read: 1 }]);
    await until(() => readyAfterLeaving(home), 10_000, "ready again");
  }, 60_000);

  it("drops its keys and never lets go once the relay passed it the head without the home, and refuses the agent's stay", async ({ expect }) => {
    const { home, ends, move } = await leaving(root, built, homes);
    const { world, relay } = home;
    // The head the window posted, which the relay passes on before it refuses the tunnel (rule 11).
    relay.send({ type: "head", head: encodeBase64url(world.homeOff()) });
    relay.send({ type: "relay_error", code: "not_home" });
    await until(() => logged(home, "home.leave", "gone").length > 0, 10_000, "the leave gone");
    expect(logged(home, "home.leave", "gone")).toEqual([{ event: "home.leave", step: "gone" }]);
    expect(home.logs().filter((line) => line.event === "keys.dropped" && line.reason === "moved")).toHaveLength(1);
    await past(ends);
    expect(logged(home, "home.leave", "stayed")).toEqual([]);
    expect(readyAfterLeaving(home)).toBe(false);
    expect(await move({ step: "stay" })).toBe(409);
    expect(logged(home, "home.leave", "stayed")).toEqual([]);
  }, 60_000);

  it("reads the chain on the keeper's not_home and, its head without the home pinned, never lets go", async ({ expect }) => {
    const { home, ends } = await leaving(root, built, homes);
    const { world, relay } = home;
    // The head is stored while the tunnel is down: the next tunnel's proof is refused, and the chain read from the relay says why (rule 68).
    world.homeOff();
    relay.drop();
    await until(() => logged(home, "home.leave", "gone").length > 0, 15_000, "the leave gone");
    expect(home.logs().some((line) => line.event === "home.keeper" && line.op === "tunnel_proof" && line.code === "not_home")).toBe(true);
    await past(ends);
    expect(logged(home, "home.leave", "stayed")).toEqual([]);
    expect(readyAfterLeaving(home)).toBe(false);
  }, 60_000);
});
