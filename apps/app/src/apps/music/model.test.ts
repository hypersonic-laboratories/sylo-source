import type { MusicTrack } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";

import {
  barRoom,
  clock,
  favouriteSongs,
  foot,
  groupAlbums,
  groupArtists,
  hexOfBase64url,
  madeSongs,
  miniShown,
  playlistSongs,
  recentlyAdded,
  searchSongs,
  songArtist,
  subline,
  takeLabel,
  toPlayerTrack,
  UNKNOWN_KEY,
  unknownArtist,
} from "./model";

let n = 0;
const song = (over: Partial<MusicTrack> = {}): MusicTrack => ({
  id: `f${String(++n).padStart(21, "0")}`,
  file: `f${String(n).padStart(21, "0")}`,
  title: `Song ${n}`,
  source: "upload",
  favourite: false,
  addedAt: n,
  plays: 0,
  size: 1000,
  media: "audio/mpeg",
  ...over,
});

describe("grouping", () => {
  const tracks = [
    song({ title: "B side", album: "Two", artist: "Ana", trackNo: 2 }),
    song({ title: "A side", album: "Two", artist: "Ana", trackNo: 1, year: 1999 }),
    song({ title: "Solo", artist: "Ana" }),
    song({ title: "Duet", album: "Two", artist: "Guest", albumArtist: "Ana", trackNo: 3 }),
    song({ title: "Other", album: "Two", artist: "Bo" }),
    song({ title: "Untagged" }),
  ];

  it("finds an album by its artist and name, its songs in track order, the album artist over a song's own", () => {
    const albums = groupAlbums(tracks);
    expect(albums.map((a) => `${a.artist}/${a.title}`)).toEqual(["Ana/Two", "Bo/Two", "/"]);
    expect(albums[2]).toMatchObject({ key: UNKNOWN_KEY });
    expect(albums[2]?.songs.map((s) => s.title).sort()).toEqual(["Solo", "Untagged"]);
    expect(albums[0]?.songs.map((s) => s.title)).toEqual(["A side", "B side", "Duet"]);
    expect(albums[0]?.year).toBe(1999);
  });

  it("finds an artist by album artist or artist, and puts a song with none last under Unknown artist", () => {
    const artists = groupArtists(tracks);
    expect(artists.map((a) => a.name)).toEqual(["Ana", "Bo", ""]);
    expect(artists[2]).toMatchObject({ key: UNKNOWN_KEY });
    expect(artists[2]?.songs.map((s) => s.title)).toEqual(["Untagged"]);
    expect(artists[0]?.songs.map((s) => s.title).sort()).toEqual(["A side", "B side", "Duet", "Solo"]);
    expect(artists[0]?.albums).toHaveLength(1);
  });
});

describe("a made song with no artist", () => {
  it("sits under the name the person gave their Sylo, in the artists and the albums", () => {
    const made = song({ title: "Jingle", source: "made", album: "Made" });
    expect(groupArtists([made, song({ title: "Plain" })], "Sylo").map((a) => a.name)).toEqual(["Sylo", ""]);
    expect(groupAlbums([made], "Sylo")[0]?.artist).toBe("Sylo");
  });
});

describe("two takes of one title", () => {
  const take = (job: string, n: 1 | 2, id?: string) =>
    song({ title: "Jingle", source: "made", ...(id === undefined ? {} : { id }), made: { instrumental: false, length: 30, job: job as never, take: n } });
  it("tells the takes apart while both are held, and says nothing once one is kept or for another song", () => {
    const a = take("j000000000000000000001", 1);
    const b = take("j000000000000000000001", 2);
    expect(takeLabel(a, [a, b])).toBe("Take 1");
    expect(takeLabel(b, [a, b])).toBe("Take 2");
    expect(takeLabel(a, [a])).toBeUndefined();
    expect(takeLabel(a, [a, take("j000000000000000000002", 2)])).toBeUndefined();
    expect(takeLabel(song(), [a, b])).toBeUndefined();
  });
});

describe("the line under a title", () => {
  it("puts the take label before the artist, and drops what is empty", () => {
    expect(subline("Take 1", "Your Sylo")).toBe("Take 1 · Your Sylo");
    expect(subline(undefined, "Your Sylo")).toBe("Your Sylo");
    expect(subline("Take 2", "")).toBe("Take 2");
    expect(subline(undefined, undefined)).toBe("");
  });
});

describe("searching", () => {
  const tracks = [song({ title: "Déjà vu", artist: "Beyoncé" }), song({ title: "Road trip", album: "Highway" })];

  it("ignores case and accents and needs every word", () => {
    expect(searchSongs(tracks, "BEYONCE deja").map((s) => s.title)).toEqual(["Déjà vu"]);
    expect(searchSongs(tracks, "highway trip").map((s) => s.title)).toEqual(["Road trip"]);
    expect(searchSongs(tracks, "highway deja")).toEqual([]);
    expect(searchSongs(tracks, "  ")).toHaveLength(2);
  });
});

describe("the shortcuts", () => {
  it("lists the newest first, the hearted ones, and the made ones", () => {
    const a = song({ addedAt: 5, favourite: true });
    const b = song({ addedAt: 9, source: "made" });
    const c = song({ addedAt: 1 });
    expect(recentlyAdded([a, b, c], 2).map((s) => s.id)).toEqual([b.id, a.id]);
    expect(favouriteSongs([a, b, c])).toEqual([a]);
    expect(madeSongs([a, b, c])).toEqual([b]);
  });

  it("keeps a playlist's own order and skips a song that is gone", () => {
    const a = song();
    const b = song();
    const list = { id: `p${"a".repeat(21)}`, name: "Run", tracks: [b.id, "f" + "z".repeat(21), a.id], at: 1 };
    expect(playlistSongs(list, { [a.id]: a, [b.id]: b }).map((s) => s.id)).toEqual([b.id, a.id]);
  });
});

describe("the player's song", () => {
  it("takes the file's digest as lower-case hex, and is none without it", () => {
    const digest = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"; // 0x00..0x1f
    expect(hexOfBase64url(digest)).toBe("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
    const track = toPlayerTrack(song({ title: "T", artist: "A", durationMs: 1234 }), digest, "Unknown artist", "Sylo");
    expect(track).toMatchObject({ title: "T", artist: "A", durationMs: 1234, sizeBytes: 1000 });
    expect(toPlayerTrack(song(), undefined, "Unknown artist", "Sylo")).toBeUndefined();
    expect(toPlayerTrack(song(), "***", "Unknown artist", "Sylo")).toBeUndefined();
    expect(toPlayerTrack(song(), digest, "Unknown artist", "Sylo")?.artist).toBe("Unknown artist");
  });

  it("hands the player no generated cover, and names a made song's artist for the lock screen", () => {
    const sha = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
    expect(toPlayerTrack(song({ title: "T" }), sha, "Unknown artist", "Sylo")).toMatchObject({ artworkUrl: undefined, artist: "Unknown artist" });
    expect(toPlayerTrack(song({ source: "made" }), sha, "Unknown artist", "Sylo")?.artist).toBe("Sylo");
    expect(toPlayerTrack(song({ source: "made", artist: "Ana" }), sha, "Unknown artist", "Sylo")?.artist).toBe("Ana");
  });

  it("writes a length as the player draws it", () => {
    expect(clock(187_000)).toBe("3:07");
    expect(clock(3_723_000)).toBe("1:02:03");
    expect(clock(undefined)).toBe("");
  });
});

describe("the mini-player and Now Playing's queue", () => {
  it("is drawn over every page but Now Playing, and only while something is queued", () => {
    expect(miniShown("/music", true)).toBe(true);
    expect(miniShown("/music/album/x", true)).toBe(true);
    expect(miniShown("/music/now", true)).toBe(false);
    expect(miniShown("/music/now/", true)).toBe(false);
    expect(miniShown("/music", false)).toBe(false);
  });

  it("leaves the queue's last row above the bar on a phone, and only the inset and a margin on a wide window", () => {
    expect(foot(34, false, 56, 16)).toBe(barRoom(34, 56, 16));
    expect(foot(34, false, 56, 16)).toBeGreaterThan(foot(34, true, 56, 16));
    expect(foot(34, true, 56, 16)).toBe(66);
  });
});

describe("a song with no artist", () => {
  const digest = "q83vEjSmHhdnwrVsJ0yWNNyVJ2K3Cu9JqS-BbJpAkHM";

  it("is the same words in the row, the player and the Artists group, for an untagged upload", () => {
    const untagged = song({ title: "untagged (2)" });
    const group = groupArtists([untagged]).map((each) => (each.name === "" ? unknownArtist() : each.name));
    expect(songArtist(untagged, "Sylo", unknownArtist())).toBe("Unknown artist");
    expect(toPlayerTrack(untagged, digest, unknownArtist(), "Sylo")?.artist).toBe("Unknown artist");
    expect(group).toEqual(["Unknown artist"]);
  });

  it("is the maker's name for a made song, in the row and the player, and the tagged artist first otherwise", () => {
    const made = song({ source: "made" });
    expect(songArtist(made, "Sylo", unknownArtist())).toBe("Sylo");
    expect(toPlayerTrack(made, digest, unknownArtist(), "Sylo")?.artist).toBe("Sylo");
    expect(songArtist(song({ artist: "Ana", albumArtist: "Band" }), "Sylo", unknownArtist())).toBe("Ana");
    expect(songArtist(song({ albumArtist: "Band" }), "Sylo", unknownArtist())).toBe("Band");
    expect(groupArtists([song({ artist: "Ana", albumArtist: "Band" })])[0]?.name).toBe("Band");
  });
});

describe("the line under a made song", () => {
  it("is one string on the library's row and on the mini player, and ends in the name the person gave their Sylo", () => {
    const made = song({ source: "made", made: { job: "j".repeat(22), take: 2, length: 60, instrumental: false } });
    const sibling = song({ source: "made", made: { job: "j".repeat(22), take: 1, length: 60, instrumental: false } });
    const take = takeLabel(made, [made, sibling]);
    const row = subline(take, songArtist(made, "Maplewood", unknownArtist()));
    const player = toPlayerTrack(made, "d".repeat(43), unknownArtist(), "Maplewood");
    expect(player).toBeDefined();
    const mini = subline(take, player?.artist);
    expect(mini).toBe(row);
    expect(mini.endsWith("Maplewood")).toBe(true);
  });
});
