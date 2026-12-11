// The Locked folder on the desk (change `drive_locked`): a move in needs the person's statement and re-seals in place, a crash leaves one readable copy, nothing locked reaches a
// list, a read or a log, an opening is for one work, and a move out needs the keys it released. The core's seals are the real ones; the statements are the test's (the chain check is
// the core's own, tested with its vectors).

import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { LockedPageFrame } from "@sylo/protocol/client/drive-locked";
import { FILE_PIECE_BYTES } from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { drawId } from "../../ids.ts";
import { fileBlobContext, fileContext } from "../file-record.ts";
import { inWorld, openingStatement, putStatement, type World, webStatement } from "../test-files-world.ts";
import { decodeLocked, lockedInnerContext } from "./locked-record.ts";

const MARKER = "kumquat-passport";
const device = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const b64 = (bytes: Uint8Array): string => encodeBase64url(bytes);
let counter = 0;

function must<T>(result: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): { readonly ok: true } & T {
  if (!result.ok) {
    throw new Error(`core refused: ${result.code}`);
  }
  return result;
}

/** The person's device: it made the lock and holds its secret. */
const lock = must(device.lockMake());

async function setUp(world: World): Promise<void> {
  await world.desk.lockSetup(world.socket, { type: "lock_setup", opId: "setup", lock: b64(lock.lock), kid: b64(lock.kid), lp: b64(lock.lp) });
  expect(world.sent.at(-1)).toMatchObject({ type: "files_result", outcome: "done" });
}

async function keep(world: World, name: string, body: string | Uint8Array = name): Promise<string> {
  counter += 1;
  const saved = await world
    .files(`run:lock${counter}`)
    .save({ bytes: typeof body === "string" ? text(body) : body, name, media: "text/plain", source: { kind: "output" } });
  if (!saved.ok) {
    throw new Error(`not kept: ${saved.why}`);
  }
  return saved.entry.id;
}

async function putIn(world: World, items: string[], statement: string | null = putStatement(items)): Promise<ServerFrame | undefined> {
  const opId = `put${++counter}`;
  await world.desk.itemsMove(world.socket, {
    type: "items_move",
    opId,
    items,
    locked: true,
    ...(statement === null ? {} : { lockPut: b64(text(statement)) }),
  });
  return world.sent.at(-1);
}

async function lockedPage(world: World): Promise<LockedPageFrame> {
  await world.desk.lockedList(world.socket, { type: "locked_list", requestId: `l${++counter}` });
  const page = world.sent.at(-1);
  if (page?.type !== "locked_page") {
    throw new Error("no page");
  }
  return page;
}

const names = async (world: World, key = "run:viewer"): Promise<string[]> => (await world.files(key).list({ limit: 100 })).map((entry) => entry.name);
const readable = async (world: World, id: string): Promise<string | undefined> => {
  const opened = await world.files("run:viewer").open(id);
  return opened === undefined ? undefined : new TextDecoder().decode(opened.bytes);
};

describe("Locked on the desk", () => {
  it("lock.put-needs-check: a move in without the person's statement moves nothing; with it the bytes are re-sealed", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        // no statement, a statement for other items, a statement of another kind: nothing moves
        expect(await putIn(world, [id], null)).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await putIn(world, [id], putStatement(["fOTHERAAAAAAAAAAAAAAAA"]))).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await putIn(world, [id], openingStatement("w"))).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await names(world)).toEqual(["passport.txt"]);
        expect(await readable(world, id)).toBe(MARKER);
        expect((await lockedPage(world)).items).toEqual([]);
        // with it: the file leaves every list and read, and a device holding the secret opens it
        expect(await putIn(world, [id])).toMatchObject({ outcome: "done" });
        expect(await names(world)).toEqual([]);
        expect(await readable(world, id)).toBeUndefined();
        const page = await lockedPage(world);
        expect(page.info).toMatchObject({ lock: b64(lock.lock), kid: b64(lock.kid) });
        expect(page.items).toHaveLength(1);
        const item = page.items[0];
        if (item === undefined) {
          throw new Error("no item");
        }
        const ik = must(
          device.lockItemUnwrap({
            ls: lock.ls,
            account: world.person.account,
            lock: lock.lock,
            kid: lock.kid,
            item: id,
            wrap: decodeBase64url(item.wrap) as Uint8Array,
          }),
        ).ik;
        const inner = must(
          device.lockOpen({
            ik,
            lock: lock.lock,
            item: id,
            kid: lock.kid,
            ctx: { ...lockedInnerContext(id) },
            sealed: decodeBase64url(item.sealed) as Uint8Array,
          }),
        );
        expect(JSON.parse(new TextDecoder().decode(inner.plaintext))).toMatchObject({ name: "passport.txt", plainSize: MARKER.length });
        // what the object holds of the record names the lock and the blobs, never the name; the bytes are opened only with the item key
        const row = world.rows.get(id);
        const outer = decodeLocked(world.keys.open(fileContext(id, row?.version ?? 0), row?.sealed as Uint8Array));
        expect(JSON.stringify(outer)).not.toContain("passport");
        expect(outer?.pieces).toHaveLength(1);
        const blob = await world.reach.getBlob((await world.host.intent()) as never, outer?.pieces[0] as string);
        const sealedBytes = world.keys.open(fileBlobContext(outer?.pieces[0] as string), (blob as { body: Uint8Array }).body);
        expect(new TextDecoder().decode(sealedBytes)).not.toContain(MARKER);
        const plain = must(
          device.lockOpen({ ik, lock: lock.lock, item: id, kid: lock.kid, ctx: { ...fileBlobContext(outer?.pieces[0] as string) }, sealed: sealedBytes }),
        );
        // the device cuts the last piece back to the plain size it finds in the inner record
        expect(new TextDecoder().decode(plain.plaintext.subarray(0, MARKER.length))).toBe(MARKER);
        expect(plain.plaintext.length).toBe(4096);
        // another lock's key opens nothing
        const other = must(device.lockMake());
        expect(
          device.lockItemUnwrap({
            ls: other.ls,
            account: world.person.account,
            lock: lock.lock,
            kid: lock.kid,
            item: id,
            wrap: decodeBase64url(item.wrap) as Uint8Array,
          }).ok,
        ).toBe(false);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.crash-one-copy: a crash before the record swaps leaves the plain file whole; one after leaves the locked record whole", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const big = new Uint8Array(1_500_000).fill(7);
        const id = await keep(world, "scan.bin", big);
        const intent = (await world.host.intent()) as never;
        const original = world.reach.putBlob.bind(world.reach);
        let puts = 0;
        const spy = vi.spyOn(world.reach, "putBlob").mockImplementation(async (...args) => {
          puts += 1;
          if (puts === 2) {
            throw new Error("the object stopped here");
          }
          return original(...args);
        });
        await expect(putIn(world, [id])).rejects.toThrow("the object stopped here");
        spy.mockRestore();
        void intent;
        expect(await names(world)).toEqual(["scan.bin"]);
        expect((await world.files("run:viewer").open(id))?.bytes.length).toBe(big.length);
        expect((await lockedPage(world)).items).toEqual([]);
        // a restart finds the mark and clears it; the file can be moved in again
        world.desk.keysCame();
        expect(world.rows.lockOps()).toEqual([]);
        expect(await putIn(world, [id])).toMatchObject({ outcome: "done" });
        // a crash after the swap (the record's send is lost): the locked record stands, the plain file is gone
        const second = await keep(world, "second.bin", big);
        world.lose = 3;
        await putIn(world, [second]);
        expect(await names(world)).toEqual([]);
        // the record never reached the backend: the old plain blobs are kept in the journal, not given to the reaper, and the row's size is the sealed one's
        expect(world.rows.lockOld().length).toBeGreaterThan(0);
        expect(world.rows.get(second)?.bytes).toBeGreaterThan(big.length);
        expect((await lockedPage(world)).items.map((item) => item.id).sort()).toEqual([id, second].sort());
        expect(await world.files("run:viewer").open(second)).toBeUndefined();
      },
      { folders: true, lock: true },
    );
  });

  it("lock.closed-by-default: locked items are in no list, read, info, search, frame or log", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, `${MARKER}.txt`, `${MARKER} number`);
        await keep(world, "taxes.txt", "plain");
        // what the person's devices were told while it was a plain file is theirs; what follows the move in is read for the name
        world.broadcast.length = 0;
        world.sent.length = 0;
        world.logged.length = 0;
        expect(await putIn(world, [id])).toMatchObject({ outcome: "done" });
        const files = world.files("run:viewer");
        expect(await names(world)).toEqual(["taxes.txt"]);
        expect(await files.list({ query: "kumquat", limit: 10 })).toEqual([]);
        expect(await files.info(id)).toBeUndefined();
        expect(await files.read(id, 0, 100)).toBeUndefined();
        expect(await files.open(id)).toBeUndefined();
        expect((await files.folders?.({ depth: 3, limit: 50 }))?.lines ?? []).toEqual([]);
        const everything =
          JSON.stringify(world.sent.filter((frame) => frame.type !== "locked_page")) + JSON.stringify(world.broadcast) + world.logged.join("\n");
        expect(everything).not.toContain(MARKER);
        expect(everything).not.toContain("kumquat");
        // the person's own devices see it only as the outer form: no name anywhere in the page
        expect(JSON.stringify(await lockedPage(world))).not.toContain("kumquat");
        // a move out is the only way back, and it needs the keys
        expect(world.rows.goneItems()).toEqual([]);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.move-out: with the released key the file comes out as a plain file in its folder; without it nothing moves", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        await putIn(world, [id]);
        const item = (await lockedPage(world)).items[0];
        const ik = must(
          device.lockItemUnwrap({
            ls: lock.ls,
            account: world.person.account,
            lock: lock.lock,
            kid: lock.kid,
            item: id,
            wrap: decodeBase64url(item?.wrap ?? "") as Uint8Array,
          }),
        ).ik;
        const out = async (statement: string, opId: string, to?: string): Promise<ServerFrame | undefined> => {
          await world.desk.itemsMove(world.socket, {
            type: "items_move",
            opId,
            items: [id],
            ...(to === undefined ? {} : { to }),
            opens: { statement: b64(text(statement)), releases: [{ item: id, sealed: b64(ik) }] },
          });
          return world.sent.at(-1);
        };
        // an opening made for another work opens nothing
        expect(await out(openingStatement("another"), "out1")).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await names(world)).toEqual([]);
        // a move out with no key at all is refused
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "out0", items: [id] });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "refused" });
        expect(await names(world)).toEqual([]);
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "mk", name: "Travel" });
        const made = world.sent.at(-1);
        const folder = made?.type === "files_result" ? made.id : undefined;
        expect(await out(openingStatement("out2"), "out2", folder)).toMatchObject({ outcome: "done" });
        expect(await names(world)).toEqual(["passport.txt"]);
        expect(await readable(world, id)).toBe(MARKER);
        expect((await lockedPage(world)).items).toEqual([]);
        // the keys of that move are gone with it
        expect(world.desk.lock?.holding()).toBe(0);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.open-one-request: an opening is for its work alone, is zeroed when the work ends and lapses at its end", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        await putIn(world, [id]);
        const item = (await lockedPage(world)).items[0];
        const ik = must(
          device.lockItemUnwrap({
            ls: lock.ls,
            account: world.person.account,
            lock: lock.lock,
            kid: lock.kid,
            item: id,
            wrap: decodeBase64url(item?.wrap ?? "") as Uint8Array,
          }),
        ).ik;
        const desk = world.desk.lock;
        if (desk === undefined) {
          throw new Error("no lock desk");
        }
        const releases = [{ item: id, sealed: ik }];
        // a statement for work A opens for A only
        expect(desk.accept("B", text(openingStatement("A")), releases)).toMatchObject({ ok: false });
        expect(desk.accept("A", text(openingStatement("A")), releases)).toEqual({ ok: true });
        expect(desk.keyFor("B", id)).toBeUndefined();
        const held = desk.keyFor("A", id);
        expect(held).toBeDefined();
        world.desk.workEnded("A");
        expect(desk.keyFor("A", id)).toBeUndefined();
        expect([...(held ?? [1])].every((byte) => byte === 0)).toBe(true);
        // an opening lapses at its statement's end (here 300 s, before the 10 minute ceiling)
        expect(desk.accept("C", text(openingStatement("C")), releases)).toEqual({ ok: true });
        const now = Date.now();
        const spy = vi.spyOn(Date, "now").mockReturnValue(now + 301_000);
        expect(desk.keyFor("C", id)).toBeUndefined();
        spy.mockRestore();
        expect(desk.holding()).toBe(0);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.ask: the request goes to the devices once, and the person's answer settles it", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        await putIn(world, [id]);
        const asked = world.desk.askLocked("turn-1", "what is my passport number?");
        const sent = world.sent.at(-1);
        expect(sent).toMatchObject({ type: "lock_open_request", said: "what is my passport number?" });
        const request = sent?.type === "lock_open_request" ? sent.request : "";
        // the id the card carries is id text, not the work key
        expect(request).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        // an id no ask waits under settles nothing
        world.desk.lockDeclined("turn-1");
        world.desk.lockDeclined(`${request}x`);
        world.desk.lockDeclined(request);
        expect(await asked).toBe("declined");
        // no answer within the wait is none; no lock set up is none, and no frame goes out
        expect(await world.desk.askLocked("turn-2", undefined, 10)).toBe("none");
      },
      { folders: true, lock: true },
    );
  });

  it("lock.delete: deleting Locked removes every locked item and the lock, and a new lock may be made", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        await putIn(world, [id]);
        await world.desk.lockDelete(world.socket, { type: "lock_delete", opId: "del" });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done" });
        expect(world.rows.get(id)).toBeUndefined();
        expect((await lockedPage(world)).info).toBeUndefined();
        await setUp(world);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.rename-inside: a device's rewrite of a locked item's record is written unread and only for a locked item", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        const plain = await keep(world, "taxes.txt", "plain");
        await putIn(world, [id]);
        const sealed = b64(text("a sealed record the device made"));
        await world.desk.lockedUpdate(world.socket, { type: "locked_update", opId: "u1", id, sealed });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done" });
        expect((await lockedPage(world)).items[0]?.sealed).toBe(sealed);
        await world.desk.lockedUpdate(world.socket, { type: "locked_update", opId: "u2", id: plain, sealed });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "not_found" });
        expect(await names(world)).toEqual(["taxes.txt"]);
      },
      { folders: true, lock: true },
    );
  });
});

/** The item key of a locked item, as the device that holds the lock's secret gets it. */
async function ikOf(world: World, id: string): Promise<Uint8Array> {
  const item = (await lockedPage(world)).items.find((each) => each.id === id);
  return must(
    device.lockItemUnwrap({
      ls: lock.ls,
      account: world.person.account,
      lock: lock.lock,
      kid: lock.kid,
      item: id,
      wrap: decodeBase64url(item?.wrap ?? "") as Uint8Array,
    }),
  ).ik;
}

/** A move out the way a device makes it: an opening for the move's own work, with the keys it holds for `ids` (or the given ones). */
async function moveOut(world: World, ids: string[], opId: string, to?: string, keys?: Map<string, Uint8Array>): Promise<ServerFrame | undefined> {
  const releases: { item: string; sealed: string }[] = [];
  for (const id of keys === undefined ? ids : [...keys.keys()]) {
    releases.push({ item: id, sealed: b64(keys?.get(id) ?? (await ikOf(world, id))) });
  }
  await world.desk.itemsMove(world.socket, {
    type: "items_move",
    opId,
    items: ids,
    ...(to === undefined ? {} : { to }),
    opens: { statement: b64(text(openingStatement(opId))), releases },
  });
  return world.sent.at(-1);
}

describe("Locked: moves across the boundary", () => {
  it("lock.all-or-nothing: a refusal or a crash at item k leaves every item as it was, in and out", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const ids = [await keep(world, "a.txt", "aaa"), await keep(world, "b.txt", "bbb"), await keep(world, "c.txt", "ccc")];
        const original = world.reach.putBlob.bind(world.reach);
        let puts = 0;
        const spy = vi.spyOn(world.reach, "putBlob").mockImplementation(async (...args) => {
          puts += 1;
          if (puts === 3) {
            throw new Error("the object stopped at the third item");
          }
          return original(...args);
        });
        await expect(putIn(world, ids)).rejects.toThrow("stopped at the third");
        spy.mockRestore();
        expect((await names(world)).sort()).toEqual(["a.txt", "b.txt", "c.txt"]);
        expect((await lockedPage(world)).items).toEqual([]);
        expect(world.rows.lockOps()).toEqual([]);
        // a refusal (the backend is full at the third item) is the same
        puts = 0;
        const full = vi.spyOn(world.reach, "putBlob").mockImplementation(async (...args) => {
          puts += 1;
          return puts === 3 ? ({ ok: false, code: "quota_exceeded" } as never) : original(...args);
        });
        expect(await putIn(world, ids)).toMatchObject({ outcome: "refused", code: "full" });
        full.mockRestore();
        expect((await names(world)).sort()).toEqual(["a.txt", "b.txt", "c.txt"]);
        expect((await lockedPage(world)).items).toEqual([]);
        // all three in, then a move out with the third item's key wrong: all three stay locked
        expect(await putIn(world, ids)).toMatchObject({ outcome: "done" });
        expect(await names(world)).toEqual([]);
        const keys = new Map<string, Uint8Array>();
        for (const id of ids) {
          keys.set(id, await ikOf(world, id));
        }
        keys.set(ids[2] as string, new Uint8Array(32).fill(9));
        expect(await moveOut(world, ids, "outA", undefined, keys)).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await names(world)).toEqual([]);
        expect((await lockedPage(world)).items).toHaveLength(3);
        expect(await moveOut(world, ids, "outB")).toMatchObject({ outcome: "done" });
        expect((await names(world)).sort()).toEqual(["a.txt", "b.txt", "c.txt"]);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.inner-matches-outer: an inner record that disagrees with the stored one, or with the bytes, moves nothing out", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "a.txt", "some words to find");
        await putIn(world, [id]);
        const ik = await ikOf(world, id);
        const item = (await lockedPage(world)).items[0];
        const inner = JSON.parse(
          new TextDecoder().decode(
            must(
              device.lockOpen({
                ik,
                lock: lock.lock,
                item: id,
                kid: lock.kid,
                ctx: { ...lockedInnerContext(id) },
                sealed: decodeBase64url(item?.sealed ?? "") as Uint8Array,
              }),
            ).plaintext,
          ),
        ) as Record<string, unknown>;
        const rewrite = async (change: Record<string, unknown>, opId: string): Promise<void> => {
          const next = must(
            device.lockSeal({
              ik,
              lock: lock.lock,
              item: id,
              kid: lock.kid,
              ctx: { ...lockedInnerContext(id) },
              plaintext: text(JSON.stringify({ ...inner, ...change })),
            }),
          ).sealed;
          await world.desk.lockedUpdate(world.socket, { type: "locked_update", opId, id, sealed: b64(next) });
          expect(world.sent.at(-1)).toMatchObject({ outcome: "done" });
        };
        // the words dropped from the inner record, a piece named that the record does not hold, a size and a digest that are not the bytes'
        for (const [change, opId] of [
          [{ pieces: ["fOtherBlobAAAAAAAAAAAAA"] }, "p"],
          [{ plainSize: 5 }, "s"],
          [{ plainSha256: "AAAA" }, "h"],
        ] as const) {
          await rewrite(change, `rw${opId}`);
          expect(await moveOut(world, [id], `o${opId}`)).toMatchObject({ outcome: "refused", code: "invalid" });
          expect(await names(world)).toEqual([]);
          expect((await lockedPage(world)).items).toHaveLength(1);
        }
        await rewrite({}, "rwok");
        expect(await moveOut(world, [id], "oOk")).toMatchObject({ outcome: "done" });
        expect(await readable(world, id)).toBe("some words to find");
      },
      { folders: true, lock: true },
    );
  });

  it("lock.read-back: new blobs that do not read back as they were sealed move nothing, and the plain file stays", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "a.txt", "aaa");
        const original = world.reach.putBlob.bind(world.reach);
        const spy = vi.spyOn(world.reach, "putBlob").mockImplementation(async (intent, blob, body) => original(intent, blob, body.slice(0, body.length - 1)));
        expect(await putIn(world, [id])).toMatchObject({ outcome: "refused", code: "unavailable" });
        spy.mockRestore();
        expect(await readable(world, id)).toBe("aaa");
        expect((await lockedPage(world)).items).toEqual([]);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.padded: the last piece is padded to a step, so a small file's stored size does not show its size", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const small = await keep(world, "a.txt", "aaa");
        const larger = await keep(world, "b.txt", "b".repeat(3000));
        await putIn(world, [small, larger]);
        expect(world.rows.get(small)?.bytes).toBe(world.rows.get(larger)?.bytes);
        const sizes = (await lockedPage(world)).items.map((item) => item.size);
        expect(new Set(sizes).size).toBe(1);
        // a file of a piece and a bit: the last piece is padded, never the whole file, and it comes out byte for byte
        const big = new Uint8Array(FILE_PIECE_BYTES + 10).map((_, index) => index % 251);
        const two = await keep(world, "big.bin", big);
        await putIn(world, [two]);
        expect(await moveOut(world, [two], "outBig")).toMatchObject({ outcome: "done" });
        const opened = await world.files("run:viewer").open(two);
        expect(opened?.bytes.length).toBe(big.length);
        expect(opened?.bytes.every((byte, index) => byte === big[index])).toBe(true);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.folders: a folder moves in with its subtree, leaves no name in any list, and comes out whole", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const files = world.files("run:viewer");
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "f1", name: "Kumquat Trips" });
        const top = (world.sent.at(-1) as { id: string }).id;
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "f2", name: "Inner", parent: top });
        const inner = (world.sent.at(-1) as { id: string }).id;
        const a = await keep(world, "a.txt", "aaa");
        const b = await keep(world, "b.txt", "bbb");
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "m1", items: [a], to: top });
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "m2", items: [b], to: inner });
        world.broadcast.length = 0;
        expect(await putIn(world, [top])).toMatchObject({ outcome: "done" });
        // every node is locked, none is in a list, a frame or a log by name
        expect(await names(world)).toEqual([]);
        expect((await files.folders?.({ depth: 5, limit: 50 }))?.lines ?? []).toEqual([]);
        expect((await lockedPage(world)).items.map((item) => item.id).sort()).toEqual([a, b, top, inner].sort());
        expect(JSON.stringify(world.broadcast) + JSON.stringify(await lockedPage(world)) + world.logged.join("\n")).not.toContain("Kumquat");
        expect(world.broadcast.some((frame) => frame.type === "folder_gone")).toBe(true);
        // out again: the top folder lands at the top, the tree under it is as it was
        const keys = new Map<string, Uint8Array>();
        for (const id of [top, inner, a, b]) {
          keys.set(id, await ikOf(world, id));
        }
        expect(await moveOut(world, [top], "outTree", undefined, keys)).toMatchObject({ outcome: "done" });
        const lines = (await files.folders?.({ depth: 5, limit: 50 }))?.lines.map((line) => line.path) ?? [];
        expect(lines.sort()).toEqual(["Kumquat Trips", "Kumquat Trips/Inner"]);
        expect((await names(world)).sort()).toEqual(["a.txt", "b.txt"]);
        expect((await lockedPage(world)).items).toEqual([]);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.make: a device makes a folder inside Locked only with a statement naming it; a name never leaves the seal", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = `d${drawId().slice(0, 21)}`;
        const ik = must(device.lockItemKey()).ik;
        const wrap = must(device.lockItemWrap({ lp: lock.lp, account: world.person.account, lock: lock.lock, kid: lock.kid, item: id, ik })).wrap;
        const sealed = must(
          device.lockSeal({
            ik,
            lock: lock.lock,
            item: id,
            kid: lock.kid,
            ctx: { ...lockedInnerContext(id) },
            plaintext: text(JSON.stringify({ name: MARKER, at: 1, changed: 1 })),
          }),
        ).sealed;
        const frame = { type: "locked_make" as const, opId: "mk", id, wrap: b64(wrap), sealed: b64(sealed) };
        await world.desk.lockedMake(world.socket, { ...frame, lockPut: b64(text(putStatement(["dOTHERAAAAAAAAAAAAAAAA"]))) });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "invalid" });
        expect((await lockedPage(world)).items).toEqual([]);
        await world.desk.lockedMake(world.socket, { ...frame, lockPut: b64(text(putStatement([id]))) });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done", id });
        expect((await lockedPage(world)).items.map((item) => item.id)).toEqual([id]);
        expect(JSON.stringify(await lockedPage(world))).not.toContain(MARKER);
        expect((await world.files("run:viewer").folders?.({ depth: 3, limit: 50 }))?.lines ?? []).toEqual([]);
        // the same id twice is refused
        await world.desk.lockedMake(world.socket, { ...frame, lockPut: b64(text(putStatement([id]))) });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "refused" });
      },
      { folders: true, lock: true },
    );
  });

  it("lock.upload: a file sealed on the device is stored as sent, needs a statement naming it, and comes out as the device sealed it", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = `f${drawId().slice(0, 21)}`;
        const ik = must(device.lockItemKey()).ik;
        const wrap = must(device.lockItemWrap({ lp: lock.lp, account: world.person.account, lock: lock.lock, kid: lock.kid, item: id, ik })).wrap;
        const body = text(MARKER);
        const padded = new Uint8Array(4096);
        padded.set(body);
        const piece = must(device.lockSeal({ ik, lock: lock.lock, item: id, kid: lock.kid, ctx: { ...fileBlobContext(`${id}:0`) }, plaintext: padded })).sealed;
        const plainSha = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", body)));
        const record = {
          v: 2,
          name: "scan.txt",
          media: "text/plain",
          source: { kind: "device" },
          at: 1,
          changed: 1,
          pieceIds: [`${id}:0`],
          plainSize: body.length,
          plainSha256: plainSha,
        };
        const sealed = must(
          device.lockSeal({ ik, lock: lock.lock, item: id, kid: lock.kid, ctx: { ...lockedInnerContext(id) }, plaintext: text(JSON.stringify(record)) }),
        ).sealed;
        const streamSha = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", piece)));
        const send = async (statement: string, opId: string): Promise<ServerFrame | undefined> => {
          await world.desk.put(world.socket, {
            type: "file_put",
            opId,
            part: 1,
            parts: 1,
            data: b64(piece),
            total: piece.length,
            sha256: streamSha,
            name: "Locked",
            locked: { id, wrap: b64(wrap), sealed: b64(sealed), lockPut: b64(text(statement)) },
          });
          return world.sent.at(-1);
        };
        expect(await send(putStatement(["fOTHERAAAAAAAAAAAAAAAA"]), "u1")).toMatchObject({ outcome: "refused" });
        expect((await lockedPage(world)).items).toEqual([]);
        expect(await send(putStatement([id]), "u2")).toMatchObject({ outcome: "done", id });
        // file_get gives the device the pieces still inner-sealed: the bytes it sent, never the plaintext
        const before = world.sent.length;
        await world.desk.get(world.socket, { type: "file_get", requestId: "g1", id });
        const got = world.sent.slice(before).flatMap((frame) => (frame.type === "file_body" && "data" in frame ? [frame.data as string] : []));
        expect(got.join("")).toBe(b64(piece));
        expect(world.sent.slice(before).some((frame) => frame.type === "file_body" && "code" in frame)).toBe(false);
        expect(await names(world)).toEqual([]);
        expect((await lockedPage(world)).items.map((item) => item.id)).toEqual([id]);
        expect(JSON.stringify(await lockedPage(world))).not.toContain("scan.txt");
        expect(await moveOut(world, [id], "outUp")).toMatchObject({ outcome: "done" });
        expect(await readable(world, id)).toBe(MARKER);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.upload-batch: one statement naming every file of a batch puts each in; a batch that leaves a file out, or a statement for another set, puts nothing", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const made = async (id: string, label: string) => {
          const ik = must(device.lockItemKey()).ik;
          const wrap = must(device.lockItemWrap({ lp: lock.lp, account: world.person.account, lock: lock.lock, kid: lock.kid, item: id, ik })).wrap;
          const padded = new Uint8Array(4096);
          padded.set(text(label));
          const piece = must(
            device.lockSeal({ ik, lock: lock.lock, item: id, kid: lock.kid, ctx: { ...fileBlobContext(`${id}:0`) }, plaintext: padded }),
          ).sealed;
          const record = {
            v: 2,
            name: `${label}.txt`,
            media: "text/plain",
            source: { kind: "device" },
            at: 1,
            changed: 1,
            pieceIds: [`${id}:0`],
            plainSize: label.length,
            plainSha256: "x",
          };
          const sealed = must(
            device.lockSeal({ ik, lock: lock.lock, item: id, kid: lock.kid, ctx: { ...lockedInnerContext(id) }, plaintext: text(JSON.stringify(record)) }),
          ).sealed;
          const sha = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", piece)));
          return { id, wrap: b64(wrap), sealed: b64(sealed), piece: b64(piece), total: piece.length, sha };
        };
        const ids = [`f${drawId().slice(0, 21)}`, `f${drawId().slice(0, 21)}`];
        const files = [await made(ids[0] as string, "one"), await made(ids[1] as string, "two")];
        const send = async (file: (typeof files)[number], signed: string, batch: string[] | undefined, opId: string): Promise<ServerFrame | undefined> => {
          await world.desk.put(world.socket, {
            type: "file_put",
            opId,
            part: 1,
            parts: 1,
            data: file.piece,
            total: file.total,
            sha256: file.sha,
            name: "Locked",
            locked: { id: file.id, wrap: file.wrap, sealed: file.sealed, lockPut: b64(text(signed)), ...(batch === undefined ? {} : { batch }) },
          });
          return world.sent.at(-1);
        };
        const [first, second] = files as [(typeof files)[number], (typeof files)[number]];
        // a statement for both, sent without the batch list, names more than the one file: refused
        expect(await send(first, putStatement(ids), undefined, "b1")).toMatchObject({ outcome: "refused" });
        // a batch that leaves the file out, or a statement for another set than the list, is refused
        expect(await send(first, putStatement(ids), [ids[1] as string, `f${"A".repeat(21)}`], "b2")).toMatchObject({ outcome: "refused" });
        expect(await send(first, putStatement([ids[0] as string]), ids, "b3")).toMatchObject({ outcome: "refused" });
        expect((await lockedPage(world)).items).toEqual([]);
        // one statement, both files
        const statement = putStatement(ids);
        expect(await send(first, statement, ids, "b4")).toMatchObject({ outcome: "done", id: first.id });
        expect(await send(second, statement, ids, "b5")).toMatchObject({ outcome: "done", id: second.id });
        expect((await lockedPage(world)).items.map((item) => item.id).sort()).toEqual([...ids].sort());
      },
      { folders: true, lock: true },
    );
  });

  it("lock.name: a folder of the person's can't take Locked's own name at the top", async () => {
    await inWorld(
      async (world) => {
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "n1", name: "locked" });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done", name: "locked (2)" });
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "n2", name: "Travel" });
        const travel = (world.sent.at(-1) as { id: string }).id;
        await world.desk.itemRename(world.socket, { type: "item_rename", opId: "n3", id: travel, name: "LOCKED" });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done", name: "LOCKED (3)" });
        // inside another folder it is an ordinary name
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "n4", name: "Locked", parent: travel });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done", name: "Locked" });
      },
      { folders: true, lock: true },
    );
  });

  it("lock.open-cap: a Sylo may ask ten openings a day, the eleventh is refused before a frame goes out, and the day after is fresh", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        for (let index = 0; index < 10; index++) {
          expect(await world.desk.askLocked(`w${index}`, undefined, 1)).toBe("none");
        }
        const before = world.sent.length;
        expect(await world.desk.askLocked("w10", undefined, 1)).toBe("limit");
        expect(world.sent.length).toBe(before);
        const spy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_000 + 1000);
        expect(await world.desk.askLocked("w11", undefined, 1)).toBe("none");
        spy.mockRestore();
      },
      { folders: true, lock: true },
    );
  });

  it("lock.folder-out-complete: a folder comes out only when every item in Locked was released; names at the target are de-duplicated", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "f1", name: "Trips" });
        const top = (world.sent.at(-1) as { id: string }).id;
        const a = await keep(world, "a.txt", "aaa");
        const other = await keep(world, "other.txt", "ooo");
        await world.desk.itemsMove(world.socket, { type: "items_move", opId: "m1", items: [a], to: top });
        await putIn(world, [top]);
        await putIn(world, [other]);
        const some = new Map<string, Uint8Array>();
        for (const id of [top, a]) {
          some.set(id, await ikOf(world, id));
        }
        // a key missing for an item that might sit under the folder: nothing comes out, no child is left locked beneath a folder that is gone
        expect(await moveOut(world, [top], "outPart", undefined, some)).toMatchObject({ outcome: "refused" });
        expect((await lockedPage(world)).items).toHaveLength(3);
        expect(await names(world)).toEqual([]);
        // files alone need only their own keys
        expect(await moveOut(world, [other], "outFile", undefined, new Map([[other, await ikOf(world, other)]]))).toMatchObject({ outcome: "done" });
        // the target already holds a "Trips" folder and a.txt: the folder comes out as "Trips (2)"
        await world.desk.folderMake(world.socket, { type: "folder_make", opId: "f2", name: "Trips" });
        expect(await moveOut(world, [top], "outAll", undefined, some)).toMatchObject({ outcome: "done" });
        const lines = (await world.files("run:viewer").folders?.({ depth: 5, limit: 50 }))?.lines.map((line) => line.path) ?? [];
        expect(lines.sort()).toEqual(["Trips", "Trips (2)"]);
        expect((await lockedPage(world)).items).toEqual([]);
      },
      { folders: true, lock: true },
    );
  });

  it("lock.sweep: keys are zeroed at the statement's end and when the keys go, without a read asking", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "a.txt", MARKER);
        await putIn(world, [id]);
        const ik = await ikOf(world, id);
        const desk = world.desk.lock;
        expect(desk?.accept("S", text(openingStatement("S")), [{ item: id, sealed: ik }])).toEqual({ ok: true });
        const held = desk?.keyFor("S", id);
        expect(held).toBeDefined();
        const spy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
        world.desk.lockSweep();
        spy.mockRestore();
        expect(desk?.holding()).toBe(0);
        expect([...(held ?? [1])].every((byte) => byte === 0)).toBe(true);
      },
      { folders: true, lock: true },
    );
  });
});

describe("Locked: your Sylo's side", () => {
  const Work = "turn:t1";
  const asks = (world: World, extra: { mayAskLocked?: () => boolean; lockedRead?: () => void } = {}) =>
    world.desk.filesFor({
      key: Work,
      owners: () => true,
      attached: () => true,
      mayAskLocked: () => true,
      said: async () => "what is my passport number?",
      ...extra,
    });
  /** The person's device answers the request with the keys of `ids`, after its check. */
  const requestOf = (world: World): string => {
    const sent = world.sent.at(-1);
    return sent?.type === "lock_open_request" ? sent.request : "";
  };
  const answer = async (world: World, ids: string[]): Promise<void> => {
    const request = requestOf(world);
    await world.desk.lockOpen(world.socket, {
      type: "lock_open",
      request,
      statement: b64(text(openingStatement(request))),
      releases: await Promise.all(ids.map(async (item) => ({ item, sealed: b64(await ikOf(world, item)) }))),
    });
  };

  it("lock.request-id: a request goes out as id text and its statement opens the work that asked, never another's", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        await putIn(world, [id]);
        const desk = world.desk.lock;
        if (desk === undefined) {
          throw new Error("no lock desk");
        }
        const releases = [{ item: id, sealed: await ikOf(world, id) }];
        const first = desk.ask("turn:one", undefined, (frame) => world.sent.push(frame), 60_000);
        const one = requestOf(world);
        const second = desk.ask("turn:two", undefined, (frame) => world.sent.push(frame), 60_000);
        const two = requestOf(world);
        expect(one).not.toBe(two);
        // a statement naming the work key (not id text) opens nothing
        expect(desk.accept("turn:one", text(openingStatement("turn:one")), releases)).toMatchObject({ ok: false });
        // the one request's statement opens the one work, and the other asks on
        expect(desk.accept(one, text(openingStatement(one)), releases)).toEqual({ ok: true });
        desk.answered(one, "opened");
        expect(await first).toBe("opened");
        expect(desk.keyFor("turn:one", id)).toBeDefined();
        expect(desk.keyFor("turn:two", id)).toBeUndefined();
        expect(desk.keyFor(one, id)).toBeUndefined();
        // the answered request is no longer an id for anything: a replay of it opens a work of its own name, not turn:two
        expect(desk.acceptAsked(one, text(openingStatement(one)), releases)).toMatchObject({ ok: false });
        expect(desk.holding()).toBe(1);
        expect(desk.keyFor("turn:two", id)).toBeUndefined();
        desk.answered(two, "declined");
        expect(await second).toBe("declined");
      },
      { folders: true, lock: true },
    );
  });

  it("lock.stale-open: a lock_open for an id no ask waits under holds nothing, and a move out may not take a waiting request's id", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        await putIn(world, [id]);
        const desk = world.desk.lock;
        if (desk === undefined) {
          throw new Error("no lock desk");
        }
        // a late or replayed frame for an id nothing asked under, through the frame's own path
        await world.desk.lockOpen(world.socket, {
          type: "lock_open",
          request: "stale",
          statement: b64(text(openingStatement("stale"))),
          releases: [{ item: id, sealed: b64(await ikOf(world, id)) }],
        });
        expect(desk.holding()).toBe(0);
        // a waiting request's id is not a move's: the move is refused and the ask's work holds no keys
        const waiting = desk.ask("turn:one", undefined, (frame) => world.sent.push(frame), 60_000);
        const request = requestOf(world);
        expect(await moveOut(world, [id], request)).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(desk.holding()).toBe(0);
        // a move's id is not one a frame can open keys under, and is free again once the move is over
        desk.answered(request, "declined");
        expect(await waiting).toBe("declined");
        expect(desk.acceptAsked("outFree", text(openingStatement("outFree")), [{ item: id, sealed: await ikOf(world, id) }])).toMatchObject({ ok: false });
        expect(desk.holding()).toBe(0);
        expect(await moveOut(world, [id], "outFree")).toMatchObject({ outcome: "done" });
      },
      { folders: true, lock: true },
    );
  });

  it("lock.sylo-open: a turn of the person's own words asks, the keys open the files under Locked/ for that work alone and end with it, and the turn is marked", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const saved = await world
          .files("run:words")
          .save({ bytes: text(MARKER), name: "passport.txt", media: "text/plain", source: { kind: "output" }, words: { text: MARKER, cut: false } });
        const id = saved.ok ? saved.entry.id : "";
        await putIn(world, [id]);
        const marked = vi.fn();
        const files = asks(world, { lockedRead: marked });
        // closed: it exists, nothing of it is in a list or a read
        expect(files.locked?.exists()).toBe(true);
        expect(files.locked?.isOpen()).toBe(false);
        expect(await files.list({ limit: 10 })).toEqual([]);
        expect(await files.read(id, 0, 100)).toBeUndefined();
        const asked = files.locked?.open();
        await vi.waitFor(() => expect(world.sent.at(-1)).toMatchObject({ type: "lock_open_request", said: "what is my passport number?" }));
        expect(requestOf(world)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(requestOf(world)).not.toContain(":");
        await answer(world, [id]);
        expect(await asked).toBe("opened");
        expect(files.locked?.isOpen()).toBe(true);
        const listed = await files.list({ limit: 10 });
        expect(listed.map((entry) => [entry.name, entry.path])).toEqual([["passport.txt", "Locked"]]);
        expect((await files.info(id))?.name).toBe("passport.txt");
        expect((await files.read(id, 0, 100))?.text).toContain(MARKER);
        expect(marked).toHaveBeenCalled();
        // another work, and a task of the person's, see nothing
        expect(await world.desk.filesFor({ key: "turn:t2", owners: () => true, attached: () => true }).list({ limit: 10 })).toEqual([]);
        expect(await world.desk.filesFor({ key: "run:r1", owners: () => true }).read(id, 0, 100)).toBeUndefined();
        // the turn's end drops the keys
        world.desk.workEnded(Work);
        expect(files.locked?.isOpen()).toBe(false);
        expect(await files.list({ limit: 10 })).toEqual([]);
        expect(world.logged.join("\n")).not.toContain("passport");
      },
      { folders: true, lock: true },
    );
  });

  it("lock.sylo-refused: work the person's own words did not start asks nothing and sends no frame; a move into Locked is a card and moves nothing", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        const before = world.sent.length;
        const refused = asks(world, { mayAskLocked: () => false });
        await expect(refused.locked?.open()).rejects.toMatchObject({ error: { code: "not_allowed" } });
        await expect(refused.locked?.moveIn({ files: [id] })).rejects.toMatchObject({ error: { code: "not_allowed" } });
        expect(world.sent.length).toBe(before);
        // the person's own turn: a card naming the file, and the file is where it was
        const files = asks(world);
        expect(await files.locked?.moveIn({ files: [id] })).toBe(1);
        expect(world.sent.at(-1)).toMatchObject({ type: "lock_put_request", items: [{ id, name: "passport.txt" }] });
        const put = world.sent.at(-1);
        expect(put?.type === "lock_put_request" ? put.request : "").toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(await files.locked?.moveIn({ files: ["fAAAAAAAAAAAAAAAAAAAAA"] })).toBeUndefined();
        // a turn raises a few cards, not a stream of them
        for (let again = 1; again < 5; again++) {
          expect(await files.locked?.moveIn({ files: [id] })).toBe(1);
        }
        await expect(files.locked?.moveIn({ files: [id] })).rejects.toMatchObject({ error: { code: "limit_reached" } });
        expect(await names(world)).toEqual(["passport.txt"]);
        expect((await lockedPage(world)).items).toEqual([]);
      },
      { folders: true, lock: true },
    );
  });
});

describe("Locked: a web passkey's statement and the connection it arrives on (crypto objects rule 250)", () => {
  it("lock.web-binding: a web passkey's move in or opening is taken only on the key page's proved connection, never on the app tab's", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        const statement = b64(text(webStatement(putStatement([id]))));
        const move = (socket: WebSocket, opId: string) =>
          world.desk.itemsMove(socket, { type: "items_move", opId, items: [id], locked: true, lockPut: statement }).then(() => world.sent.at(-1));
        // the same statement: refused on the app tab's connection, nothing moves; taken on the key page's
        expect(await move(world.socket, "tab")).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await names(world)).toEqual(["passport.txt"]);
        expect(await move(world.pageSocket, "page")).toMatchObject({ outcome: "done" });
        expect(await names(world)).toEqual([]);
        // an opening: the same, and a statement of a full device (no web words) is taken on any connection as before
        const ik = await ikOf(world, id);
        const out = (socket: WebSocket, opId: string) =>
          world.desk
            .itemsMove(socket, {
              type: "items_move",
              opId,
              items: [id],
              opens: { statement: b64(text(webStatement(openingStatement(opId)))), releases: [{ item: id, sealed: b64(ik) }] },
            })
            .then(() => world.sent.at(-1));
        expect(await out(world.socket, "outTab")).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await names(world)).toEqual([]);
        expect(await out(world.pageSocket, "outPage")).toMatchObject({ outcome: "done" });
        expect(await names(world)).toEqual(["passport.txt"]);
      },
      { folders: true, lock: true },
    );
  });
});

describe("Locked's Trash (change `drive_trash`)", () => {
  it("lock.trash: trash and restore rewrite the outer form only, the main Trash never lists or empties a locked item, and Locked's own empty deletes it", async () => {
    await inWorld(
      async (world) => {
        await setUp(world);
        const id = await keep(world, "passport.txt", MARKER);
        const other = await keep(world, "plain.txt");
        expect(await putIn(world, [id])).toMatchObject({ outcome: "done" });
        const before = (await lockedPage(world)).items[0];
        const sealedBefore = before?.sealed;
        const trash = async (...items: string[]) => {
          await world.desk.itemsTrash(world.socket, { type: "items_trash", opId: `t${++counter}`, items });
          return world.sent.at(-1);
        };
        // a mix of locked and plain is refused whole
        expect(await trash(id, other)).toMatchObject({ outcome: "refused", code: "invalid" });
        expect(await trash(id)).toMatchObject({ outcome: "done" });
        const trashed = (await lockedPage(world)).items[0];
        expect(trashed).toMatchObject({ id, trashed: expect.any(Number) });
        // only the outer form changed: the inner sealed record is the same bytes
        expect(trashed?.sealed).toBe(sealedBefore);
        expect(decodeLocked(await outerOf(world, id))).toMatchObject({ v: 2, trashed: { at: expect.any(Number) } });
        // the main Trash never lists it, counts it as an item or empties it
        await world.desk.list(world.socket, { type: "files_list", requestId: "tr-1", folder: "trash" });
        expect(world.sent.at(-1)).toMatchObject({ type: "files_page", files: [] });
        await world.desk.trashEmpty(world.socket, { type: "trash_empty", opId: "e-main" });
        expect((await lockedPage(world)).items).toHaveLength(1);
        // restore: the outer form is version 1 again, and the item is not in Trash
        await world.desk.itemsRestore(world.socket, { type: "items_restore", opId: "r-1", items: [id] });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done" });
        const restored = (await lockedPage(world)).items[0];
        expect(restored).not.toHaveProperty("trashed");
        expect(restored?.sealed).toBe(sealedBefore);
        expect(decodeLocked(await outerOf(world, id))).toMatchObject({ v: 1 });
        // a live locked item is not deletable on a drive_trash connection; Locked's own empty deletes a trashed one
        await world.desk.itemsDelete(world.socket, { type: "items_delete", opId: "d-1", items: [id] });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "invalid" });
        await trash(id);
        await world.desk.trashEmpty(world.socket, { type: "trash_empty", opId: "e-lock", locked: true });
        expect(world.sent.at(-1)).toMatchObject({ outcome: "done" });
        expect((await lockedPage(world)).items).toEqual([]);
      },
      { folders: true, lock: true, trash: true },
    );
  });
});

async function outerOf(world: World, id: string): Promise<Uint8Array> {
  const row = world.rows.get(id);
  if (row === undefined) {
    throw new Error("no row");
  }
  return world.keys.open(fileContext(id, row.version), row.sealed);
}
