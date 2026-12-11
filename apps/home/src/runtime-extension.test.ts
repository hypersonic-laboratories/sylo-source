// The person's own Chrome and your Sylo at home, end to end in the workerd a home ships, its bundle built from this commit (client protocol,
// rules 998 and 999; the home spec, rules 70 and 71): the extension proves its channel with its session key under its hands grant, brings
// the grant in its inner hello, and names it in a `box_admit` with no proof; the runtime checks the grant's id against the proof's and the
// edge token's, then the proof with the grant against its chain, its clock and its cancel records, asks its keeper nothing (a hands grant
// opens no data), links the Chrome and answers `box_admitted`, and a browser task the person asks for then reaches that Chrome. A web grant on
// the Chrome's channel, a hands grant on a companion's, a grant the token didn't name, and one whose signer is gone end the channel `refused`;
// a grant cancelled or past its time ends it `grant_ended`; a grant cancelled while it is open tells the Chrome `box_end` first.

import { rmSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { channelAdmit } from "@sylo/protocol/box/home-link";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, buildOnce, type Frame, HOUR, type Home, modelStream, Phone, SessionKey, startHome, testRoot, World } from "./test-runtime.ts";
import { until } from "./testing.ts";

/** The worker's start a Chrome names itself by, 22 base64url characters, made at run time. */
const START = "s".repeat(22);

/** OpenRouter's event stream for a reply that runs `command`, one `sylo` call. */
function toolStream(command: string): Uint8Array {
  const calls = [{ index: 0, id: `call_0_${command.length}`, type: "function", function: { name: "sylo", arguments: JSON.stringify({ command }) } }];
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", content: null, tool_calls: calls } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 12, completion_tokens: 1, cost: 0.001 } },
  ];
  return new TextEncoder().encode(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

describe("the person's own Chrome at home", () => {
  const root = testRoot();
  let home: Home;

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root), 2000, {}, { minor: 12 });
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  /** How many releases the keeper was asked for so far. */
  const redeems = () => home.keeper.paths().filter((path) => path.startsWith("/release/v1/redeem/")).length;
  /** The codes the runtime logged for `step` on channels, from the `from`th on. */
  const codes = (step: string, from = 0) =>
    home
      .logs()
      .filter((line) => line.event === "home.channel" && line.step === step)
      .slice(from)
      .map((line) => line.code);
  const countOf = (step: string) => codes(step).length;

  /** A Chrome's channel under `grant`, its hello and its `box_admit` said: the test reads what comes back. */
  async function chrome(world: World, key: SessionKey, grant: { readonly bytes: Uint8Array; readonly id: Uint8Array }, token = grant.id): Promise<Browser> {
    const browser = await Browser.open(world, home.relay, key, grant.id, { from: "box", token });
    browser.hello(grant.bytes);
    browser.say(channelAdmit({ hostId: encodeBase64url(grant.id), start: START, windows: [], views: [], calls: true }));
    return browser;
  }

  it("links the Chrome under its hands grant, asking the keeper nothing, and a browser task the person asks for reaches it", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const exp = Date.now() + 6 * HOUR;
    const grant = world.handsGrant(key.publicKey, { exp });
    const before = redeems();
    const browser = await chrome(world, key, grant);
    const admitted = await browser.next("box_admitted");
    // The grant's end, as the cloud says it, and no welcome or challenge before it: the channel's proof was the proof (rule 998).
    expect(admitted.exp).toBe(exp);
    expect(browser.inner.map((frame) => frame.type)).toEqual(["box_admitted"]);
    expect(redeems()).toBe(before);
    expect(home.logs().some((line) => line.event === "home.channel" && line.step === "open" && line.by === "grant")).toBe(true);

    // The person's phone sees the Chrome linked and connected, under the name its grant carries.
    const phone = await Phone.open(world, relay);
    await phone.connect();
    const listed = () => {
      const hosts = phone.inner.filter((frame) => frame.type === "hosts").at(-1)?.hosts as readonly Frame[] | undefined;
      return hosts?.find((host) => host.hostId === encodeBase64url(grant.id));
    };
    await until(() => listed() !== undefined && listed()?.state !== "offline", 15_000, "the Chrome listed online");
    expect(listed()).toMatchObject({ platform: "chrome" });

    // A task that opens their browser goes to this Chrome: the box's bridge opens on its link, inside the channel (commands rule 214).
    relay.answer = (request: Frame, body: Uint8Array) => {
      if (request.role !== "turn") {
        return { status: 200, body: new TextEncoder().encode(JSON.stringify({ vectors: [] })) };
      }
      const text = Buffer.from(body).toString();
      // The plan of a message's first words is a call of its own, and the turn's first call may be asked ahead of it and let go: answer by what the request holds, never by its place.
      if (text.includes("You read the first words of a message") || text.includes('"role":"tool"')) {
        return { status: 200, body: modelStream("Opened it.") };
      }
      return { status: 200, body: toolStream('sylo task start --open --title "Example" --url https://example.com/') };
    };
    phone.say({ type: "send", clientMessageId: "chrome-1", text: "Open example.com in my browser" });
    await until(() => browser.inner.some((frame) => frame.type === "box_open"), 30_000, "the box's bridge on the Chrome's link");
    // Logs hold codes and counts: never the grant, its id or the proof.
    const logged = JSON.stringify(home.logs());
    expect(logged).not.toContain(encodeBase64url(grant.bytes));
    expect(logged).not.toContain(encodeBase64url(grant.id));
    browser.close();
    phone.close();
  }, 90_000);

  it("ends the channel refused for a web grant on the Chrome's channel, and for a hands grant on a companion's", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const web = world.grant(key.publicKey);
    const logged = countOf("refused");
    const before = redeems();
    const asChrome = await chrome(world, key, web);
    expect(await asChrome.ended()).toBe("refused");
    expect(asChrome.inner).toEqual([]);

    const hands = world.handsGrant(key.publicKey);
    const asCompanion = await Browser.open(world, relay, key, hands.id, { token: hands.id });
    asCompanion.hello(hands.bytes);
    expect(await asCompanion.ended()).toBe("refused");
    expect(asCompanion.inner).toEqual([]);
    expect(redeems()).toBe(before);
    expect(codes("refused", logged)).toEqual(["wrong_audience", "wrong_audience"]);
  }, 30_000);

  it("ends the channel refused for a grant the edge token didn't name, or with no token named at all", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const grant = world.handsGrant(key.publicKey);
    const other = world.handsGrant(key.publicKey, { exp: Date.now() + 2 * HOUR });
    const logged = countOf("refused");
    const named = await chrome(world, key, grant, other.id);
    expect(await named.ended()).toBe("refused");
    expect(named.inner).toEqual([]);

    const untold = await Browser.open(world, relay, key, grant.id, { from: "box" });
    untold.hello(grant.bytes);
    expect(await untold.ended()).toBe("refused");
    expect(codes("refused", logged)).toEqual(["wrong_intent", "wrong_intent"]);
  }, 30_000);

  it("ends the channel refused for a grant whose signer the newest head no longer lists", async () => {
    const { relay, world } = home;
    const tablet = world.join();
    relay.send({ type: "head", head: encodeBase64url(world.heads.at(-1) ?? new Uint8Array()) });
    const key = await SessionKey.create();
    const grant = world.handsGrant(key.publicKey, { by: tablet });
    relay.send({ type: "head", head: encodeBase64url(world.remove(tablet)) });
    const logged = countOf("refused");
    const browser = await chrome(world, key, grant);
    expect(await browser.ended()).toBe("refused");
    expect(codes("refused", logged)).toContain("unknown_key");
  }, 30_000);

  it("ends the channel grant_ended for a grant past its time, with nothing said on it", async () => {
    const { world } = home;
    const key = await SessionKey.create();
    const grant = world.handsGrant(key.publicKey, { nbf: Date.now() - 13 * HOUR, exp: Date.now() - HOUR });
    const logged = countOf("grant_ended");
    const browser = await chrome(world, key, grant);
    expect(await browser.ended()).toBe("grant_ended");
    expect(browser.inner).toEqual([]);
    expect(codes("grant_ended", logged)).toEqual(["expired"]);
  }, 30_000);

  it("tells an open Chrome box_end when a cancel ends its grant, then ends the channel, and ends a later one grant_ended", async () => {
    const { relay, world, keeper } = home;
    const key = await SessionKey.create();
    const grant = world.handsGrant(key.publicKey);
    const open = await chrome(world, key, grant);
    await open.next("box_admitted");
    const cancels = keeper.paths().filter((path) => path === "/backend/v1/cancels").length;
    relay.send({ type: "cancel", cancel: encodeBase64url(world.cancel({ intent: grant.id })) });
    await until(() => keeper.paths().filter((path) => path === "/backend/v1/cancels").length > cancels, 10_000, "the cancel taken");
    // Inside the channel the Chrome is told, as its connection is in the cloud, then the channel ends (rule 998).
    expect(await open.next("box_end")).toMatchObject({ reason: "ended" });
    expect(await open.ended()).toBe("ended");

    const logged = countOf("grant_ended");
    const again = await chrome(world, key, grant);
    expect(await again.ended()).toBe("grant_ended");
    expect(again.inner).toEqual([]);
    expect(codes("grant_ended", logged)).toEqual(["cancelled"]);
  }, 60_000);

  it("ends an older Chrome's channel, whose hello carries no grant, with ended, and closes a box_admit naming another grant", async () => {
    const { relay, world } = home;
    const key = await SessionKey.create();
    const grant = world.handsGrant(key.publicKey);
    const older = await Browser.open(world, relay, key, grant.id, { from: "box", token: grant.id });
    older.hello();
    expect(await older.ended()).toBe("ended");
    expect(older.inner).toEqual([]);

    const other = new World().handsGrant(key.publicKey);
    const misnamed = await Browser.open(world, relay, key, grant.id, { from: "box", token: grant.id });
    misnamed.hello(grant.bytes);
    misnamed.say(channelAdmit({ hostId: encodeBase64url(other.id), start: START }));
    expect(await misnamed.ended()).toBe("ended");
    expect(misnamed.inner.some((frame) => frame.type === "box_admitted")).toBe(false);
  }, 30_000);
});
