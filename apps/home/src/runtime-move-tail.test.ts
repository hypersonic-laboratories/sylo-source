// A move in with a tail that holds more than the move's first package, end to end in the workerd a home ships (docs/specs/home/v1.md, rules 50
// to 53): one home of the person's chats and makes two packages, the second after a message more; the Sylo goes back to the cloud; a second home
// takes the first package in, and after the head names it takes the second as the tail. It acknowledges the tail on the tunnel it took it from,
// that tunnel then ends normally, and the object starts again on the tail with a tunnel of its own, so the phone's first channel opens on a tunnel
// that stays and finds every message of the tail, in order.

import { rmSync } from "node:fs";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Frame, type Home, modelStream, ok, Phone, startHome, testRoot, World } from "./test-runtime.ts";
import { until } from "./testing.ts";

const MINUTE = 60_000;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

/** A package the agent had a home make (`/package`): its id, storage version and parts' bytes as its keeper keeps them. */
interface Made {
  readonly package: Uint8Array;
  readonly storage: number;
  readonly parts: readonly Uint8Array[];
}

async function packageOf(home: Home): Promise<Made> {
  const answer = await fetch(`http://127.0.0.1:${home.workerd.port}/package`, {
    method: "POST",
    headers: { "Sylo-Agent": encodeBase64url(home.keeper.agent) },
    body: JSON.stringify({ account: home.world.accountText, purpose: "backup", again: true }),
  });
  expect(answer.status).toBe(200);
  const made = (await answer.json()) as { package: string; storage: number; parts: { size: number }[] };
  const parts = made.parts.map((_, index) => home.keeper.blobs.get(`pkg-${made.package}-${index}`)?.bytes ?? new Uint8Array());
  return { package: decodeBase64url(made.package) ?? new Uint8Array(), storage: made.storage, parts };
}

/** The texts of the messages a phone was sent, in the order of their `seq`. */
function texts(frames: readonly Frame[]): string[] {
  const messages = frames.filter((frame) => frame.type === "message" && typeof frame.text === "string");
  const bySeq = new Map(messages.map((frame) => [Number(frame.seq), String(frame.text)]));
  return [...bySeq.entries()].sort(([a], [b]) => a - b).map(([, text]) => text);
}

describe("a move in whose tail holds more than its first package", () => {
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

  it("takes the tail, acknowledges it before its tunnel ends, and answers the phone's first hello with every message of the tail", async () => {
    // The person's Sylo on a first computer, where the phone says something, then something more after the first package.
    const world = new World();
    const first = await startHome(root, built, 2000, {}, { world });
    homes.push(first);
    first.relay.answer = () => ({ status: 200, body: modelStream("Noted.") });
    const phone = await Phone.open(world, first.relay);
    await phone.connect();
    phone.say({ type: "send", clientMessageId: "m-1", text: "Before the move" });
    await until(() => texts(phone.inner).includes("Noted."), 30_000, "the first reply");
    const before = await packageOf(first);
    phone.say({ type: "send", clientMessageId: "m-2", text: "While it moves" });
    await until(() => texts(phone.inner).filter((text) => text === "Noted.").length >= 2, 30_000, "the second reply");
    const tail = await packageOf(first);
    phone.close();
    await first.stop();
    homes.pop();

    // Back in the cloud, then a move in to a second home: the first package taken in under the move statement.
    world.homeOff();
    const home = await startHome(root, built, 2000, {}, { world, inCloud: true, minor: 28 });
    homes.push(home);
    const { keeper, relay } = home;
    const at = Date.now() - 1000;
    const nonce = new Uint8Array(16).fill(7);
    const statement = ok(
      world.mac.sign(
        "home-move",
        { account: world.account, bundle: world.chain.last().head, to: world.mac.info().id, nonce, at, exp: at + 30 * MINUTE },
        "passcode",
      ),
    ).signed;
    const move = ok(world.crypto.decodeObject("home-move", statement)).id;
    const manifestOf = async (made: Made) => {
      const cloud = world.crypto.createActivation();
      const parts = await Promise.all(made.parts.map(async (part) => ({ size: part.length, hash: await sha256(part) })));
      const manifest = ok(
        cloud.signManifest({
          account: world.account,
          bundle: world.chain.last().head,
          package: made.package,
          move,
          seq: 1,
          storage: made.storage,
          parts,
          at: Date.now(),
        }),
      ).manifest;
      return { manifest: encodeBase64url(manifest), activation: encodeBase64url(cloud.keyObject) };
    };
    for (const [index, part] of before.parts.entries()) {
      keeper.blobs.set(`pkg-${encodeBase64url(before.package)}-${index}`, { scope: "core", bytes: part });
    }
    keeper.moving = true;
    const ask = async (body: Record<string, unknown>) => {
      const answer = await fetch(`http://127.0.0.1:${home.workerd.port}/move`, {
        method: "POST",
        headers: { "Sylo-Agent": encodeBase64url(keeper.agent) },
        body: JSON.stringify({ account: world.accountText, ...body }),
      });
      return { status: answer.status, json: (await answer.json().catch(() => ({}))) as Record<string, unknown> };
    };
    const firstManifest = await manifestOf(before);
    expect(await ask({ step: "import", statement: encodeBase64url(statement), ...firstManifest })).toMatchObject({ status: 200 });
    await until(() => home.logs().some((line) => line.event === "home.move" && line.step === "imported"), 20_000, "the import");
    expect(await ask({ step: "sweep" })).toMatchObject({ status: 200 });

    // The commit, and the second package as the tail.
    world.homeOn();
    relay.tailParts = tail.parts;
    const tailManifest = await manifestOf(tail);
    expect((await home.notice("start")).status).toBe(200);
    expect(await relay.next("home_hello", 0, 20_000)).toMatchObject({ state: "starting" });
    await until(() => relay.ticket !== undefined, 15_000, "the welcome");
    // The tunnels before the commit only read the chain; the one the tail comes on ends after its acknowledgement, normally and with nothing after it.
    const ended = relay.closed.length;
    relay.send({ type: "move_tail", ...tailManifest });
    const ack = await relay.next("move_ack", 0, 30_000);
    expect(ack).toEqual({ type: "move_ack", v: 1, package: encodeBase64url(tail.package) });
    await until(() => relay.closed.length > ended, 10_000, "the first tunnel's end");
    expect(relay.closed[ended]).toBe(1000);
    expect(relay.frames[(relay.closedAfter[ended] ?? 0) - 1]).toMatchObject({ type: "move_ack" });
    // The object starts again on the tail at once, with a tunnel of its own.
    await relay.next("home_hello", 1, 20_000);
    await until(
      () => relay.of("home_state_set").some((frame) => frame.state === "ready") || relay.of("home_hello").some((frame) => frame.state === "ready"),
      30_000,
      "ready",
    );
    const closes = relay.closed.length;
    const moved = await Phone.open(world, relay);
    await moved.connect();
    // The sync sends the tail's messages as separate frames: wait for the last one, or the check below can run between two of them.
    await until(() => texts(moved.inner).length >= 4, 30_000, "the tail's messages");
    // The tail's state, not the first package's alone: both messages and both replies, in order, on a tunnel that never dropped.
    expect(texts(moved.inner)).toEqual(["Before the move", "Noted.", "While it moves", "Noted."]);
    expect(relay.closed.length).toBe(closes);
    expect(home.logs().filter((line) => line.event === "home.tail" && line.step === "taken")).toHaveLength(1);
    // The relay answered the close after the acknowledgement went, and the restart came: nothing waited out its second.
    expect(home.logs().filter((line) => line.event === "home.tunnel" && line.step === "ended")).toEqual([
      { event: "home.tunnel", step: "ended", how: "restart", sent: 1, answered: 1 },
    ]);
    expect(home.logs().filter((line) => line.step === "restart_failed")).toEqual([]);
    moved.close();
  }, 240_000);
});
