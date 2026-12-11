// Your Sylo moved back to the cloud from another device while the person's computer held it (a drop: docs/specs/home/v1.md, rule 67), end to end
// in the workerd a home ships: the runtime that pins such a head with no leave of its own holds for it as for a leave past its head, drops every
// key, names that head to the agent (`/move` `dropped`), and makes the move's package under it, naming the last head that named this computer the
// home, so the computer sends the cloud its copy before anything is wiped.

import { rmSync } from "node:fs";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leaving, logged } from "./test-leave.ts";
import { buildOnce, type Home, ok, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

describe("a drop, at the computer", () => {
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

  it("holds for the head another device signed, names it to the agent, and makes the move's package under it", async () => {
    const home = await startHome(root, built);
    homes.push(home);
    const { world, relay, keeper } = home;
    const phone = await Phone.open(world, relay);
    await phone.connect();
    await until(() => home.logs().some((line) => line.event === "session.opened"), 10_000, "the session");
    const agent = async (path: string, body: Record<string, unknown>) => {
      const answer = await fetch(`http://127.0.0.1:${home.workerd.port}${path}`, {
        method: "POST",
        headers: { "Sylo-Agent": encodeBase64url(keeper.agent) },
        body: JSON.stringify({ account: world.accountText, ...body }),
      });
      return { status: answer.status, json: (await answer.json().catch(() => undefined)) as Record<string, unknown> | undefined };
    };
    expect(await agent("/move", { step: "dropped" })).toEqual({ status: 409, json: { error: "not_dropped" } });
    const homeHead = world.chain.last().head;
    // The head without the home, which the relay passes on before it refuses the tunnel (rule 11), with no leave of this computer's own.
    const head = world.homeOff();
    relay.send({ type: "head", head: encodeBase64url(head) });
    relay.send({ type: "relay_error", code: "not_home" });
    await until(() => home.logs().some((line) => line.event === "home.leave" && line.step === "dropped"), 10_000, "the drop's hold");
    expect(home.logs().filter((line) => line.event === "keys.dropped" && line.reason === "moved")).toHaveLength(1);
    const dropId = encodeBase64url(ok(world.crypto.decodeObject("bundle", head)).id);
    expect(await agent("/move", { step: "dropped" })).toEqual({ status: 200, json: { head: dropId } });
    // A drop never stays: the Sylo is the cloud's.
    expect((await agent("/move", { step: "stay" })).status).toBe(409);
    // Its package is made under that head alone, and names the last head that named this computer the home, whose device signs it.
    expect((await agent("/package", { purpose: "move", move: encodeBase64url(new Uint8Array(32).fill(7)) })).json).toEqual({ error: "not_moving" });
    const made = await agent("/package", { purpose: "move", move: dropId });
    expect(made.status).toBe(200);
    expect(made.json?.bundle).toBe(encodeBase64url(homeHead));
    expect(decodeBase64url(String(made.json?.package))?.length).toBe(16);
  }, 60_000);

  it("goes on as the drop's when another device's drop overtakes a leave of its own before its package was stored", async () => {
    const { home, move } = await leaving(root, built, homes);
    const { world, relay } = home;
    // The phone moves the Sylo back without the computer while the computer's own leave holds, its package not yet made.
    const last = world.chain.last();
    const at = Date.now() - 1000;
    const statement = ok(
      world.phone.sign("home", { account: world.account, prev: last.head, seq: last.seq + 1, from: world.mac.info().id, at }, "passcode"),
    ).signed;
    const head = ok(world.phone.signHomeHead({ chain: world.chain, statement, home: null, at })).head;
    ok(world.chain.extend(head));
    world.heads.push(head);
    relay.send({ type: "head", head: encodeBase64url(head) });
    relay.send({ type: "relay_error", code: "not_home" });
    await until(() => logged(home, "home.leave", "dropped").length > 0, 10_000, "the drop's hold");
    expect(logged(home, "home.leave", "gone")).toEqual([]);
    const dropId = encodeBase64url(ok(world.crypto.decodeObject("bundle", head)).id);
    const answer = await fetch(`http://127.0.0.1:${home.workerd.port}/move`, {
      method: "POST",
      headers: { "Sylo-Agent": encodeBase64url(home.keeper.agent) },
      body: JSON.stringify({ account: world.accountText, step: "dropped" }),
    });
    expect(await answer.json()).toEqual({ head: dropId });
    expect(await move({ step: "stay" })).toBe(409);
  }, 60_000);

  it("back online after a drop it never saw: the keeper's not_home has the chain read, and the drop's head is pinned and held for", async () => {
    // A relay of this version, which serves the chain to a runtime that can't say hello (rule 68).
    const home = await startHome(root, built, 2000, { HOME_TUNNEL_WAIT_MS: "200" }, { minor: 28 });
    homes.push(home);
    const { world, relay, keeper } = home;
    await until(() => home.logs().some((line) => line.event === "home.tunnel" && line.step === "open"), 10_000, "the tunnel");
    const agent = async (body: Record<string, unknown>) => {
      const answer = await fetch(`http://127.0.0.1:${home.workerd.port}/move`, {
        method: "POST",
        headers: { "Sylo-Agent": encodeBase64url(keeper.agent) },
        body: JSON.stringify({ account: world.accountText, ...body }),
      });
      return { status: answer.status, json: (await answer.json().catch(() => undefined)) as Record<string, unknown> | undefined };
    };
    // The head is stored while the computer is away: no relay passes it on, and the keeper's newest chain no longer names it (rule 68).
    const head = world.homeOff();
    keeper.refuse = { status: 409, code: "not_home" };
    relay.drop();
    await until(() => home.logs().some((line) => line.event === "home.leave" && line.step === "dropped"), 20_000, "the drop's hold");
    expect(relay.of("heads_get").length).toBeGreaterThan(0);
    const dropId = encodeBase64url(ok(world.crypto.decodeObject("bundle", head)).id);
    expect(await agent({ step: "dropped" })).toEqual({ status: 200, json: { head: dropId } });
  }, 60_000);
});
