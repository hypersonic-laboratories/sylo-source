// A leave for the cloud meeting a `not_home` no head confirms, end to end in the workerd a home ships (docs/specs/home/v1.md, rules 65 and 68): the
// keeper refusing its tunnel proofs `not_home` while the chain still names the computer (as it does for a chain it couldn't read), the keeper out of
// reach, or the relay refusing the tunnel `not_home` on a chain it couldn't read. The runtime reads the chain where it is told `not_home`, finds no
// head without the home, keeps its keys and its hold, and lets go at the statement's end as any leave the window never committed does.

import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, type ExpectStatic, it } from "vitest";
import { leaving, logged, past, readyAfterLeaving } from "./test-leave.ts";
import { buildOnce, type Home, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

describe.concurrent("a leave told `not_home` with no head to show for it", () => {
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

  /** The keeper refuses the next tunnel's proof with `refusal` while the chain still names the computer; `doubts` when that has the chain read. */
  async function refusedBy(refusal: { readonly status: number; readonly code: string }, doubts: boolean, expect: ExpectStatic): Promise<void> {
    const { home, ends } = await leaving(root, built, homes);
    const { keeper, relay } = home;
    keeper.refuse = refusal;
    const asked = relay.of("heads_get").length;
    relay.drop();
    await until(
      () => home.logs().some((line) => line.event === "home.keeper" && line.op === "tunnel_proof" && line.code === refusal.code),
      15_000,
      "the refused proof",
    );
    if (doubts) {
      await until(() => relay.of("heads_get").length > asked, 10_000, "the chain read");
      expect(logged(home, "home.leave", "doubt")).toEqual([{ event: "home.leave", step: "doubt", by: "keeper" }]);
    }
    keeper.refuse = undefined;
    await past(ends);
    await until(() => logged(home, "home.leave", "stayed").length === 1, 20_000, "the hold's end");
    expect(logged(home, "home.leave", "gone")).toEqual([]);
    expect(home.logs().some((line) => line.event === "keys.dropped" && line.reason === "moved")).toBe(false);
  }

  it("is never gone on the keeper's not_home with the chain still naming the computer, which it reads to see", async ({ expect }) => {
    await refusedBy({ status: 409, code: "not_home" }, true, expect);
  }, 60_000);

  it("is never gone, and reads nothing, on the keeper out of reach", async ({ expect }) => {
    await refusedBy({ status: 503, code: "unavailable" }, false, expect);
  }, 60_000);

  it("is never gone on the relay's not_home with no head after it", async ({ expect }) => {
    const { home, ends } = await leaving(root, built, homes);
    const { relay } = home;
    const asked = relay.of("heads_get").length;
    relay.send({ type: "relay_error", code: "not_home" });
    await until(() => relay.of("heads_get").length > asked, 10_000, "the chain read on a tunnel of its own");
    expect(logged(home, "home.leave", "doubt")).toEqual([{ event: "home.leave", step: "doubt", by: "relay" }]);
    await past(ends);
    await until(() => logged(home, "home.leave", "stayed").length === 1, 20_000, "the hold's end");
    expect(logged(home, "home.leave", "gone")).toEqual([]);
    expect(readyAfterLeaving(home) || relay.of("home_hello").some((frame) => frame.state === "ready")).toBe(true);
  }, 60_000);
});
