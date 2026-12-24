// A song's embedded cover, in workerd over a real Files desk and sealed store: made small once, kept as its file's thumbnail and named by its track, after the add has been
// answered; what is still due outlives a restart; and what stands in the way (a full Drive, a day with no room, a picture that is none) costs no more than one song's try.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { FileRef } from "@sylo/protocol/client/files";
import type { MusicTrack } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";
import { decodeFileRecord, encodeFileRecord, fileContext } from "../files/file-record.ts";
import { openingStatement, putStatement } from "../files/test-files-world.ts";
import { fakeImages } from "../images.ts";
import { inMusic, keepSong, keepWithCover, type MusicWorld, pngOf } from "./desk-world.ts";

const socket = {} as WebSocket;
let counter = 0;
const id = (): string => `req${++counter}`;
const add = (world: MusicWorld, files: string[]) => world.music.add(socket, { type: "music_add", opId: id(), files });
const list = (world: MusicWorld): readonly MusicTrack[] => {
  world.music.list(socket, { type: "music_list", requestId: id() });
  const page = world.sent.at(-1);
  return page?.type === "music_page" ? page.tracks : [];
};
const artOf = (world: MusicWorld, song: string) => list(world).find((track) => track.id === song)?.art;
const waiting = (world: MusicWorld, song: string): unknown => world.world.storage.kv.get(`music-cover:${song}`);

/** The person's device: it made the lock and holds its secret. The statements are the test world's words. */
const device = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const said = (words: string): string => encodeBase64url(new TextEncoder().encode(words));
function must<T>(result: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): { readonly ok: true } & T {
  if (!result.ok) {
    throw new Error(`core refused: ${result.code}`);
  }
  return result;
}
const lock = must(device.lockMake());

async function intoLocked(world: MusicWorld, song: string): Promise<void> {
  const to = world.world.socket;
  await world.files.lockSetup(to, {
    type: "lock_setup",
    opId: id(),
    lock: encodeBase64url(lock.lock),
    kid: encodeBase64url(lock.kid),
    lp: encodeBase64url(lock.lp),
  });
  await world.files.itemsMove(to, { type: "items_move", opId: id(), items: [song], locked: true, lockPut: said(putStatement([song])) });
  expect(world.world.sent.at(-1)).toMatchObject({ type: "files_result", outcome: "done" });
}

async function outOfLocked(world: MusicWorld, song: string): Promise<void> {
  const to = world.world.socket;
  await world.files.lockedList(to, { type: "locked_list", requestId: id() });
  const page = world.world.sent.at(-1);
  const item = page?.type === "locked_page" ? page.items.find((each) => each.id === song) : undefined;
  const wrap = decodeBase64url(item?.wrap ?? "") as Uint8Array;
  const { ik } = must(device.lockItemUnwrap({ ls: lock.ls, account: world.world.person.account, lock: lock.lock, kid: lock.kid, item: song, wrap }));
  const opId = id();
  const opens = { statement: said(openingStatement(opId)), releases: [{ item: song, sealed: encodeBase64url(ik) }] };
  await world.files.itemsMove(to, { type: "items_move", opId, items: [song], opens });
  expect(world.world.sent.at(-1)).toMatchObject({ type: "files_result", outcome: "done" });
}

/** An engine that stops in its transform until it is let go on. */
function gated() {
  const engine = fakeImages();
  let reached: () => void = () => undefined;
  let release: () => void = () => undefined;
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transform: typeof engine.transform = async (bytes, options) => {
    reached();
    await gate;
    return engine.transform(bytes, options);
  };
  return { images: { ...engine, transform }, at, release: () => release() };
}

const due = (world: MusicWorld): unknown => world.world.storage.kv.get("music-covers");

describe("a song's own cover", () => {
  it("is kept as its file's thumbnail and told with the track, after the add was answered", async () => {
    await inMusic(async (world) => {
      const images = fakeImages();
      world.script.images = images;
      const song = await keepWithCover(world, "covered.mp3", pngOf(1200));
      await add(world, [song]);
      expect(world.sent.at(-1)).toMatchObject({ type: "music_result", outcome: "done" });
      const told = () => world.told.flatMap((frame) => (frame.type === "music_track" ? [frame.track.art] : []));
      expect(told()).toEqual([undefined]);
      await world.settled();
      const art = told().at(-1);
      expect(art).toMatchObject({ kind: "image", r: 1 });
      expect(artOf(world, song)).toEqual(art);
      const file = world.world.broadcast.findLast((frame): frame is { type: "file"; file: FileRef } => frame.type === "file" && frame.file.id === song)?.file;
      expect(file?.thumb).toEqual(art);
      expect(art?.of).toBe(file?.sha256);
      // What a device reads for that reference is the picture made here, a WebP, and not the bytes the tag held.
      const read = await world.files.readThumb(socket, song);
      expect("code" in read ? read.code : read.mime).toBe("image/webp");
      expect("code" in read ? 0 : read.bytes.length).toBe(art?.size);
      expect(images.transforms).toEqual([{ bytes: pngOf(1200).length, width: 512, quality: 78 }]);
      expect(world.booked).toEqual([{ usd: 0.0005, calls: 1 }]);
      expect(due(world)).toEqual([]);
    });
  });

  it("is looked for once: a song with none, a picture that cannot be read and one already found cost nothing at the next read", async () => {
    await inMusic(async (world) => {
      const images = fakeImages();
      world.script.images = images;
      const plain = await keepSong(world, "plain.mp3");
      const broken = await keepWithCover(world, "broken.mp3", pngOf(20_000));
      const covered = await keepWithCover(world, "covered.mp3", pngOf(600));
      await add(world, [plain, broken, covered]);
      await world.settled();
      expect([artOf(world, plain), artOf(world, broken)]).toEqual([undefined, undefined]);
      expect(artOf(world, covered)).toBeDefined();
      const opened = world.opened.length;
      list(world);
      await world.settled();
      expect(world.opened).toHaveLength(opened);
      expect(images.transforms).toHaveLength(1);
    });
  });

  it("is found for the songs that were in the library before covers were read, at the next read of it", async () => {
    await inMusic(async (world) => {
      const song = await keepWithCover(world, "older.mp3", pngOf(600));
      await add(world, [song]);
      await world.settled();
      expect(due(world)).toBeUndefined();
      world.script.images = fakeImages();
      expect(artOf(world, song)).toBeUndefined();
      await world.settled();
      expect(artOf(world, song)).toBeDefined();
    });
  });

  it("stops at the first song while the Drive or the day has no room, and goes on after a restart", async () => {
    await inMusic(async (world) => {
      const images = fakeImages();
      world.script.images = images;
      const songs = [await keepWithCover(world, "one.mp3", pngOf(600, 1)), await keepWithCover(world, "two.mp3", pngOf(600, 2))];
      world.script.dayFull = true;
      await add(world, songs);
      await world.settled();
      expect(images.transforms).toEqual([]);
      world.script.dayFull = false;
      world.world.backend.usageLimit = 1;
      // The Drive's count is asked again only once it is a while old.
      world.world.clock = Date.now() + 600_000;
      for (let read = 0; read < 3; read += 1) {
        list(world);
        await world.settled();
      }
      // The room is asked before the engine: a full Drive costs nothing however often the library is read.
      expect(images.transforms).toEqual([]);
      expect(world.booked).toEqual([]);
      expect([...(due(world) as string[])].sort()).toEqual([...songs].sort());
      world.world.backend.usageLimit = undefined;
      world.world.clock = Date.now() + 1_200_000;
      const woke = world.restart();
      woke.list(socket, { type: "music_list", requestId: id() });
      await world.settled();
      expect(due(world)).toEqual([]);
      expect(world.told.flatMap((frame) => (frame.type === "music_track" && frame.track.art !== undefined ? [frame.track.id] : [])).sort()).toEqual(
        [...songs].sort(),
      );
    });
  });

  it("is paid for once when its upload fails, and the songs behind it go first at the next read, also after a restart", async () => {
    await inMusic(async (world) => {
      const images = fakeImages();
      world.script.images = images;
      const songs = [await keepWithCover(world, "one.mp3", pngOf(600, 1)), await keepWithCover(world, "two.mp3", pngOf(600, 2))];
      world.world.backend.blobQuota = 1;
      await add(world, songs);
      await world.settled();
      expect(images.transforms).toHaveLength(1);
      expect(due(world)).toEqual([songs[1], songs[0]]);
      list(world);
      await world.settled();
      list(world);
      await world.settled();
      expect(images.transforms).toHaveLength(2);
      // What waits is sealed: none of the picture's bytes can be read in the object's storage.
      const sealed = waiting(world, `${songs[0]}`);
      expect(sealed instanceof Uint8Array && new TextDecoder("latin1").decode(sealed)).not.toContain("WEBP");
      world.world.backend.blobQuota = undefined;
      world.restart().list(socket, { type: "music_list", requestId: id() });
      await world.settled();
      expect(images.transforms).toHaveLength(2);
      expect(world.booked).toHaveLength(2);
      expect(due(world)).toEqual([]);
      expect([...world.world.storage.kv.list({ prefix: "music-cover:" })]).toEqual([]);
      const told = world.told.flatMap((frame) => (frame.type === "music_track" && frame.track.art !== undefined ? [frame.track.id] : []));
      expect(told.sort()).toEqual([...songs].sort());
    });
  });

  it("moves on past a song whose cover cannot be kept for a fault of its own, and tries it again after the others", async () => {
    await inMusic(async (world) => {
      const images = fakeImages();
      world.script.images = images;
      const [bad, good] = [await keepWithCover(world, "bad.mp3", pngOf(600, 1)), await keepWithCover(world, "good.mp3", pngOf(600, 2))];
      world.script.keepThrows = (song) => song === bad;
      await add(world, [bad, good]);
      await world.settled();
      expect(world.failures).toHaveLength(1);
      expect(artOf(world, good)).toBeDefined();
      await world.settled();
      const later = await keepWithCover(world, "later.mp3", pngOf(600, 3));
      await add(world, [later]);
      await world.settled();
      expect(artOf(world, later)).toBeDefined();
      await world.settled();
      expect(due(world)).toEqual([bad]);
      expect(images.transforms).toHaveLength(3);
      world.script.keepThrows = () => false;
      list(world);
      await world.settled();
      expect(artOf(world, bad)).toBeDefined();
      expect(images.transforms).toHaveLength(3);
      // Removed before its cover was kept, a song leaves nothing of it.
      const gone = await keepWithCover(world, "gone.mp3", pngOf(600, 4));
      world.script.keepThrows = () => true;
      await add(world, [gone]);
      await world.settled();
      expect(waiting(world, gone)).toBeDefined();
      await world.music.remove(socket, { type: "music_remove", opId: id(), tracks: [gone], delete: false });
      expect(waiting(world, gone)).toBeUndefined();
    });
  });

  it("is not paid for while its file still waits for a key, and holds up no other song", async () => {
    await inMusic(async (world) => {
      const images = fakeImages();
      world.script.images = images;
      const [waits, ready] = [await keepWithCover(world, "waits.mp3", pngOf(600, 1)), await keepWithCover(world, "ready.mp3", pngOf(600, 2))];
      world.script.waiting = (song) => song === waits;
      await add(world, [waits, ready]);
      await world.settled();
      expect(artOf(world, ready)).toBeDefined();
      await world.settled();
      expect(images.transforms).toHaveLength(1);
      expect(due(world)).toEqual([waits]);
    });
  });

  it("goes with an edit made while it was being made, and is dropped with a song removed meanwhile", async () => {
    await inMusic(async (world) => {
      let reached: () => void = () => undefined;
      let release: () => void = () => undefined;
      const engine = fakeImages();
      const atEngine = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      world.script.images = {
        ...engine,
        transform: async (bytes, options) => {
          reached();
          await gate;
          return engine.transform(bytes, options);
        },
      };
      const kept = await keepWithCover(world, "kept.mp3", pngOf(600, 1));
      const gone = await keepWithCover(world, "gone.mp3", pngOf(600, 2));
      await add(world, [kept, gone]);
      await atEngine;
      world.music.edit(socket, { type: "music_edit", opId: id(), track: kept, fields: { title: "Renamed" } });
      await world.music.remove(socket, { type: "music_remove", opId: id(), tracks: [gone], delete: false });
      release();
      await world.settled();
      const tracks = list(world);
      expect(tracks.map((track) => track.title)).toEqual(["Renamed"]);
      expect(tracks[0]?.art).toBeDefined();
    });
  });

  it("leaves nothing waiting the moment its song is trashed, also when it was being made then", async () => {
    await inMusic(async (world) => {
      world.script.images = fakeImages();
      world.script.keepThrows = () => true;
      const song = await keepWithCover(world, "trashed.mp3", pngOf(600, 1));
      await add(world, [song]);
      await world.settled();
      expect(waiting(world, song)).toBeDefined();
      expect(await world.files.trashFiles([song])).toBe(true);
      // No pass has run since: the word from Files took it.
      expect(waiting(world, song)).toBeUndefined();

      const engine = gated();
      world.script.images = engine.images;
      const later = await keepWithCover(world, "later.mp3", pngOf(600, 2));
      await add(world, [later]);
      await engine.at;
      expect(await world.files.trashFiles([later])).toBe(true);
      engine.release();
      await world.settled();
      expect(waiting(world, later)).toBeUndefined();
    });
  });

  it("leaves nothing waiting the moment its file moves into Locked, also when it was being made then, and is looked for again when the file comes out", async () => {
    await inMusic(
      async (world) => {
        const images = fakeImages();
        world.script.images = images;
        world.script.keepThrows = () => true;
        const song = await keepWithCover(world, "locked.mp3", pngOf(600, 1));
        await add(world, [song]);
        await world.settled();
        expect(waiting(world, song)).toBeDefined();
        await intoLocked(world, song);
        expect(waiting(world, song)).toBeUndefined();
        list(world);
        await world.settled();
        expect(waiting(world, song)).toBeUndefined();
        expect(images.transforms).toHaveLength(1);
        world.script.keepThrows = () => false;
        await outOfLocked(world, song);
        await world.settled();
        expect(artOf(world, song)).toBeDefined();

        const engine = gated();
        world.script.images = engine.images;
        const later = await keepWithCover(world, "later.mp3", pngOf(600, 2));
        await add(world, [later]);
        await engine.at;
        world.script.keepThrows = () => true;
        await intoLocked(world, later);
        engine.release();
        await world.settled();
        expect(waiting(world, later)).toBeUndefined();
        expect(artOf(world, later)).toBeUndefined();
      },
      { lock: true },
    );
  });

  it("is made again of the file's contents as they are now, when they changed while it waited", async () => {
    await inMusic(async (world) => {
      const images = fakeImages();
      world.script.images = images;
      world.script.keepThrows = () => true;
      const song = await keepWithCover(world, "song.mp3", pngOf(600, 1));
      const other = await keepWithCover(world, "other.mp3", pngOf(400, 2));
      await add(world, [song]);
      await world.settled();
      expect(waiting(world, song)).toBeDefined();
      // The song's file is given the other's contents, as a write of the same file would.
      const { rows, keys } = world.world;
      const recordOf = (each: string) => {
        const row = rows.get(each);
        const record = row === undefined ? undefined : decodeFileRecord(keys.open(fileContext(each, row.version), row.sealed));
        if (row === undefined || record === undefined) {
          throw new Error("no record");
        }
        return { version: row.version, record };
      };
      const [was, now] = [recordOf(song), recordOf(other)];
      const record = { ...was.record, pieces: now.record.pieces, sha256: now.record.sha256, size: now.record.size };
      rows.revised(song, was.version + 1, keys.seal(fileContext(song, was.version + 1), encodeFileRecord(record)));
      world.script.keepThrows = () => false;
      list(world);
      await world.settled();
      expect(images.transforms).toHaveLength(2);
      expect(artOf(world, song)?.of).toBe(now.record.sha256);
      expect(waiting(world, song)).toBeUndefined();
      expect(due(world)).toEqual([]);
    });
  });
});
