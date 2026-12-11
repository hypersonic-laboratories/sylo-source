// The person's library in workerd: tracks added from their own Files and sealed under `files`, listed, searched and paged, kept in step with Files' Trash and deletes,
// and capped. The guards: sealing, own-object only, the Files hook, caps and favourites.
import { encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import { MAX_TRACKS, MUSIC_PAGE_TRACKS, type MusicTrack } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";
import { inMusic, keepSong, type MusicWorld } from "./desk-world.ts";
import { filtered, inOrder, matchesQuery, pageOf } from "./library.ts";
import { MUSIC_TABLES, MusicStore } from "./store.ts";

const FOREIGN = `f${"A".repeat(21)}`;
let counter = 0;
const id = (): string => `req${++counter}`;
const add = (world: MusicWorld, files: string[], source?: "upload" | "drive") =>
  world.music.add({} as WebSocket, { type: "music_add", opId: id(), files, ...(source === undefined ? {} : { source }) });
const list = (world: MusicWorld, extra: Record<string, unknown> = {}) => {
  world.music.list({} as WebSocket, { type: "music_list", requestId: id(), ...extra } as never);
  const page = world.sent.at(-1);
  return page?.type === "music_page" ? page : undefined;
};
const result = (world: MusicWorld) => {
  const last = world.sent.at(-1);
  return last?.type === "music_result" ? (last.code ?? last.outcome) : undefined;
};
/** Every value of the music tables as text, as a read of the object's storage would see it. */
function stored(world: MusicWorld): string {
  const rows = MUSIC_TABLES.flatMap((table) => world.world.storage.sql.exec(`SELECT * FROM ${table}`).toArray());
  return rows
    .map((row) =>
      Object.values(row)
        .map((value) => (value instanceof ArrayBuffer ? new TextDecoder("latin1").decode(value) : String(value)))
        .join("|"),
    )
    .join("\n");
}
const track = (n: number): MusicTrack => ({
  id: `f${String(n).padStart(21, "0")}`,
  file: `f${String(n).padStart(21, "0")}`,
  title: `Song ${n}`,
  source: "upload",
  favourite: n % 7 === 0,
  addedAt: 1000 + Math.floor(n / 3),
  plays: 0,
  size: 4_000_000,
  media: "audio/mpeg",
});

describe("the library's order and pages", () => {
  it("pages a 5,000-track library in 25 pages, each track once, and a search answers one page of matches", () => {
    const all = inOrder(Array.from({ length: MAX_TRACKS }, (_, n) => track(n)));
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = pageOf(all, cursor);
      expect(page.tracks.length).toBeLessThanOrEqual(MUSIC_PAGE_TRACKS);
      for (const each of page.tracks) {
        expect(seen.has(each.id)).toBe(false);
        seen.add(each.id);
      }
      cursor = page.cursor;
      pages += 1;
    } while (cursor !== undefined);
    expect(pages).toBe(25);
    expect(seen.size).toBe(MAX_TRACKS);
    expect(filtered(all, { query: "song" }).length).toBe(MAX_TRACKS);
  });

  it("matches case- and accent-insensitively, by every word, and filters favourites, artists and a playlist's order", () => {
    const base = track(1);
    const song = { ...base, title: "Café del Mar", artist: "José González", album: "Sûr" };
    expect(matchesQuery(song, "CAFE mar")).toBe(true);
    expect(matchesQuery(song, "gonzalez jose")).toBe(true);
    expect(matchesQuery(song, "sur")).toBe(true);
    expect(matchesQuery(song, "cafe tea")).toBe(false);
    const other = { ...track(2), title: "Other", favourite: true, albumArtist: "Jose Gonzalez" };
    expect(filtered([song, other], { favourites: true }).map((each) => each.id)).toEqual([other.id]);
    expect(filtered([song, other], { artist: "jose gonzalez" }).map((each) => each.id)).toEqual([song.id, other.id]);
    expect(filtered([song, other], { playlist: [other.id, song.id] }).map((each) => each.id)).toEqual([other.id, song.id]);
  });
});

describe("adding songs", () => {
  it("keeps a track sealed: its words are in no clear column, and the tags' file name is its title", async () => {
    await inMusic(async (world) => {
      const song = await keepSong(world, "Zebra Crossing Anthem.mp3");
      await add(world, [song]);
      expect(result(world)).toBe("done");
      const page = list(world);
      expect(page?.tracks.map((each) => each.title)).toEqual(["Zebra Crossing Anthem"]);
      expect(page?.tracks[0]).toMatchObject({ id: song, source: "upload", favourite: false, plays: 0, media: "audio/mpeg" });
      expect(stored(world)).not.toContain("Zebra");
      expect(world.world.store.copies).toBeDefined();
      expect(world.told.map((frame) => frame.type)).toContain("music_track");
    });
  });

  it("answers with frames the codec writes: a page and a broadcast of real tracks carry no record version", async () => {
    await inMusic(async (world) => {
      const song = await keepSong(world, "Wire.mp3");
      await add(world, [song]);
      const page = list(world);
      expect(page?.tracks).toHaveLength(1);
      expect(page?.tracks[0]).not.toHaveProperty("v");
      for (const frame of [...world.sent, ...world.told]) {
        expect(() => encodeServerFrame(frame, OWN_SPEECH)).not.toThrow();
      }
    });
  });

  it("takes only this person's own files: a foreign id is not_found after one lookup, and nothing is written", async () => {
    await inMusic(async (world) => {
      const mine = await keepSong(world, "Mine.mp3");
      await add(world, [FOREIGN]);
      expect(result(world)).toBe("not_found");
      expect(world.opened).toEqual([FOREIGN]);
      await add(world, [mine, FOREIGN]);
      expect(result(world)).toBe("not_found");
      expect(list(world)?.tracks).toEqual([]);
    });
  });

  it("refuses a file that is not audio, and a second add of a track changes nothing", async () => {
    await inMusic(async (world) => {
      const note = await world.files
        .filesFor({ key: "run:t", owners: () => true })
        .save({ bytes: new TextEncoder().encode("hello"), name: "n.txt", media: "text/plain", source: { kind: "output" } });
      if (!note.ok) {
        throw new Error("not kept");
      }
      await add(world, [note.entry.id]);
      expect(result(world)).toBe("invalid");
      const song = await keepSong(world, "A.mp3");
      await add(world, [song], "drive");
      await add(world, [song]);
      expect(result(world)).toBe("done");
      expect(list(world)?.tracks).toHaveLength(1);
      expect(list(world)?.tracks[0]?.source).toBe("drive");
    });
  });

  it("opens an id sent twice in one frame once", async () => {
    await inMusic(async (world) => {
      const song = await keepSong(world, "Twice.mp3");
      await add(world, [song, song, song]);
      expect(result(world)).toBe("done");
      expect(world.opened).toEqual([song]);
      expect(list(world)?.tracks).toHaveLength(1);
    });
  });

  it("refuses past the cap with nothing written", async () => {
    await inMusic(async (world) => {
      const seeding = new MusicStore({ storage: world.world.storage, keys: world.world.keys, copies: world.world.store.copies, sent: () => undefined });
      const record = { v: 1 as const, file: FOREIGN, title: "x", source: "upload" as const, favourite: false, addedAt: 1, plays: 0 };
      for (let n = 0; n < MAX_TRACKS - 1; n++) {
        seeding.putTrack(`f${String(n).padStart(21, "0")}`, { ...record, file: `f${String(n).padStart(21, "0")}` }, { size: 1, media: "audio/mpeg" });
      }
      const one = await keepSong(world, "One.mp3");
      const two = await keepSong(world, "Two.mp3");
      await add(world, [one, two]);
      expect(result(world)).toBe("limit_reached");
      expect(world.world.storage.sql.exec("SELECT COUNT(*) AS n FROM music_tracks").one().n).toBe(MAX_TRACKS - 1);
      await add(world, [one]);
      expect(result(world)).toBe("done");
    });
  }, 60_000);
});

describe("the library and the Drive's Trash", () => {
  it("never lists a trashed file's track, brings it back on a restore, and drops it when the file is deleted for good", async () => {
    await inMusic(async (world) => {
      const song = await keepSong(world, "Gone Girl.mp3");
      await add(world, [song]);
      const socket = world.world.socket;
      await world.files.itemsTrash(socket, { type: "items_trash", opId: id(), items: [song] });
      expect(list(world)?.tracks).toEqual([]);
      expect(world.told.some((frame) => frame.type === "music_gone" && frame.tracks.includes(song))).toBe(true);
      await world.files.itemsRestore(socket, { type: "items_restore", opId: id(), items: [song] });
      expect(list(world)?.tracks.map((each) => each.id)).toEqual([song]);
      await world.files.itemsTrash(socket, { type: "items_trash", opId: id(), items: [song] });
      await world.files.trashEmpty(socket, { type: "trash_empty", opId: id() });
      expect(list(world)?.tracks).toEqual([]);
      expect(world.world.storage.sql.exec("SELECT COUNT(*) AS n FROM music_tracks").one().n).toBe(0);
    });
  });

  it("removes from Music and leaves the file, or deletes the file and so the track", async () => {
    await inMusic(async (world) => {
      const keep = await keepSong(world, "Keep.mp3");
      const drop = await keepSong(world, "Drop.mp3");
      await add(world, [keep, drop]);
      await world.music.remove({} as WebSocket, { type: "music_remove", opId: id(), tracks: [keep], delete: false });
      expect(list(world)?.tracks.map((each) => each.id)).toEqual([drop]);
      expect(await world.files.filesFor({ key: "run:r", owners: () => true }).info(keep)).toBeDefined();
      await world.music.remove({} as WebSocket, { type: "music_remove", opId: id(), tracks: [drop], delete: true });
      expect(list(world)?.tracks).toEqual([]);
      const gone = await world.files.filesFor({ key: "run:r", owners: () => true }).info(drop);
      expect(gone).toBeUndefined();
    });
  });
});

describe("favourites, edits, playlists and plays", () => {
  it("hearts a track, corrects a field, lists favourites alone and keeps a playlist of tracks that exist", async () => {
    await inMusic(async (world) => {
      const a = await keepSong(world, "A.mp3");
      const b = await keepSong(world, "B.mp3");
      await add(world, [a, b]);
      world.music.edit({} as WebSocket, { type: "music_edit", opId: id(), track: a, fields: { favourite: true, artist: "Someone", durationMs: 99_000 } });
      expect(result(world)).toBe("done");
      expect(list(world, { favourites: true })?.tracks.map((each) => each.id)).toEqual([a]);
      expect(list(world, { query: "someone" })?.tracks.map((each) => each.id)).toEqual([a]);
      world.music.playlistPut({} as WebSocket, { type: "playlist_put", opId: id(), name: "Road", tracks: [b, a] });
      const playlist = world.told.findLast((frame) => frame.type === "playlist");
      const listId = playlist?.type === "playlist" ? playlist.playlist.id : "";
      expect(list(world, { playlist: listId })?.tracks.map((each) => each.id)).toEqual([b, a]);
      world.music.playlistPut({} as WebSocket, { type: "playlist_put", opId: id(), name: "Bad", tracks: [FOREIGN] });
      expect(result(world)).toBe("not_found");
      world.music.playlistDelete({} as WebSocket, { type: "playlist_delete", opId: id(), id: listId as never });
      expect(result(world)).toBe("done");
      expect(stored(world)).not.toContain("Road");
    });
  });

  it("writes one batch of plays as one write, counting a track once for each play", async () => {
    await inMusic(async (world) => {
      const ids: string[] = [];
      for (let n = 0; n < 5; n++) {
        ids.push(await keepSong(world, `P${n}.mp3`));
      }
      await add(world, ids);
      const before = world.sentCount;
      world.music.played({ type: "music_played", tracks: Array.from({ length: 50 }, (_, n) => ids[n % 5] as string) });
      expect(world.sentCount - before).toBe(1);
      expect(list(world)?.tracks.map((each) => each.plays)).toEqual([10, 10, 10, 10, 10]);
    });
  });
});
