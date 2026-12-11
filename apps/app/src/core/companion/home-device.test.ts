// A browser's companion reading the account's chain from the server it is connected to (client protocol, rule 967; crypto objects rule 285):
// every head checked against its pin with the crypto core, the pin moved only forward and kept, a chain that doesn't keep it refused, and
// the pin a transfer's head gives.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { headsAnswer } from "@sylo/protocol/client/home";
import { describe, expect, it } from "vitest";
import type { HeadsServer } from "../home/device.ts";
import { companionOf, HomeWorld } from "../home/test-home.ts";
import { pinOfHead } from "./home-device.ts";
import type { CompanionPin } from "./login.ts";

const serving =
  (heads: readonly Uint8Array[]): HeadsServer =>
  async (from) =>
    headsAnswer(heads, "heads-1", from);

describe("a companion's chain", () => {
  it("follows the Sylo to the computer on heads it checked itself, and keeps the pin it moved to", async () => {
    const world = await HomeWorld.make({ home: false });
    const kept: CompanionPin[] = [];
    const companion = await companionOf(world, (pin) => kept.push(pin));
    expect(companion.device.pinnedHome()).toBeNull();
    world.homeOn(world.mac);
    expect(await companion.device.readHeads(serving(world.heads))).toBe("changed");
    expect(encodeBase64url(companion.device.pinnedHome() ?? new Uint8Array())).toBe(encodeBase64url(world.mac.info().id));
    expect(kept.at(-1)).toMatchObject({ seq: world.chain.last().seq, home: encodeBase64url(world.mac.info().id) });
    expect(await companion.device.readHeads(serving(world.heads))).toBe("same");
    // its tickets are checked against that chain
    expect(companion.device.checkTicket(world.ticket(), undefined)).toMatchObject({ ok: true });
    expect(companion.device.checkTicket(world.ticket({ by: world.other }), undefined)).toEqual({ ok: false, code: "wrong_device" });
  });

  it("refuses a chain that doesn't keep its pin, or none at all, and never moves its pin back", async () => {
    const world = await HomeWorld.make();
    const companion = await companionOf(world);
    expect(await companion.device.readHeads(serving(world.heads.slice(0, 1)))).toBe("failed");
    expect(await companion.device.readHeads(async () => undefined)).toBe("failed");
    expect(await companion.device.readHeads()).toBe("failed");
    expect(companion.device.pinnedHome()).not.toBeNull();
  });

  it("takes its pin from a transfer's head: its seq and id, and the home its !home names", async () => {
    const world = await HomeWorld.make();
    const last = world.chain.last();
    const pin = pinOfHead(world.checker, world.heads.at(-1) ?? new Uint8Array(), { seq: last.seq, head: last.head });
    expect(pin).toEqual({ seq: last.seq, head: encodeBase64url(last.head), home: encodeBase64url(world.mac.info().id) });
    const cloud = pinOfHead(world.checker, world.heads[0] ?? new Uint8Array(), { seq: 0, head: world.chain.last().head });
    expect(cloud?.home).toBeNull();
  });
});
