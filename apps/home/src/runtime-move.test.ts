// Your Sylo moving in from the cloud, at the person's computer, end to end in the workerd a home ships with the test as its agent, keeper and
// relay (docs/specs/home/v1.md, rules 50 to 54): before the commit the agent has the runtime take the cloud's move package in under the keys
// its keeper releases for that alone, and copy what the backend holds of the Sylo's scopes; a package that doesn't open is refused with
// nothing kept; after the head names the computer the runtime says `starting`, takes no channel, pulls the tail over its tunnel, takes it in
// place of the first package and acknowledges it, then copies the backend again, says it is ready, and deletes the backend's copies.

import { rmSync } from "node:fs";
import type { Activation } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, ok, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const MINUTE = 60_000;

/** Waits for `test` to hold, asked every 200 ms, at most `ms`. */
async function eventually(test: () => Promise<boolean>, ms: number, what: string): Promise<void> {
  for (const started = Date.now(); !(await test()); ) {
    if (Date.now() - started > ms) {
      throw new Error(`waited ${ms} ms for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

/** Each part's length and SHA-256, what a manifest is signed over. */
function sumsOf(parts: readonly Uint8Array[]): Promise<{ size: number; hash: Uint8Array }[]> {
  return Promise.all(parts.map(async (part) => ({ size: part.length, hash: await sha256(part) })));
}

describe("a move in from the cloud, at the computer", () => {
  const root = testRoot();
  let built: ReturnType<typeof buildOnce>;
  let home: Home;
  let statement: Uint8Array;
  let statementId: Uint8Array;
  let parts: Uint8Array[] = [];
  /** The package the cloud's parts were sealed for: a tail's parts are sealed for the tail's own package, as these were for this one. */
  let sealedFor: Uint8Array = new Uint8Array(16);
  /** The storage version the runtime's own package names. */
  let storageVersion = 1;

  beforeAll(async () => {
    built = buildOnce(root);
    home = await startHome(root, built, 2000, {}, { inCloud: true, minor: 9 });
    const { world } = home;
    const at = Date.now() - 1000;
    const members = {
      account: world.account,
      bundle: world.chain.last().head,
      to: world.mac.info().id,
      nonce: new Uint8Array(16).fill(5),
      at,
      exp: at + 30 * MINUTE,
    };
    statement = ok(world.mac.sign("home-move", members, "passcode")).signed;
    statementId = ok(world.crypto.decodeObject("home-move", statement)).id;
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  const agent = (path: string, body: unknown, extra: Headers = new Headers()) => {
    const headers = new Headers([["Sylo-Agent", encodeBase64url(home.keeper.agent)]]);
    for (const [name, value] of extra) {
      headers.set(name, value);
    }
    return fetch(`http://127.0.0.1:${home.workerd.port}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  };
  const move = async (body: Record<string, unknown>): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> => {
    const answer = await agent("/move", { account: home.world.accountText, ...body });
    return { status: answer.status, json: (await answer.json().catch(() => ({}))) as Record<string, unknown> };
  };
  const stage = async () => (await move({ step: "state" })).json.move;

  /** A move's manifest of `pieces`, signed by the cloud's `activation` for the statement (crypto objects rule 283). */
  const manifestOf = async (activation: Activation, pkg: Uint8Array, pieces: readonly Uint8Array[], storage: number) => {
    const { world } = home;
    return ok(
      activation.signManifest({
        account: world.account,
        bundle: world.chain.last().head,
        package: pkg,
        move: statementId,
        seq: 1,
        storage,
        parts: await sumsOf(pieces),
        at: Date.now(),
      }),
    ).manifest;
  };

  it("takes nothing without the agent's secret or from a page, and holds no move before one", async () => {
    const another = new Headers([["Sylo-Agent", encodeBase64url(new Uint8Array(32).fill(1))]]);
    expect((await agent("/move", { account: home.world.accountText, step: "state" }, another)).status).toBe(403);
    expect((await agent("/move", { account: home.world.accountText, step: "state" }, new Headers([["Origin", "https://example.com"]]))).status).toBe(403);
    expect((await move({ step: "state", manifest: "AA" })).status).toBe(400);
    expect(await stage()).toBe("none");
    expect(await move({ step: "sweep" })).toEqual({ status: 409, json: { error: "not_moving" } });
  });

  it("refuses a package that doesn't open, keeps nothing of it, and takes nothing without the keeper's move keys", async () => {
    const { world, keeper } = home;
    const activation = world.crypto.createActivation();
    const pkg = new Uint8Array(16).fill(1);
    const bogus = new Uint8Array(100).fill(9);
    keeper.blobs.set(`pkg-${encodeBase64url(pkg)}-0`, { scope: "core", bytes: bogus });
    const manifest = await manifestOf(activation, pkg, [bogus], 3);
    const body = {
      step: "import",
      statement: encodeBase64url(statement),
      manifest: encodeBase64url(manifest),
      activation: encodeBase64url(activation.keyObject),
    };
    // Without the keeper's move (the take-in ended): not_moving, and nothing read.
    expect((await move(body)).json).toEqual({ error: "not_moving" });
    keeper.moving = true;
    const refused = await move(body);
    expect(refused.status).toBe(409);
    expect(await stage()).toBe("none");
    expect(keeper.moveKeys.map((issued) => issued.purpose)).toEqual(["import"]);
  }, 30_000);

  it("takes the cloud's package in under the keeper's keys, then copies the backend's records and blobs once", async () => {
    const { world, keeper } = home;
    // The cloud's package: a storage's parts as the runtime itself writes them, which the test's cloud signs as its move's.
    const made = await agent("/package", { account: world.accountText, purpose: "backup" });
    expect(made.status).toBe(200);
    const prepared = (await made.json()) as { package: string; storage: number; parts: { size: number; hash: string }[] };
    parts = prepared.parts.map((_, index) => keeper.blobs.get(`pkg-${prepared.package}-${index}`)?.bytes ?? new Uint8Array());
    for (const [index, part] of parts.entries()) {
      expect(encodeBase64url(await sha256(part))).toBe(prepared.parts[index]?.hash);
    }
    const cloud = world.crypto.createActivation();
    const pkg = decodeBase64url(prepared.package) ?? new Uint8Array();
    sealedFor = pkg;
    storageVersion = prepared.storage;
    const manifest = await manifestOf(cloud, pkg, parts, prepared.storage);
    const body = { step: "import", statement: encodeBase64url(statement), manifest: encodeBase64url(manifest), activation: encodeBase64url(cloud.keyObject) };
    // A part the backend couldn't serve after the keeper gave its keys: 503, which the agent asks again, and the keeper gives this activation no
    // second (rule 51), so the keys the first ask opened take the package in.
    const given = keeper.moveKeys.length;
    keeper.failOnce.add(`pkg-${prepared.package}-${parts.length - 1}`);
    expect(await move(body)).toEqual({ status: 503, json: { error: "unavailable" } });
    expect(await stage()).toBe("none");
    const taken = await move(body);
    expect(taken).toMatchObject({ status: 200, json: { package: prepared.package, parts: parts.length } });
    expect(keeper.moveKeys.length).toBe(given + 1);
    await eventually(async () => (await stage()) === "imported", 20_000, "the import kept");
    // Every read before the commit went through the keeper (under the statement, which the real keeper adds itself).
    expect(keeper.paths().filter((path) => path.startsWith("/backend/v1/blobs/pkg-")).length).toBeGreaterThan(0);
    // The backend's records and blobs the cloud left: a record and a blob of the person's, sealed by their phone.
    const now = Date.now();
    const record = ok(
      world.phone.seal({
        chain: world.chain,
        scope: "core",
        ctx: { use: "record", scope: "core", kind: "memory", id: "r1", version: 1 },
        plaintext: new TextEncoder().encode("a note"),
        now,
      }),
    );
    keeper.records.push({ scope: "core", kind: "memory", id: "r1", version: 1, at: now, envelope: encodeBase64url(record.envelope) });
    const blob = ok(
      world.phone.seal({
        chain: world.chain,
        scope: "core",
        ctx: { use: "blob", scope: "core", id: "f-1" },
        plaintext: new TextEncoder().encode("a file"),
        now,
      }),
    );
    keeper.blobs.set("f-1", { scope: "core", bytes: blob.envelope });
    expect(await move({ step: "sweep" })).toMatchObject({ status: 200, json: { records: 1, blobs: 1 } });
    expect(await move({ step: "sweep" })).toMatchObject({ status: 200, json: { records: 0, blobs: 0 } });
  }, 60_000);

  it("holds still after the commit, takes the tail over its tunnel, acknowledges it, copies again, says ready and deletes the backend's copies", async () => {
    const { world, keeper, relay } = home;
    world.homeOn();
    // The tail: the cloud's whole storage when it pinned the head, signed by the activation it has then (another, after a restart).
    const cloud = world.crypto.createActivation();
    const pkg = sealedFor;
    const manifest = await manifestOf(cloud, pkg, parts, storageVersion);
    relay.tailParts = parts;
    expect((await home.notice("start")).status).toBe(200);
    const hello = await relay.next("home_hello");
    expect(hello).toMatchObject({ minor: 28, state: "starting" });
    await until(() => relay.ticket !== undefined, 15_000, "the welcome");
    // A channel while the runtime holds still is ended at once: the device's messages wait at the relay.
    const number = relay.channelNumber();
    relay.send({ type: "channel_open", channel: number, from: "client" });
    await until(() => relay.of("channel_close").some((frame) => frame.channel === number && frame.reason === "ended"), 10_000, "the channel ended");
    relay.send({ type: "move_tail", manifest: encodeBase64url(manifest), activation: encodeBase64url(cloud.keyObject) });
    const ack = await relay.next("move_ack", 0, 30_000);
    const acked = Date.now();
    expect(ack).toEqual({ type: "move_ack", v: 1, package: encodeBase64url(pkg) });
    expect(relay.of("move_get").length).toBeGreaterThanOrEqual(parts.length);
    expect(keeper.moveKeys.map((issued) => issued.purpose)).toContain("tail");
    // Started again on the tail, and its tunnel open again at once, with no notice from the agent (whose next `start` is up to 30 seconds
    // away): the same tail again is acknowledged at once, nothing pulled.
    await relay.next("home_hello", 1, 20_000);
    expect(Date.now() - acked).toBeLessThan(10_000);
    const pulled = relay.of("move_get").length;
    relay.send({ type: "move_tail", manifest: encodeBase64url(manifest), activation: encodeBase64url(cloud.keyObject) });
    await relay.next("move_ack", 1, 15_000);
    expect(relay.of("move_get").length).toBe(pulled);
    // After it: the runtime says it is ready (in a later hello, or on the tunnel it holds), and the backend's copies go.
    await until(
      () => relay.of("home_state_set").some((frame) => frame.state === "ready") || relay.of("home_hello").some((frame) => frame.state === "ready"),
      30_000,
      "ready",
    );
    await eventually(async () => (await stage()) === "done", 30_000, "the move done");
    expect(keeper.deleted).toEqual(expect.arrayContaining(["core/memory/r1", "f-1"]));
    expect(keeper.deleted.some((id) => id.startsWith("pkg-") && id.endsWith("-m"))).toBe(true);
    // A tail of another move is refused, and the relay keeps it.
    const other = world.crypto.createActivation();
    const stray = ok(
      other.signManifest({
        account: world.account,
        bundle: world.chain.last().head,
        package: new Uint8Array(16).fill(8),
        move: new Uint8Array(32).fill(1),
        seq: 1,
        storage: storageVersion,
        parts: await sumsOf(parts),
        at: Date.now(),
      }),
    ).manifest;
    relay.send({ type: "move_tail", manifest: encodeBase64url(stray), activation: encodeBase64url(other.keyObject) });
    const refused = await relay.next("move_ack", 2, 15_000);
    expect(refused).toMatchObject({ refused: "not_moving" });
  }, 120_000);

  // The cloud Sylo couldn't make the move's tail, and keeps its copy whole for none (the client protocol, rule 960): the computer would say
  // `starting` for good, and the cloud's copy serve nothing.
  it("takes the package it took in as the tail when the relay holds none, acknowledges no_tail, and goes on as after a tail", async () => {
    const other = await startHome(root, built, 2000, {}, { inCloud: true, minor: 9 });
    try {
      const { world, keeper, relay } = other;
      const ask = async (path: string, fields: Record<string, unknown>) => {
        const answer = await fetch(`http://127.0.0.1:${other.workerd.port}${path}`, {
          method: "POST",
          headers: new Headers([["Sylo-Agent", encodeBase64url(keeper.agent)]]),
          body: JSON.stringify({ account: world.accountText, ...fields }),
        });
        return { status: answer.status, json: (await answer.json().catch(() => ({}))) as Record<string, unknown> };
      };
      const at = Date.now() - 1000;
      const members = {
        account: world.account,
        bundle: world.chain.last().head,
        to: world.mac.info().id,
        nonce: new Uint8Array(16).fill(6),
        at,
        exp: at + 30 * MINUTE,
      };
      const signed = ok(world.mac.sign("home-move", members, "passcode")).signed;
      // A package that doesn't open, as the first test's: the runtime reads its chain for the keys it is given, which its own package then needs.
      keeper.moving = true;
      const bogus = new Uint8Array(16).fill(3);
      keeper.blobs.set(`pkg-${encodeBase64url(bogus)}-0`, { scope: "core", bytes: new Uint8Array(100).fill(9) });
      const early = world.crypto.createActivation();
      const unopened = ok(
        early.signManifest({
          account: world.account,
          bundle: world.chain.last().head,
          package: bogus,
          move: ok(world.crypto.decodeObject("home-move", signed)).id,
          seq: 1,
          storage: 3,
          parts: await sumsOf([new Uint8Array(100).fill(9)]),
          at: Date.now(),
        }),
      ).manifest;
      const refusedFirst = {
        step: "import",
        statement: encodeBase64url(signed),
        manifest: encodeBase64url(unopened),
        activation: encodeBase64url(early.keyObject),
      };
      expect((await ask("/move", refusedFirst)).status).toBe(409);
      const made = await ask("/package", { purpose: "backup" });
      expect(made.status).toBe(200);
      const prepared = made.json as { package: string; storage: number; parts: { size: number; hash: string }[] };
      const pieces = prepared.parts.map((_, index) => keeper.blobs.get(`pkg-${prepared.package}-${index}`)?.bytes ?? new Uint8Array());
      const cloud = world.crypto.createActivation();
      const manifest = ok(
        cloud.signManifest({
          account: world.account,
          bundle: world.chain.last().head,
          package: decodeBase64url(prepared.package) ?? new Uint8Array(),
          move: ok(world.crypto.decodeObject("home-move", signed)).id,
          seq: 1,
          storage: prepared.storage,
          parts: await sumsOf(pieces),
          at: Date.now(),
        }),
      ).manifest;
      const body = { step: "import", statement: encodeBase64url(signed), manifest: encodeBase64url(manifest), activation: encodeBase64url(cloud.keyObject) };
      expect(await ask("/move", body)).toMatchObject({ status: 200, json: { package: prepared.package } });
      await eventually(async () => (await ask("/move", { step: "state" })).json.move === "imported", 20_000, "the import kept");
      world.homeOn();
      expect(relay.tailParts).toEqual([]);
      expect((await other.notice("start")).status).toBe(200);
      expect(await relay.next("home_hello")).toMatchObject({ state: "starting" });
      const ack = await relay.next("move_ack", 0, 40_000);
      expect(ack).toEqual({ type: "move_ack", v: 1, package: prepared.package, refused: "no_tail" });
      expect(relay.of("move_get")[0]).toMatchObject({ part: 0, offset: 0 });
      await until(
        () => relay.of("home_state_set").some((frame) => frame.state === "ready") || relay.of("home_hello").some((frame) => frame.state === "ready"),
        30_000,
        "ready",
      );
      await eventually(async () => (await ask("/move", { step: "state" })).json.move === "done", 30_000, "the move done");
      expect(keeper.deleted.some((id) => id === `pkg-${prepared.package}-m`)).toBe(true);
    } finally {
      await other.stop();
    }
  }, 150_000);

  it("keeps the move's box backup on its disk a piece at a time and acknowledges its whole size", async () => {
    const { relay } = home;
    relay.boxBytes = Uint8Array.from({ length: 2_200_000 }, (_, at) => at % 253);
    const backup = encodeBase64url(new Uint8Array(16).fill(4));
    relay.send({ type: "box_home", backup, size: relay.boxBytes.length });
    const acked = await relay.next("box_ack", 0, 30_000);
    expect(acked).toMatchObject({ backup, size: 2_200_000 });
    expect(relay.of("box_get").length).toBe(3);
  }, 60_000);
});
