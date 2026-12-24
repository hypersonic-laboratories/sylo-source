// The person's music (capability `music`): their songs, playlists and favourites, kept sealed in their own Sylo, and songs your Sylo makes from words. A song's bytes are a file of
// their Drive; Music keeps only metadata records beside it, a `track` for each song and a `playlist` for each list, both sealed under `files`. Artists and albums are not
// records: a device groups tracks by `albumArtist ?? artist` and `album`.
//
// Every frame below is taken only from a connection that said `music`, and the frames the server sends are lowered away for one that did not. Words a person typed or a
// file's tags held (a title, a lyric, a prompt) are content: they travel in these frames and in the sealed records, and are never logged.
import * as z from "zod";
import { fileId } from "./files.ts";
import { thumbRefSchema } from "./library-thumbs.ts";

export const MUSIC_CLIENT_TYPES = [
  "music_list",
  "music_add",
  "music_edit",
  "music_remove",
  "playlist_put",
  "playlist_delete",
  "music_make",
  "music_make_cancel",
  "music_keep_take",
  "music_played",
] as const;
export const MUSIC_SERVER_TYPES = ["music_page", "music_track", "music_gone", "playlist", "playlist_gone", "music_job", "music_result"] as const;

/** The most songs a library holds, playlists a person keeps, songs in one playlist, and songs one `music_add` names. */
export const MAX_TRACKS = 5000;
export const MAX_PLAYLISTS = 500;
export const MAX_PLAYLIST_TRACKS = 5000;
export const MAX_ADD_TRACKS = 200;
/** A page of the library: at most this many tracks or this many bytes of them, whichever comes first. */
export const MUSIC_PAGE_TRACKS = 200;
export const MUSIC_PAGE_BYTES = 120_000;
/** The most ids one `music_played` carries, and how often a device sends one while plays are pending (ms). */
export const MAX_PLAYED_IDS = 50;
export const PLAYS_BATCH_MS = 300_000;
/** The most takes a person's account may make in a UTC day, and requests of the screen that may be making at once. */
export const MUSIC_TAKES_PER_DAY = 16;
export const MUSIC_SCREEN_REQUESTS = 2;

const SOURCES = ["upload", "drive", "sylo", "made"] as const;
export type MusicSource = (typeof SOURCES)[number];

const text = (max: number) => z.string().min(1).max(max);
const ASK = /^[A-Za-z0-9_-]{22}$/;
const JOB = /^[A-Za-z0-9_-]{1,32}$/;
const PLAYLIST_ID = /^p[A-Za-z0-9_-]{21}$/;
export const musicAsk = z.string().regex(ASK);
export const playlistId = z.string().regex(PLAYLIST_ID);
const jobId = z.string().regex(JOB);

/** The song lengths a request may ask for, in seconds: the maker asks the same range. */
const MUSIC_SECONDS_MIN = 30;
const MUSIC_SECONDS_MAX = 240;

/** The thumbnail of a track's art: the reference a file's own thumbnail has. */
export const artSchema = thumbRefSchema;

/** What a made song was asked for, kept sealed so "make another like this" works. */
export const madeSchema = z.strictObject({
  prompt: text(1500).exactOptional(),
  lyrics: text(3000).exactOptional(),
  style: text(200).exactOptional(),
  instrumental: z.boolean(),
  length: z.int().min(MUSIC_SECONDS_MIN).max(MUSIC_SECONDS_MAX),
  job: jobId,
  take: z.union([z.literal(1), z.literal(2)]),
});
export type Made = z.infer<typeof madeSchema>;

const members = {
  file: fileId,
  title: text(200),
  artist: text(200).exactOptional(),
  album: text(200).exactOptional(),
  albumArtist: text(200).exactOptional(),
  trackNo: z.int().min(1).max(9999).exactOptional(),
  discNo: z.int().min(1).max(999).exactOptional(),
  year: z.int().min(1).max(9999).exactOptional(),
  genre: text(200).exactOptional(),
  durationMs: z.int().min(1).max(86_400_000).exactOptional(),
  art: artSchema.exactOptional(),
  source: z.enum(SOURCES),
  favourite: z.boolean(),
  made: madeSchema.exactOptional(),
  addedAt: z.int().min(0),
  plays: z.int().min(0),
  lastPlayedAt: z.int().min(0).exactOptional(),
};

/** A track's record, version 1, sealed under `files` as the kind `track` whose id is the file's. Written as JSON with these members alone. */
export const trackRecordSchema = z.strictObject({ v: z.literal(1), ...members });
export type TrackRecord = z.infer<typeof trackRecordSchema>;

/** A track as a device is told it: the record's members, its id, and the file's size and media type (so a device checks the bytes it fetches). */
export const musicTrackSchema = z.strictObject({ id: fileId, ...members, size: z.int().min(0), media: text(255) });
export type MusicTrack = z.infer<typeof musicTrackSchema>;

/** A playlist's record, version 1, sealed under `files` as the kind `playlist`: its name and its tracks' ids in order. */
export const playlistRecordSchema = z.strictObject({
  v: z.literal(1),
  name: text(400),
  tracks: z.array(fileId).max(MAX_PLAYLIST_TRACKS),
  at: z.int().min(0),
});
export type PlaylistRecord = z.infer<typeof playlistRecordSchema>;

/** How many songs on each side a locked song's place in a playlist is found again by: enough for an album that goes in and comes out one song at a time. */
export const LOCKED_SONG_NEAR = 40;
const near = z.array(fileId).max(LOCKED_SONG_NEAR);

/**
 * What is kept of a song while its file is in Locked, sealed under the item's own key beside the file (no frame carries it): its track, with the version its record had, and each
 * place it had in a playlist, as how many songs came before it and the nearest on each side, nearest first.
 */
export const lockedSongSchema = z.strictObject({
  v: z.literal(1),
  track: trackRecordSchema,
  version: z.int().min(1),
  size: z.int().min(0),
  media: text(255),
  places: z.array(z.strictObject({ list: playlistId, at: z.int().min(0), before: near, after: near })),
});
export type LockedSong = z.infer<typeof lockedSongSchema>;

export const playlistSchema = z.strictObject({ id: playlistId, name: text(400), tracks: z.array(fileId).max(MAX_PLAYLIST_TRACKS), at: z.int().min(0) });
export type Playlist = z.infer<typeof playlistSchema>;

/** A playlist's name: 1 to 100 code points. */
export function playlistNameOk(name: string): boolean {
  const points = [...name].length;
  return points >= 1 && points <= 100;
}

const CURSOR = /^[0-9]{1,16}:f[A-Za-z0-9_-]{21}$/;
const requestId = z.string().min(1).max(64);

// --- client to server ---

export const musicListFrameSchema = z.strictObject({
  type: z.literal("music_list"),
  requestId,
  cursor: z.string().regex(CURSOR).exactOptional(),
  query: text(400).exactOptional(),
  artist: text(200).exactOptional(),
  album: text(200).exactOptional(),
  playlist: playlistId.exactOptional(),
  favourites: z.literal(true).exactOptional(),
});

const uniqueIds = (max: number) =>
  z
    .array(fileId)
    .min(1)
    .max(max)
    .refine((ids) => new Set(ids).size === ids.length, "none twice");

export const musicAddFrameSchema = z.strictObject({
  type: z.literal("music_add"),
  opId: requestId,
  files: uniqueIds(MAX_ADD_TRACKS),
  source: z.enum(["upload", "drive"]).exactOptional(),
});

/** The members a device may correct. `durationMs` is taken only while the track has none. */
export const musicFieldsSchema = z
  .strictObject({
    title: members.title,
    artist: members.artist.unwrap().nullable(),
    album: members.album.unwrap().nullable(),
    albumArtist: members.albumArtist.unwrap().nullable(),
    trackNo: members.trackNo.unwrap().nullable(),
    discNo: members.discNo.unwrap().nullable(),
    year: members.year.unwrap().nullable(),
    genre: members.genre.unwrap().nullable(),
    durationMs: members.durationMs.unwrap(),
    favourite: z.boolean(),
  })
  .partial()
  .refine((fields) => Object.keys(fields).length > 0, "at least one member");
export type MusicFields = z.infer<typeof musicFieldsSchema>;

export const musicEditFrameSchema = z.strictObject({ type: z.literal("music_edit"), opId: requestId, track: fileId, fields: musicFieldsSchema });
/** "Remove from Music" leaves the file (`delete` false); "Delete" moves the file to Trash, and the track goes with it. */
export const musicRemoveFrameSchema = z.strictObject({
  type: z.literal("music_remove"),
  opId: requestId,
  tracks: uniqueIds(MAX_ADD_TRACKS),
  delete: z.boolean(),
});
export const playlistPutFrameSchema = z.strictObject({
  type: z.literal("playlist_put"),
  opId: requestId,
  id: playlistId.exactOptional(),
  name: text(400),
  tracks: z.array(fileId).max(MAX_PLAYLIST_TRACKS),
});
export const playlistDeleteFrameSchema = z.strictObject({ type: z.literal("playlist_delete"), opId: requestId, id: playlistId });

/** Exactly one of `prompt` and `lyrics` is checked by the desk with the plan's own rules (`musicBody`), so the screen and the desk cannot disagree. */
export const musicMakeFrameSchema = z.strictObject({
  type: z.literal("music_make"),
  ask: musicAsk,
  prompt: text(1500).exactOptional(),
  lyrics: text(3000).exactOptional(),
  style: text(200).exactOptional(),
  instrumental: z.boolean().exactOptional(),
  length: z.int().min(MUSIC_SECONDS_MIN).max(MUSIC_SECONDS_MAX),
  takes: z.union([z.literal(1), z.literal(2)]),
  title: text(100).exactOptional(),
});
export const musicMakeCancelFrameSchema = z.strictObject({ type: z.literal("music_make_cancel"), ask: musicAsk });
export const musicKeepTakeFrameSchema = z.strictObject({
  type: z.literal("music_keep_take"),
  opId: requestId,
  job: jobId,
  take: z.union([z.literal(1), z.literal(2)]),
});
/** Plays heard since the last frame: a track once for each play, at most 50 in all. */
export const musicPlayedFrameSchema = z.strictObject({ type: z.literal("music_played"), tracks: z.array(fileId).min(1).max(MAX_PLAYED_IDS) });

// --- server to client ---

export const musicPageFrameSchema = z.strictObject({
  type: z.literal("music_page"),
  requestId,
  tracks: z.array(musicTrackSchema).max(MUSIC_PAGE_TRACKS),
  /** The playlists, in the first page of an unfiltered list only. */
  playlists: z.array(playlistSchema).max(MAX_PLAYLISTS).exactOptional(),
  cursor: z.string().regex(CURSOR).exactOptional(),
  /** Counts up with every change to the library, so a device that holds an older page knows it is stale. */
  version: z.int().min(0),
});
export const musicTrackFrameSchema = z.strictObject({ type: z.literal("music_track"), track: musicTrackSchema });
export const musicGoneFrameSchema = z.strictObject({ type: z.literal("music_gone"), tracks: z.array(fileId).min(1).max(MAX_ADD_TRACKS) });
export const playlistFrameSchema = z.strictObject({ type: z.literal("playlist"), playlist: playlistSchema });
export const playlistGoneFrameSchema = z.strictObject({ type: z.literal("playlist_gone"), id: playlistId });

export const musicJobStates = ["making", "ready", "failed"] as const;
/** Which cap or limit refused a music frame whose code is `limit_reached` (capability `music_limit`): content-free names, one per cause. */
export const musicLimits = [
  "takes_day",
  "sparks_week",
  "account_day",
  "library_full",
  "storage_full",
  "in_flight",
  "playlists_full",
  "playlist_songs",
] as const;
export type MusicLimit = (typeof musicLimits)[number];
export const musicTakeSchema = z.strictObject({
  take: z.union([z.literal(1), z.literal(2)]),
  state: z.enum(musicJobStates),
  track: fileId.exactOptional(),
  code: z.string().min(1).max(32).exactOptional(),
  /** Which limit stopped a take whose `code` is `limit_reached` (capability `music_limit`). */
  limit: z.enum(musicLimits).exactOptional(),
});
export const musicJobFrameSchema = z.strictObject({
  type: z.literal("music_job"),
  id: jobId,
  ask: musicAsk.exactOptional(),
  state: z.enum(musicJobStates),
  startedAt: z.int().min(0),
  lengthMs: z.int().min(0),
  takes: z.array(musicTakeSchema).min(1).max(2),
});

/** Why a frame was refused: nothing was written. `limit_reached` past a cap or the day's takes; `not_found` for an id that is not this person's. `busy` and `changed` are reserved: no desk sends them yet, and a client treats them as a refusal. */
export const musicResultCodes = ["limit_reached", "not_found", "invalid", "busy", "no_keys", "unavailable", "changed"] as const;
export type MusicResultCode = (typeof musicResultCodes)[number];
export const musicResultFrameSchema = z.strictObject({
  type: z.literal("music_result"),
  /** The `opId`, `requestId` or `ask` of the frame this answers. */
  ref: requestId,
  outcome: z.enum(["done", "refused"]),
  code: z.enum(musicResultCodes).exactOptional(),
  /** Which limit refused it, with `code` `limit_reached` (capability `music_limit`); a server that does not say it leaves it out. */
  limit: z.enum(musicLimits).exactOptional(),
});

export type MusicListFrame = z.infer<typeof musicListFrameSchema>;
export type MusicAddFrame = z.infer<typeof musicAddFrameSchema>;
export type MusicEditFrame = z.infer<typeof musicEditFrameSchema>;
export type MusicRemoveFrame = z.infer<typeof musicRemoveFrameSchema>;
export type PlaylistPutFrame = z.infer<typeof playlistPutFrameSchema>;
export type PlaylistDeleteFrame = z.infer<typeof playlistDeleteFrameSchema>;
export type MusicMakeFrame = z.infer<typeof musicMakeFrameSchema>;
export type MusicMakeCancelFrame = z.infer<typeof musicMakeCancelFrameSchema>;
export type MusicKeepTakeFrame = z.infer<typeof musicKeepTakeFrameSchema>;
export type MusicPlayedFrame = z.infer<typeof musicPlayedFrameSchema>;
export type MusicPageFrame = z.infer<typeof musicPageFrameSchema>;
export type MusicJobFrame = z.infer<typeof musicJobFrameSchema>;
export type MusicResultFrame = z.infer<typeof musicResultFrameSchema>;
