// A browser's companion and your Sylo at home, end to end in the workerd a home ships, its bundle built from this commit (client protocol,
// rules 979 and 980): the browser proves its channel with its session key under its grant and brings the grant in its inner hello; the
// runtime checks the grant's id against the proof, then the proof with the grant against its chain, its clock and its cancel records, and
// only then has its keeper release the grant's keys, so the browser chats with no device's session. A grant whose id isn't the proof's, one
// past its time, one a cancel ended, one whose signer was removed and one for another account each end the channel `refused` with nothing
// asked of the keeper; an older browser's hello without a grant ends it `ended`; and what waits during the checks is bounded.

import { rmSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, buildOnce, HOUR, type Home, SessionKey, startHome, testRoot, World } from "./test-runtime.ts";
import { until } from "./testing.ts";

describe("a browser's companion at home", () => {
  const root = testRoot();
  let built: ReturnType<typeof buildOnce>;
  let home: Home;

  beforeAll(async () => {
    built = buildOnce(root);
    home = await startHome(root, built);
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  /** How many releases the keeper was asked for so far. */
  const redeems = () => home.keeper.paths().filter((path) => path.startsWith("/release/v1/redeem/")).length;
  /** The codes the runtime logged refusing channels, from the `from`th refusal on. */
  const refusals = (from = 0) =>
    home
      .logs()
      .filter((line) => line.event === "home.channel" && line.step === "refused")
      .slice(from)
      .map((line) => line.code);
  const refusedSoFar = () => refusals().length;

  it("opens a browser's channel once its grant checks out, the keeper releasing with the proof and the hash, and chats", async () => {
    const { relay, world, keeper } = home;
    const key = await SessionKey.create();
    const grant = world.grant(key.publicKey);
    const browser = await Browser.open(world, relay, key, grant.id);
    browser.hello(grant.bytes);
    const welcome = await browser.next("welcome");
    // The ticket's activation, the transcript's position, and no challenge: the channel proof is the proof (rule 950).
    const ticketed = world.chain.verifyHomeTicket({ ticket: relay.ticket ?? new Uint8Array(), now: Date.now(), last: null });
    expect(ticketed.ok && encodeBase64url(ticketed.activation)).toBe(welcome.activationKey);
    expect(welcome).toMatchObject({ latestSeq: expect.any(Number) });
    expect(welcome.challenge).toBeUndefined();
    const asked = keeper.calls.find((call) => call.path === `/release/v1/redeem/${world.accountText}`);
    expect(Object.keys(JSON.parse(asked?.body ?? "{}")).sort()).toEqual(["activation", "hash", "intent", "proof"]);

    browser.say({ type: "send", clientMessageId: "web-1", text: "Hi from the browser" });
    expect(await browser.next("ack")).toMatchObject({ clientMessageId: "web-1" });
    await until(() => browser.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("Hello from home")), 20_000, "the reply");
    // Logs hold codes and counts: never the grant, its id or the proof.
    const logged = JSON.stringify(home.logs());
    expect(logged).not.toContain(encodeBase64url(grant.bytes));
    expect(logged).not.toContain(encodeBase64url(grant.id));
    expect(home.logs().some((line) => line.event === "home.channel" && line.step === "open" && line.by === "grant")).toBe(true);
    browser.close();
  }, 60_000);

  it("ends the channel refused for a grant whose id isn't the one the proof names, before the keeper is asked", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const named = world.grant(key.publicKey);
    const brought = world.grant(key.publicKey, { exp: Date.now() + 2 * HOUR });
    const before = redeems();
    const browser = await Browser.open(world, relay, key, named.id);
    browser.hello(brought.bytes);
    expect(await browser.ended()).toBe("refused");
    expect(browser.inner).toEqual([]);
    expect(redeems()).toBe(before);
    expect(home.logs().some((line) => line.event === "home.channel" && line.step === "refused" && line.code === "wrong_intent")).toBe(true);
  }, 30_000);

  it("ends the channel refused for a grant past its time", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const grant = world.grant(key.publicKey, { nbf: Date.now() - 13 * HOUR, exp: Date.now() - HOUR });
    const logged = refusedSoFar();
    const before = redeems();
    const browser = await Browser.open(world, relay, key, grant.id);
    browser.hello(grant.bytes);
    expect(await browser.ended()).toBe("refused");
    expect(redeems()).toBe(before);
    expect(refusals(logged)).toContain("expired");
  }, 30_000);

  it("ends an open companion's channel when a cancel ends its grant, and refuses the grant after", async () => {
    const { relay, world, keeper } = home;
    const key = await SessionKey.create();
    const grant = world.grant(key.publicKey);
    const open = await Browser.open(world, relay, key, grant.id);
    open.hello(grant.bytes);
    await open.next("welcome");
    const cancels = keeper.paths().filter((path) => path === "/backend/v1/cancels").length;
    relay.send({ type: "cancel", cancel: encodeBase64url(world.cancel({ intent: grant.id })) });
    await until(() => keeper.paths().filter((path) => path === "/backend/v1/cancels").length > cancels, 10_000, "the cancel taken");
    // Inside the channel the browser is told, as a connection is in the cloud (rule 255), then the channel ends.
    expect(await open.next("companion_end")).toMatchObject({ reason: "ended" });
    expect(await open.ended()).toBe("ended");

    const before = redeems();
    const logged = refusedSoFar();
    const again = await Browser.open(world, relay, key, grant.id);
    again.hello(grant.bytes);
    expect(await again.ended()).toBe("refused");
    expect(redeems()).toBe(before);
    expect(refusals(logged)).toContain("cancelled");
  }, 60_000);

  it("ends the channel refused for a grant whose signer the newest head no longer lists", async () => {
    const { relay, world } = home;
    const tablet = world.join();
    relay.send({ type: "head", head: encodeBase64url(world.heads.at(-1) ?? new Uint8Array()) });
    const key = await SessionKey.create();
    const grant = world.grant(key.publicKey, { by: tablet });
    relay.send({ type: "head", head: encodeBase64url(world.remove(tablet)) });
    const logged = refusedSoFar();
    const before = redeems();
    const browser = await Browser.open(world, relay, key, grant.id);
    browser.hello(grant.bytes);
    expect(await browser.ended()).toBe("refused");
    expect(redeems()).toBe(before);
    expect(refusals(logged)).toContain("unknown_key");
  }, 30_000);

  it("ends the channel refused for a grant of another account", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const grant = new World().grant(key.publicKey);
    const logged = refusedSoFar();
    const before = redeems();
    const browser = await Browser.open(world, relay, key, grant.id);
    browser.hello(grant.bytes);
    expect(await browser.ended()).toBe("refused");
    expect(redeems()).toBe(before);
    expect(refusals(logged)).toContain("wrong_account");
  }, 30_000);

  it("ends an older browser's channel, whose hello carries no grant, with ended, asking the keeper nothing (rule 980)", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const grant = world.grant(key.publicKey);
    const before = redeems();
    const browser = await Browser.open(world, relay, key, grant.id);
    browser.hello();
    expect(await browser.ended()).toBe("ended");
    expect(browser.inner).toEqual([]);
    expect(redeems()).toBe(before);
  }, 30_000);

  it("ends the channel refused once what waits for the checks passes a mebibyte, before the keeper is asked", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const grant = world.grant(key.publicKey);
    const before = redeems();
    const browser = await Browser.open(world, relay, key, grant.id);
    // One frame longer than the bound, so its fragments pass it before the frame is whole.
    browser.say(`{"v":1,"type":"hello","minor":110,"afterSeq":0,"client":"${"x".repeat(1_100_000)}"}`);
    expect(await browser.ended()).toBe("refused");
    expect(redeems()).toBe(before);
    expect(home.logs().some((line) => line.event === "home.channel" && line.step === "refused" && line.code === "over_limit")).toBe(true);
  }, 30_000);

  it("ends the channel refused once more than 64 frames wait for the keeper's release", async () => {
    const { relay, world, keeper } = home;
    const key = await SessionKey.create();
    const grant = world.grant(key.publicKey);
    let release: () => void = () => undefined;
    keeper.holdRedeem = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const before = redeems();
      const browser = await Browser.open(world, relay, key, grant.id);
      browser.hello(grant.bytes);
      await until(() => redeems() > before, 10_000, "the release asked for");
      for (let count = 0; count < 70; count += 1) {
        browser.say({ type: "ping" });
      }
      expect(await browser.ended()).toBe("refused");
      expect(browser.inner).toEqual([]);
    } finally {
      keeper.holdRedeem = undefined;
      release();
    }
  }, 30_000);
});
