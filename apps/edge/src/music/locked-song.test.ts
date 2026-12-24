// A song whose file moves into Locked, in workerd over a real Files desk, lock and sealed store: it leaves the library, its playlists and every search in the step that locks the
// file, with nothing of it left under a key your Sylo holds; what was kept of it goes in with the file, and all of it is back when the file comes out.
import { type MusicTrack, type Playlist, trackRecordSchema } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";
import { fileContext } from "../files/file-record.ts";
import { decodeLocked, lockedBesideContext } from "../files/locked/locked-record.ts";
import { type PostChangeset, sendOutbox } from "../outbox.ts";
import { inMusic, keepSong, type MusicWorld } from "./desk-world.ts";
import { decodeLockedSong, encodeLockedSong, placesIn, putBack } from "./locked-song.ts";
import { LockingDevice } from "./locked-world.ts";

const socket = {} as WebSocket;
const device = new LockingDevice();
let counter = 0;
const id = (): string => `req${++counter}`;
const page = (world: MusicWorld, extra: Record<string, unknown> = {}) => {
  world.music.list(socket, { type: "music_list", requestId: id(), ...extra } as never);
  const last = world.sent.at(-1);
  if (last?.type !== "music_page") {
    throw new Error("no page");
  }
  return last;
};
const songs = (world: MusicWorld, extra: Record<string, unknown> = {}): string[] => page(world, extra).tracks.map((each) => each.id);
const track = (world: MusicWorld, song: string): MusicTrack | undefined => page(world).tracks.find((each) => each.id === song);
const lists = (world: MusicWorld): Record<string, readonly string[]> =>
  Object.fromEntries((page(world).playlists ?? []).map((list: Playlist) => [list.name.toLowerCase(), list.tracks]));

/** The object after it was evicted and woke: another desk over the same storage. */
const woken = (world: MusicWorld): MusicWorld => Object.assign(Object.create(world) as MusicWorld, { music: world.restart() });

/** Songs of the library, by their names. */
async function library(world: MusicWorld, ...names: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const name of names) {
    ids.push(await keepSong(world, `${name}.mp3`));
  }
  await world.music.add(socket, { type: "music_add", opId: id(), files: ids });
  expect(world.sent.at(-1)).toMatchObject({ type: "music_result", outcome: "done" });
  return ids;
}

function playlist(world: MusicWorld, name: string, tracks: readonly string[], listId?: string): string {
  world.music.playlistPut(socket, { type: "playlist_put", opId: id(), name, tracks: [...tracks], ...(listId === undefined ? {} : { id: listId }) } as never);
  const told = world.told.findLast((frame) => frame.type === "playlist");
  return told?.type === "playlist" ? told.playlist.id : "";
}

const outbox = (world: MusicWorld, kind: string): { op: unknown; record: unknown; version: unknown }[] =>
  world.world.storage.sql
    .exec("SELECT op, record, version FROM outbox WHERE kind = ? ORDER BY id", kind)
    .toArray()
    .map(({ op, record, version }) => ({ op, record, version }));

/** The locked record of a file as your Sylo reads it. */
function outer(world: MusicWorld, song: string) {
  const row = world.world.rows.get(song);
  const record = row === undefined ? undefined : decodeLocked(world.world.keys.open(fileContext(song, row.version), row.sealed));
  if (record === undefined) {
    throw new Error("not locked");
  }
  return record;
}

/** What is kept beside a locked file, as stored; undefined for none. */
const beside = (world: MusicWorld, song: string): Uint8Array | undefined => world.world.rows.beside(song);

/** What waits of songs, sent under the `files` intent as the object sends it: the version of each track the backend holds then. */
async function sent(world: MusicWorld): Promise<Record<string, number>> {
  const { keys, store, reach, backend, person } = world.world;
  const intent = keys.liveFor("files");
  if (intent === undefined) {
    throw new Error("no intent");
  }
  expect(await sendOutbox(store.outbox, (body) => reach.changeset(intent, body), undefined, "files")).toBe("drained");
  expect(store.outbox.pending("files")).toBe(0);
  const tracks = backend.recordsOf(person).filter((record) => record.kind === "track" && record.deleted !== true);
  return Object.fromEntries(tracks.map((record) => [record.id, record.version]));
}

/** The backend's answer to what is sent now is lost, whether or not it took it. */
async function unanswered(world: MusicWorld, isApplied: boolean): Promise<void> {
  const { keys, store, reach } = world.world;
  const intent = keys.liveFor("files");
  const post: PostChangeset = async (body) => {
    if (isApplied && intent !== undefined) {
      expect(await reach.changeset(intent, body)).toMatchObject({ ok: true });
    }
    return { ok: false, status: 0, code: "unreachable" };
  };
  expect(await sendOutbox(store.outbox, post, undefined, "files")).toBe("held");
}

const versionOf = (world: MusicWorld, song: string): unknown =>
  world.world.storage.sql.exec("SELECT version FROM music_tracks WHERE id = ?", song).toArray()[0]?.version;

describe("a song that moves into Locked", () => {
  it("leaves the library, its playlists, search and the commands, and nothing of it stays under a key your Sylo holds", async () => {
    await inMusic(
      async (world) => {
        const [first, secret, last] = (await library(world, "First", "Kumquat Nights", "Last")) as [string, string, string];
        world.music.edit(socket, { type: "music_edit", opId: id(), track: secret, fields: { favourite: true, artist: "The Hidden" } });
        playlist(world, "Road", [first, secret, last]);
        const before = world.told.length;
        await device.putIn(world, secret);

        expect(songs(world).sort()).toEqual([first, last].sort());
        for (const extra of [{ query: "kumquat" }, { artist: "The Hidden" }, { favourites: true }]) {
          expect(songs(world, extra), JSON.stringify(extra)).toEqual([]);
        }
        expect(lists(world)).toEqual({ road: [first, last] });
        expect(world.told.slice(before)).toEqual(
          expect.arrayContaining([expect.objectContaining({ type: "music_gone", tracks: [secret] }), expect.objectContaining({ type: "playlist" })]),
        );
        const commands = world.music.commandsFor(world.work("run:a"));
        expect(JSON.stringify(await commands.list({ limit: 50 }))).not.toContain("Kumquat");

        expect(world.world.storage.sql.exec("SELECT id FROM music_tracks WHERE id = ?", secret).toArray()).toEqual([]);
        expect(outbox(world, "track").filter((change) => change.record === secret && change.op === "put")).toEqual([]);
        // The record is the one an edge that knows nothing of songs in Locked reads: what is kept of the song is beside it, sealed under the item's own key.
        const record = outer(world, secret);
        expect(Object.keys(record).sort()).toEqual(["at", "locked", "pieces", "sha256", "size", "v"]);
        expect(JSON.stringify(record)).not.toMatch(/kumquat|hidden/iu);
        const kept = beside(world, secret);
        expect(kept).toBeDefined();
        expect(new TextDecoder("latin1").decode(kept)).not.toMatch(/kumquat|hidden/iu);
        expect(() => world.world.keys.open(lockedBesideContext(secret) as never, kept ?? new Uint8Array())).toThrow();
        expect(world.logs.concat(world.world.logged).join()).not.toMatch(/kumquat|hidden/iu);
      },
      { lock: true },
    );
  });

  it("is back as it was when it comes out, also after a restart: its hearts, plays and words, and its place in each playlist", async () => {
    await inMusic(
      async (world) => {
        const [a, b, c, d] = (await library(world, "A", "B", "C", "D")) as [string, string, string, string];
        world.music.edit(socket, { type: "music_edit", opId: id(), track: b, fields: { favourite: true, artist: "Someone" } });
        world.music.played({ type: "music_played", tracks: [b, b] });
        const was = track(world, b);
        playlist(world, "Road", [a, b, c, d]);
        playlist(world, "Twice", [b, a, b]);
        playlist(world, "Without", [a]);
        const gone = playlist(world, "Gone", [b]);
        // Together, then one by one the other way round: a place is found again by the songs beside it.
        await device.putIn(world, b, c);
        expect(lists(world)).toEqual({ road: [a, d], twice: [a], without: [a], gone: [] });
        world.music.playlistDelete(socket, { type: "playlist_delete", opId: id(), id: gone });
        const after = woken(world);
        await device.takeOut(after, c);
        await device.takeOut(after, b);
        expect(track(after, b)).toEqual(was);
        expect(lists(after)).toEqual({ road: [a, b, c, d], twice: [b, a, b], without: [a] });
        expect([beside(world, b), beside(world, c)]).toEqual([undefined, undefined]);
        expect(track(woken(world), b)).toEqual(was);
      },
      { lock: true },
    );
  });

  it("is taken from the backend too, also when its last change never went, and its record goes on after the delete when it is back", async () => {
    await inMusic(
      async (world) => {
        const [song] = (await library(world, "Sent")) as [string];
        // Its first version went; the second waits.
        expect(await sent(world)).toEqual({ [song]: 1 });
        world.music.played({ type: "music_played", tracks: [song] });
        expect(outbox(world, "track")).toEqual([{ op: "put", record: song, version: 2 }]);
        await device.putIn(world, song);
        expect(outbox(world, "track")).toEqual([{ op: "delete", record: song, version: 2 }]);
        expect(await sent(world)).toEqual({});

        const [other] = (await library(world, "Whole")) as [string];
        expect(await sent(world)).toEqual({ [other]: 1 });
        await device.putIn(world, other);
        await device.takeOut(world, other);
        expect(outbox(world, "track")).toEqual([
          { op: "delete", record: other, version: 2 },
          { op: "put", record: other, version: 3 },
        ]);
        await device.takeOut(world, song);
        expect(await sent(world)).toEqual({ [other]: versionOf(world, other), [song]: versionOf(world, song) });
      },
      { lock: true },
    );
  });

  it("moves nothing when the song changed while its file was sealed, and loses no change", async () => {
    await inMusic(
      async (world) => {
        const [song, other] = (await library(world, "Hearted", "Other")) as [string, string];
        const moving = device.ask(world, [song, other]);
        const songOf = world.music.songOf.bind(world.music);
        // The heart lands once the song was read to be sealed.
        let isRead = false;
        world.music.songOf = (each) => {
          const kept = songOf(each);
          if (each === song && !isRead) {
            isRead = true;
            queueMicrotask(() => world.music.edit(socket, { type: "music_edit", opId: id(), track: song, fields: { favourite: true } }));
          }
          return kept;
        };
        expect(await moving).toMatchObject({ outcome: "refused", code: "busy" });
        expect(isRead).toBe(true);
        expect(songs(world).sort()).toEqual([song, other].sort());
        expect(track(world, song)?.favourite).toBe(true);
        await device.putIn(world, song);
        await device.takeOut(world, song);
        expect(track(world, song)?.favourite).toBe(true);
      },
      { lock: true },
    );
  });

  it("goes for good with the locked file, with Locked itself and with a wipe", async () => {
    await inMusic(
      async (world) => {
        const [deleted, destroyed, kept] = (await library(world, "Deleted", "Destroyed", "Kept")) as [string, string, string];
        playlist(world, "Road", [deleted, destroyed, kept]);
        await device.putIn(world, deleted, destroyed);
        const rows = () => world.world.storage.sql.exec("SELECT id FROM files WHERE beside IS NOT NULL").toArray();
        expect(rows()).toHaveLength(2);
        await world.files.itemsTrash(world.world.socket, { type: "items_trash", opId: id(), items: [deleted] });
        await world.files.itemsDelete(world.world.socket, { type: "items_delete", opId: id(), items: [deleted] });
        expect(world.world.sent.at(-1)).toMatchObject({ outcome: "done" });
        expect(rows()).toEqual([{ id: destroyed }]);
        await world.files.lockDelete(world.world.socket, { type: "lock_delete", opId: id() });
        expect(world.world.sent.at(-1)).toMatchObject({ outcome: "done" });
        expect(rows()).toEqual([]);
        expect(songs(world)).toEqual([kept]);
        expect(lists(world)).toEqual({ road: [kept] });

        world.music.forget();
        for (const table of ["music_tracks", "music_playlists"]) {
          expect(world.world.storage.sql.exec(`SELECT * FROM ${table}`).toArray(), table).toEqual([]);
        }
        expect([...world.world.storage.kv.list({ prefix: "music-cover" })]).toEqual([]);
      },
      { lock: true },
    );
  });

  it("is no longer shown when its file was locked before songs went in with their files, and shows again when that comes out", async () => {
    await inMusic(
      async (world) => {
        const [early, other] = (await library(world, "Early", "Other")) as [string, string];
        // As it was then: the file goes in and Music keeps its record.
        world.music.fileGone = () => undefined;
        world.music.songOf = () => undefined;
        await device.putIn(world, early);
        expect(beside(world, early)).toBeUndefined();
        const after = woken(world);
        expect(songs(after)).toEqual([other]);
        await device.takeOut(after, early);
        expect(songs(after).sort()).toEqual([early, other].sort());
      },
      { lock: true },
    );
  });

  it("keeps a track that did not open when its file was locked, unseen, and shows it again once the file is out and it opens", async () => {
    await inMusic(
      async (world) => {
        const [damaged, other] = (await library(world, "Damaged", "Other")) as [string, string];
        const { sql } = world.world.storage;
        const sealed = sql.exec("SELECT sealed FROM music_tracks WHERE id = ?", damaged).one().sealed as ArrayBuffer;
        sql.exec("UPDATE music_tracks SET sealed = zeroblob(64) WHERE id = ?", damaged);
        const blind = woken(world);
        await device.putIn(blind, damaged);
        expect(sql.exec("SELECT hidden FROM music_tracks WHERE id = ?", damaged).toArray()).toEqual([{ hidden: 1 }]);
        expect(outbox(world, "track").filter((change) => change.record === damaged && change.op === "delete")).toEqual([]);
        // It opens again: while the file is in Locked nothing shows it.
        sql.exec("UPDATE music_tracks SET sealed = ? WHERE id = ?", sealed, damaged);
        const sees = woken(world);
        expect(songs(sees)).toEqual([other]);
        await device.takeOut(sees, damaged);
        expect(songs(sees).sort()).toEqual([damaged, other].sort());
        expect(track(sees, damaged)?.title).toBe("Damaged");
      },
      { lock: true },
    );
  });

  it("is not added when its file goes into Locked while the add reads the others: nothing is", async () => {
    await inMusic(
      async (world) => {
        const [first, second] = [await keepSong(world, "First.mp3"), await keepSong(world, "Second.mp3")];
        let isMoving = true;
        world.script.opening = async (each) => {
          if (each === second && isMoving) {
            isMoving = false;
            await device.putIn(world, first);
          }
        };
        await world.music.add(socket, { type: "music_add", opId: id(), files: [first, second] });
        expect(world.sent.at(-1)).toMatchObject({ type: "music_result", outcome: "refused", code: "not_found" });
        expect(world.world.storage.sql.exec("SELECT id FROM music_tracks").toArray()).toEqual([]);

        await device.takeOut(world, first);
        isMoving = true;
        await expect(world.music.commandsFor(world.work("run:a")).add([first, second])).rejects.toMatchObject({ error: { code: "not_found" } });
        expect(world.world.storage.sql.exec("SELECT id FROM music_tracks").toArray()).toEqual([]);
        expect(outbox(world, "track")).toEqual([]);
      },
      { lock: true },
    );
  });

  it("is copied to the backend once it is out, also when nothing of it had ever been sent", async () => {
    await inMusic(
      async (world) => {
        const [once, twice] = (await library(world, "Once", "Twice")) as [string, string];
        await device.putIn(world, once);
        await device.takeOut(world, once);
        for (let round = 0; round < 2; round++) {
          await device.putIn(world, twice);
          await device.takeOut(world, twice);
        }
        // The backend never saw either, so it takes a first version alone.
        expect(await sent(world)).toEqual({ [once]: 1, [twice]: 1 });
        expect([versionOf(world, once), versionOf(world, twice)]).toEqual([1, 1]);
        // The row says the same after a restart, and the next change follows.
        const after = woken(world);
        expect(track(after, twice)?.title).toBe("Twice");
        after.music.played({ type: "music_played", tracks: [once] });
        expect(await sent(after)).toEqual({ [once]: 2, [twice]: 1 });
      },
      { lock: true },
    );
  });

  it.each([
    { how: "goes into Locked", isApplied: true },
    { how: "goes into Locked", isApplied: false },
    { how: "is removed from Music", isApplied: true },
    { how: "is removed from Music", isApplied: false },
  ])(
    "leaves nothing at the backend when it $how while its last change is unanswered (applied $isApplied), and is there again as it is once it is back",
    async (each) => {
      await inMusic(
        async (world) => {
          const [song, other] = (await library(world, "Leaving", "Staying")) as [string, string];
          expect(await sent(world)).toEqual({ [song]: 1, [other]: 1 });
          world.music.played({ type: "music_played", tracks: [song, other] });
          await unanswered(world, each.isApplied);
          const isLocked = each.how === "goes into Locked";
          if (isLocked) {
            await device.putIn(world, song);
          } else {
            await world.music.remove(socket, { type: "music_remove", opId: id(), tracks: [song], delete: false });
          }
          expect(songs(world)).toEqual([other]);
          expect(await sent(world)).toEqual({ [other]: 2 });
          if (isLocked) {
            await device.takeOut(world, song);
          } else {
            await world.music.add(socket, { type: "music_add", opId: id(), files: [song] });
          }
          expect(await sent(world)).toEqual({ [other]: 2, [song]: versionOf(world, song) });
        },
        { lock: true },
      );
    },
  );

  it("puts nothing beside a file that is no song", async () => {
    await inMusic(
      async (world) => {
        const file = await keepSong(world, "Memo.mp3");
        await device.putIn(world, file);
        expect(beside(world, file)).toBeUndefined();
        await device.takeOut(world, file);
        expect(songs(world)).toEqual([]);
      },
      { lock: true },
    );
  });
});

it("a playlist whose first version never went is copied to the backend as it is", async () => {
  await inMusic(async (world) => {
    const [song] = (await library(world, "Song")) as [string];
    const list = playlist(world, "Road", []);
    // Set aside, as one sealed to an epoch no key held opens is.
    world.world.storage.sql.exec("DELETE FROM outbox WHERE kind = 'playlist'");
    playlist(world, "Road", [song], list);
    expect(outbox(world, "playlist")).toEqual([{ op: "put", record: list, version: 2 }]);
    await sent(world);
    const { backend, person, storage } = world.world;
    const kept = backend.recordsOf(person).filter((record) => record.kind === "playlist");
    expect(kept.map((record) => [record.id, record.version])).toEqual([[list, 1]]);
    const opened = person.open("files", { use: "record", scope: "files", kind: "playlist", id: list, version: 1 }, kept[0]?.envelope ?? new Uint8Array());
    expect(JSON.parse(opened)).toMatchObject({ name: "Road", tracks: [song] });
    expect(storage.sql.exec("SELECT version FROM music_playlists WHERE id = ?", list).toArray()).toEqual([{ version: 1 }]);
    expect(lists(woken(world))).toEqual({ road: [song] });
  });
});

describe("a song's place in a playlist", () => {
  const back = (tracks: string[], order: readonly string[]): string[] => {
    let now = [...tracks];
    const taken = new Map<string, ReturnType<typeof placesIn>>();
    for (const song of order) {
      taken.set(song, placesIn("p", now, song));
      now = now.filter((each) => each !== song);
    }
    for (const song of order) {
      for (const place of taken.get(song) ?? []) {
        now = putBack(now, song, place);
      }
    }
    return now;
  };

  it("is the one it had, also when songs beside it went before it", () => {
    expect(back(["a", "b", "c"], ["a", "b"])).toEqual(["a", "b", "c"]);
    expect(back(["a", "b", "c"], ["c", "b"])).toEqual(["a", "b", "c"]);
    expect(back(["a", "b", "a", "c"], ["a"])).toEqual(["a", "b", "a", "c"]);
    expect(back(["a"], ["a"])).toEqual(["a"]);
  });

  it("follows the songs beside it in a list that changed, and is as far in as it was where none is left", () => {
    const [place] = placesIn("p", ["a", "b", "c", "d"], "c");
    if (place === undefined) {
      throw new Error("no place");
    }
    expect(putBack(["x", "b", "y", "d"], "c", place)).toEqual(["x", "b", "c", "y", "d"]);
    expect(putBack(["x", "d", "y"], "c", place)).toEqual(["x", "c", "d", "y"]);
    expect(putBack(["x", "y", "z"], "c", place)).toEqual(["x", "y", "c", "z"]);
    expect(putBack(["x"], "c", place)).toEqual(["x", "c"]);
  });

  it("is read back only from bytes that are a song's", () => {
    const file = `f${"A".repeat(21)}`;
    const record = trackRecordSchema.parse({ v: 1, file, title: "T", source: "upload", favourite: false, addedAt: 1, plays: 0 });
    const song = { v: 1 as const, track: record, version: 1, size: 1, media: "audio/mpeg", places: [] };
    expect(decodeLockedSong(encodeLockedSong(song))).toEqual(song);
    for (const bytes of ["", "{}", JSON.stringify({ ...song, more: 1 })]) {
      expect(decodeLockedSong(new TextEncoder().encode(bytes))).toBeUndefined();
    }
  });
});
