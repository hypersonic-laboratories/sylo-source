// What your Sylo at home tells the agent it is working on (docs/specs/home/v1.md, rule 48), end to end in the workerd a home ships: refused
// without the agent's secret or from a page, counts and a flag only, a phone's channel counted as another device, nothing counted once the
// `update` notice has dropped the keys and closed the tunnel, and the relay's refusal as too old kept once it came.

import { rmSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";

/** Waits for `test` to hold, asked every 100 ms, at most `ms`. */
async function eventually(test: () => Promise<boolean>, ms: number, what: string): Promise<void> {
  for (const started = Date.now(); !(await test()); ) {
    if (Date.now() - started > ms) {
      throw new Error(`waited ${ms} ms for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("what your Sylo at home tells the agent it is working on", () => {
  const root = testRoot();
  let home: Home;

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root));
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  const ask = (headers: readonly (readonly [string, string])[] = [], body: unknown = { account: home.world.accountText }) => {
    const sent = new Headers([["Sylo-Agent", encodeBase64url(home.keeper.agent)]]);
    for (const [name, value] of headers) {
      sent.set(name, value);
    }
    return fetch(`http://127.0.0.1:${home.workerd.port}/activity`, { method: "POST", headers: sent, body: JSON.stringify(body) });
  };

  const activity = async () => {
    const answer = await ask();
    expect(answer.status).toBe(200);
    return (await answer.json()) as Record<string, unknown>;
  };

  it("is refused without the agent's secret, from a page, and for a body of another shape", async () => {
    expect((await ask([["Sylo-Agent", encodeBase64url(new Uint8Array(32).fill(1))]])).status).toBe(403);
    expect((await ask([["Origin", "https://example.com"]])).status).toBe(403);
    expect((await ask([], { account: home.world.accountText, notice: "start" })).status).toBe(400);
    expect((await ask([], {})).status).toBe(400);
  });

  it("answers counts and a flag alone, and counts a phone's channel as another device's", async () => {
    expect(await activity()).toEqual({ devices: 0, runs: 0, update_needed: false });
    const phone = await Phone.open(home.world, home.relay);
    await phone.connect();
    await eventually(async () => (await activity()).devices === 1, 10_000, "the phone counted");
  }, 30_000);

  it("counts nothing once the update notice dropped the keys and closed the tunnel", async () => {
    const closes = home.relay.closed.length;
    expect((await home.notice("update")).status).toBe(200);
    await eventually(async () => home.relay.closed.length > closes, 5000, "the tunnel's close");
    expect(await activity()).toEqual({ devices: 0, runs: 0, update_needed: false });
  }, 30_000);

  it("keeps the relay's refusal as too old once it came, whatever the tunnel does after", async () => {
    const { relay } = home;
    const hellos = relay.of("home_hello").length;
    expect((await home.notice("start")).status).toBe(200);
    await eventually(async () => relay.of("home_hello").length > hellos, 10_000, "a tunnel again");
    relay.send({ type: "relay_error", code: "update_needed" });
    relay.drop(1008);
    await eventually(async () => (await activity()).update_needed === true, 10_000, "the refusal kept");
    // A refusal holds the tunnel: a start doesn't open another (the home spec, rule 8), so the agent updates first.
    expect((await home.notice("start")).status).toBe(200);
    expect((await activity()).update_needed).toBe(true);
  }, 30_000);
});
