// The person's music in their own Sylo (client protocol capability `music`): the library of tracks and playlists, sealed under `files`, and the songs your Sylo makes. One desk owns
// both, and two doors reach it: the app's frames, and `sylo music` in a turn or task. Nothing else reaches the maker (`model/music-make.ts`, the only code that sends a song request).
// A song's bytes are a file of the person's Drive; the desk keeps only the records beside them. A prompt, a lyric and a title are the person's content: what is logged of them is
// a count, a code, a size and the dollars, never a word.
import { CommandError } from "@sylo/cli/command";
import type { FileEntry, Files, Music, MusicEntry } from "@sylo/cli/context";
import { foldForSearch } from "@sylo/cli/note-search";
import { bytesSource, readTags } from "@sylo/domain/music/tags";
import { makeCoverImage, transformCostOf } from "@sylo/loop/attachment-image";
import { type ImageEngine, webpSize } from "@sylo/loop/feed-image-check";
import { artifactTitle } from "@sylo/protocol/client/artifacts";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { ThumbRef } from "@sylo/protocol/client/library-thumbs";
import {
  type LockedSong,
  MAX_ADD_TRACKS,
  MAX_PLAYLIST_TRACKS,
  MAX_PLAYLISTS,
  MAX_TRACKS,
  MUSIC_SCREEN_REQUESTS,
  MUSIC_TAKES_PER_DAY,
  type MusicAddFrame,
  type MusicEditFrame,
  type MusicKeepTakeFrame,
  type MusicLimit,
  type MusicListFrame,
  type MusicMakeCancelFrame,
  type MusicMakeFrame,
  type MusicPlayedFrame,
  type MusicRemoveFrame,
  type MusicResultCode,
  type PlaylistDeleteFrame,
  type PlaylistPutFrame,
  playlistNameOk,
  type TrackRecord,
  trackRecordSchema,
} from "@sylo/protocol/client/music";
import type { Booker, PersonBooker, SpendLimit } from "../account-spend.ts";
import type { ArtifactWork } from "../artifacts.ts";
import type { FileGone, FilesDesk, FilesWork } from "../files/files-desk.ts";
import { type Log, logEvent } from "../log.ts";
import { DayCap, type DayCapStore } from "../model/day-cap.ts";
import {
  MAX_MUSIC_BYTES,
  MUSIC_RETENTION,
  type MusicCode,
  MusicError,
  type MusicMaker,
  type MusicRequest,
  type MusicSpend,
  musicBody,
  musicCost,
} from "../model/music-make.ts";
import type { SpendGuard } from "../model/spend.ts";
import type { RecordContext } from "../sealed-store.ts";
import { sparksOf } from "../sparks.ts";
import { filtered, inOrder, isNarrow, pageOf } from "./library.ts";
import { decodeLockedSong, encodeLockedSong, placesIn, putBack } from "./locked-song.ts";
import { newPlaylistId } from "./playlist-record.ts";
import { MusicStore, type MusicStoreHost, type TrackEntry, wirePlaylist, wireTrack } from "./store.ts";

/** The work a song is made in: the books it is booked under, the Files work it is kept in. */
export type MusicWork = Omit<ArtifactWork, "app"> & FilesWork & { readonly books: Booker | PersonBooker };

/** The part of the person's Files the desk reaches: a work's own place in them, a song's cover beside its file, Trash, and ending a work's account of files kept. */
export interface MusicFiles extends Pick<FilesDesk, "coverRoom" | "holdsNow" | "isLocked" | "keepCover"> {
  filesFor(work: FilesWork): Files;
  trashFiles(ids: readonly string[]): Promise<boolean>;
  workEnded(key: string): void;
}

export interface MusicLedger {
  /** What stops another song, counting `held`: the dollars and calls of takes already on their way, which are not booked until they finish. */
  limit(held?: { readonly usd: number; readonly calls: number }): SpendLimit | undefined;
}

export interface MusicDeskHost extends MusicStoreHost {
  /** The person's Files, read when needed: the desk is built before they are. */
  readonly files: () => MusicFiles | undefined;
  /** The maker, with the run's meter and the work's guard (the work's own `books("music")`) behind it; undefined where music is not offered. */
  readonly musicMaker: (meter: MusicSpend | undefined, guard: SpendGuard) => MusicMaker | undefined;
  readonly ledger: MusicLedger;
  /** The person's own work's guards, for the app's frames, which have no turn. */
  readonly own: () => PersonBooker;
  /** The engine a song's embedded cover is made small with; undefined where the place has none, and then no cover is looked for. */
  readonly images: () => ImageEngine | undefined;
  /** Keeps the object awake for work nobody waits on. */
  readonly later: (work: Promise<void>) => void;
  /** Reports a failure nobody waits on. */
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
  now(): number;
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** The devices are asked for a session: a frame came while no keys were held. */
  rekey(): void;
}

/** What a song is asked for, either door: `musicBody` decides whether it is a request the provider takes. */
export interface MusicMakeInput {
  readonly prompt?: string | undefined;
  readonly lyrics?: string | undefined;
  readonly style?: string | undefined;
  readonly instrumental?: boolean | undefined;
  readonly seconds: number;
  readonly takes: 1 | 2;
  readonly title?: string | undefined;
}

export interface MadeTake {
  readonly take: 1 | 2;
  readonly state: "making" | "ready" | "failed";
  readonly track?: string;
  readonly code?: string;
  /** Which limit stopped the take, when `code` is `limit_reached`. */
  readonly limit?: MusicLimit;
}

export interface MadeJob {
  readonly job: string;
  readonly takes: readonly MadeTake[];
}

/** The work key the app's own frames make in: one for the account. */
export const SCREEN_WORK = "screen:music";
/** The folders songs are kept in. */
export const MUSIC_FOLDER = "Music";
export const MADE_FOLDER = "Music/Made by your Sylo";
/** The most provider ids asked to forget in one wake, so a backlog cannot hold a wake up. */
export const FORGETS_PER_WAKE = 10;
const MAX_ASKS = 256;
const JOB_PREFIX = "music-job:";
const DAY_KEY = "music-day";
const COVERS_KEY = "music-covers";
const COVER_PREFIX = "music-cover:";
const coverKey = (id: string): string => `${COVER_PREFIX}${id}`;
const coverContext = (id: string): RecordContext => ({ use: "record", scope: "files", kind: "track-cover", id, version: 1 });
const DIGEST_BYTES = 32;

/** A song's cover as the engine made it, and the digest of the file it was made of. */
interface MadeCover {
  readonly digest: Uint8Array;
  readonly bytes: Uint8Array;
}

/** A job row: numbers, states and opaque provider ids only, so a restart finds a request and a wake finds the copies still to ask the service to delete. */
interface JobRow {
  state: "making" | "ready" | "failed";
  readonly startedAt: number;
  readonly usd: number;
  readonly length: number;
  readonly takes: number;
  readonly ask?: string;
  pending: string[];
  /** Failed asks to delete a pending id, by id. */
  tries: Record<string, number>;
}

const NO_FILES = Object.freeze({
  code: "unavailable",
  message: "Music can't be made right now.",
  hint: "Tell the person it wasn't made, and try again if they ask.",
});
/** A refusal at a limit, which says which: the frames' `limit` and the app's words come from it, so no `limit_reached` leaves the desk without one. */
class MusicLimited extends CommandError {
  readonly limit: MusicLimit;
  constructor(limit: MusicLimit, error: { readonly message: string; readonly hint?: string }) {
    super({ code: "limit_reached", ...error });
    this.limit = limit;
  }
}

const noRoom = (): MusicLimited =>
  new MusicLimited("storage_full", {
    message: "The person's Files has no room for a song, so none was made and nothing was spent.",
    hint: "Tell the person to free up space; do not try again until they have.",
  });
const NO_FILES_YET = Object.freeze({
  code: "unavailable",
  message: "The person's Files isn't open yet, so no song was made and nothing was spent.",
  hint: "Tell the person to open Sylo on a device where Files is set up; do not try again until then.",
});
const workFull = (): MusicLimited =>
  new MusicLimited("in_flight", {
    message: `At most ${MUSIC_SCREEN_REQUESTS} song requests at once.`,
    hint: "Tell the person, and make more when they ask again.",
  });
const dayFull = (): MusicLimited =>
  new MusicLimited("takes_day", { message: `At most ${MUSIC_TAKES_PER_DAY} songs a day.`, hint: "Tell the person it works again tomorrow." });
const sparksOut = (): MusicLimited =>
  new MusicLimited("sparks_week", {
    message: "The person's Sparks for this week are used up, so no song now.",
    hint: "Tell them it works again when their Sparks renew.",
  });
const dayOut = (): MusicLimited => new MusicLimited("account_day", { message: "I've reached my limit for today, so no more songs until tomorrow." });
const libraryFull = (): MusicLimited =>
  new MusicLimited("library_full", { message: `Music holds ${MAX_TRACKS} songs for now.`, hint: "Tell the person to remove some songs first." });

/** What a refusal tells a frame: a limit says which, any other refusal its code. */
export type MusicRefusal = { readonly code: Exclude<MusicResultCode, "limit_reached"> } | { readonly code: "limit_reached"; readonly limit: MusicLimit };

function refusalOf(error: unknown): MusicRefusal {
  if (error instanceof MusicLimited) {
    return { code: "limit_reached", limit: error.limit };
  }
  return { code: error instanceof CommandError ? (RESULT_CODES[error.error.code] ?? "unavailable") : "unavailable" };
}

// The other codes a command's refusal is told as in a frame; `limit_reached` is not here: only a `MusicLimited` is one, and it says which.
const RESULT_CODES: Readonly<Record<string, Exclude<MusicResultCode, "limit_reached">>> = Object.freeze({
  invalid_flag_value: "invalid",
  not_found: "not_found",
  unavailable: "unavailable",
});

const jobKey = (id: string): string => `${JOB_PREFIX}${id}`;

function newId(bytes: number): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

/** The work a library read or an add is made in: the person's own, which reads the files it did not make. */
/** More files than the Drive keeps in one account, so one list read reaches every song's file. */
const FILES_READ = 100_000;
const digestText = (digest: Uint8Array): string => Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
/** The song a file's bytes are already, when there is one; else the file becomes the song of those bytes. */
function claim(held: Map<string, string>, sha256: Uint8Array, id: string): string | undefined {
  const digest = digestText(sha256);
  const twin = held.get(digest);
  if (twin === undefined) {
    held.set(digest, id);
  }
  return twin;
}

const factsOf = ({ size, media, sha256 }: FileEntry) => ({ size, media, sha256 });

const notInFiles = (): CommandError =>
  new CommandError({ code: "not_found", message: "One of those files isn't in their Files.", hint: "Use ids from sylo files list; nothing was added." });

const LIBRARY_WORK: FilesWork = Object.freeze({ key: "music:library", owners: () => true });

export class MusicDesk {
  readonly #host: MusicDeskHost;
  readonly #log: Log;
  readonly #store: MusicStore;
  readonly #day: DayCap;
  readonly #kv: DurableObjectStorage["kv"];
  /** The takes on their way, in all, and the requests on their way for each work. */
  #flyingTakes = 0;
  readonly #flyingBy = new Map<string, number>();
  readonly #running = new Set<string>();
  /** The screen's `ask` for each request (its job once admitted), so a repeated ask makes nothing; the oldest is forgotten past the cap. */
  readonly #asks = new Map<string, { job: string | undefined; readonly controller: AbortController }>();
  #covering = false as boolean;
  /** The songs were looked at once, since this object woke, for files that are in Locked. */
  #lookedForLocked = false as boolean;

  constructor(host: MusicDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#store = new MusicStore(host);
    this.#kv = host.storage.kv;
    const kept: DayCapStore = { get: (key) => this.#kv.get(key), put: (key, value) => this.#kv.put(key, value) };
    this.#day = new DayCap(MUSIC_TAKES_PER_DAY, () => host.now(), { store: kept, key: DAY_KEY });
  }

  // --- The wake: what a restart left ---

  /**
   * Every wake of the object: a request a restart cut short is booked as lost, and the copies the service was asked to delete and has not yet are asked again
   * (at most `FORGETS_PER_WAKE`). Needs no key: the rows hold opaque ids and numbers.
   */
  async wake(): Promise<void> {
    const rows = this.#jobs();
    for (const [id, row] of rows) {
      if (row.state === "making" && !this.#running.has(id)) {
        this.#lost(id, row);
      }
    }
    await this.#forgetPending();
  }

  #jobs(): [string, JobRow][] {
    const rows: [string, JobRow][] = [];
    for (const [key, value] of this.#kv.list({ prefix: JOB_PREFIX })) {
      rows.push([key.slice(JOB_PREFIX.length), value as JobRow]);
    }
    return rows;
  }

  // The take left before the restart and never came back whole: it is booked at its price, and counts toward the day (it was taken then).
  #lost(id: string, row: JobRow): void {
    this.#host.own()("music").record(row.usd, row.takes);
    this.#log("music.lost", { takes: row.takes, usd: row.usd });
    row.state = "failed";
    this.#keepRow(id, row);
    this.#host.broadcast({
      type: "music_job",
      id,
      ...(row.ask === undefined ? {} : { ask: row.ask }),
      state: "failed",
      startedAt: row.startedAt,
      lengthMs: row.length * 1000,
      takes: Array.from({ length: row.takes }, (_, index) => ({ take: (index + 1) as 1 | 2, state: "failed" as const, code: "lost" })),
    });
  }

  // A row with nothing left to ask the service to delete is dropped once its request has settled.
  #keepRow(id: string, row: JobRow): void {
    if (row.state !== "making" && row.pending.length === 0) {
      this.#kv.delete(jobKey(id));
    } else {
      this.#kv.put(jobKey(id), row);
    }
  }

  async #forgetPending(): Promise<void> {
    let left = FORGETS_PER_WAKE;
    for (const [id, row] of this.#jobs()) {
      if (left <= 0 || row.pending.length === 0) {
        continue;
      }
      const maker = this.#host.musicMaker(undefined, this.#host.own()("music"));
      if (maker === undefined) {
        return;
      }
      for (const songId of [...row.pending]) {
        if (left <= 0) {
          break;
        }
        left -= 1;
        await this.#forget(maker, id, songId);
      }
    }
  }

  // Asks the service to delete its copy and keeps the id in the job row until it says it did: never dropped, retried at every wake.
  async #forget(maker: MusicMaker, id: string, songId: string): Promise<void> {
    let answer: "gone" | "again" = "again";
    try {
      answer = await maker.forget(songId);
    } catch {
      answer = "again";
    }
    const row = this.#kv.get(jobKey(id)) as JobRow | undefined;
    if (row === undefined) {
      return;
    }
    if (answer === "gone") {
      row.pending = row.pending.filter((each) => each !== songId);
      delete row.tries[songId];
    } else {
      const tries = (row.tries[songId] ?? 0) + 1;
      row.tries[songId] = tries;
      if (tries >= 3) {
        this.#log("music.unforgotten", { tries });
      }
    }
    this.#keepRow(id, row);
  }

  // --- The library, as the app's frames reach it ---

  /** A refusal at a limit names which; any other refusal is its code. */
  #answer(socket: WebSocket, ref: string, refusal?: MusicRefusal): void {
    this.#host.sendTo(socket, {
      type: "music_result",
      ref,
      outcome: refusal === undefined ? "done" : "refused",
      ...(refusal === undefined ? {} : refusal),
    });
  }

  /** The keys the records open under: refused with `no_keys` and the devices asked for a session when none are held. */
  #open(socket: WebSocket, ref: string): boolean {
    if (!this.#store.holds()) {
      this.#host.rekey();
      this.#answer(socket, ref, { code: "no_keys" });
      return false;
    }
    this.#load();
    return true;
  }

  // The library as it is kept. A track that stayed when its file went into Locked (one that did not open then, or before songs went in with their files) is taken out of
  // what is shown, as Trash's are, until the file comes out: it can't be sealed later into an item only a device opens.
  #load(): void {
    this.#store.load();
    const files = this.#host.files();
    if (files === undefined || !this.#store.holds() || this.#lookedForLocked) {
      return;
    }
    for (const { id } of this.#store.tracks()) {
      if (files.isLocked(id)) {
        this.#store.setHidden(id, true);
      }
    }
    this.#lookedForLocked = true;
  }

  list(socket: WebSocket, frame: MusicListFrame): void {
    if (!this.#open(socket, frame.requestId)) {
      return;
    }
    const playlist = frame.playlist === undefined ? undefined : this.#store.playlist(frame.playlist);
    if (frame.playlist !== undefined && playlist === undefined) {
      this.#answer(socket, frame.requestId, { code: "not_found" });
      return;
    }
    const filter = {
      query: frame.query,
      artist: frame.artist,
      album: frame.album,
      favourites: frame.favourites,
      playlist: playlist?.record.tracks,
    };
    const wire = this.#store.tracks().map(wireTrack);
    const narrow = isNarrow(filter);
    const found = narrow ? filtered(wire, filter).slice(0, 200) : inOrder(wire);
    const page = narrow ? { tracks: found } : pageOf(found, frame.cursor);
    const first = frame.cursor === undefined && !narrow;
    this.#tellMaking(socket, first);
    this.#host.sendTo(socket, {
      type: "music_page",
      requestId: frame.requestId,
      tracks: page.tracks,
      ...(first ? { playlists: this.#store.playlists().map(wirePlaylist) } : {}),
      ...("cursor" in page && page.cursor !== undefined ? { cursor: page.cursor } : {}),
      version: this.#store.version(),
    });
    if (first) {
      this.#findCovers();
    }
  }

  /** Adds songs from the person's Files: each id is resolved through this object's own Files, so another person's id is `not_found`, and nothing is written for any until all are. */
  async add(socket: WebSocket, frame: MusicAddFrame): Promise<void> {
    if (!this.#open(socket, frame.opId)) {
      return;
    }
    const files = this.#host.files()?.filesFor(LIBRARY_WORK);
    if (files === undefined) {
      this.#answer(socket, frame.opId, { code: "unavailable" });
      return;
    }
    const fresh = [...new Set(frame.files)].filter((id) => this.#store.track(id) === undefined);
    if (this.#store.count() + fresh.length > MAX_TRACKS) {
      this.#answer(socket, frame.opId, { code: "limit_reached", limit: "library_full" });
      return;
    }
    const built: { id: string; record: TrackRecord; size: number; media: string; sha256: Uint8Array }[] = [];
    const held = await this.#heldDigests(files, fresh.length);
    const again = new Set<string>();
    for (const id of fresh) {
      const opened = await this.#openFile(files, id);
      if (typeof opened === "string") {
        this.#answer(socket, frame.opId, { code: opened });
        return;
      }
      const twin = claim(held, opened.entry.sha256, id);
      if (twin !== undefined) {
        again.add(twin);
        continue;
      }
      const record = this.#trackOf(id, frame.source ?? "upload", opened);
      if (record === undefined) {
        this.#answer(socket, frame.opId, { code: "invalid" });
        return;
      }
      built.push({ id, record, ...factsOf(opened.entry) });
    }
    if (!this.#areAsRead(built)) {
      this.#answer(socket, frame.opId, { code: "not_found" });
      return;
    }
    const entries = built.map((each) => this.#store.putTrack(each.id, each.record, each));
    this.#log("music.library", { op: "add", count: entries.length });
    this.#tell(entries, again);
    this.#answer(socket, frame.opId);
    this.#findCovers(entries.map((entry) => entry.id));
  }

  // Whether each file is still what was read of it: one that went into Locked or was deleted while the others were read has had its word (`fileGone`), so a track of it would stay.
  #areAsRead(files: readonly { readonly id: string; readonly sha256: Uint8Array }[]): boolean {
    const desk = this.#host.files();
    return desk !== undefined && files.every(({ id, sha256 }) => desk.holdsNow(id, sha256));
  }

  // The file digests of the songs already kept, by one read of the person's Files: a fresh file with one of them is the same song under another file id.
  async #heldDigests(files: Files, fresh: number): Promise<Map<string, string>> {
    const held = new Map<string, string>();
    if (fresh === 0) {
      return held;
    }
    for (const file of await files.list({ limit: FILES_READ })) {
      if (this.#store.track(file.id) !== undefined) {
        held.set(digestText(file.sha256), file.id);
      }
    }
    return held;
  }

  // Tells every device the songs just kept, and again the kept songs a same-bytes file turned out to be.
  #tell(entries: readonly TrackEntry[], again: ReadonlySet<string>): void {
    for (const entry of entries) {
      this.#host.broadcast({ type: "music_track", track: wireTrack(entry) });
    }
    for (const id of again) {
      const kept = this.#store.track(id);
      if (kept !== undefined) {
        this.#host.broadcast({ type: "music_track", track: wireTrack(kept) });
      }
    }
  }

  // The record a file's tags make, or undefined when they make none the schema keeps.
  #trackOf(id: string, source: "upload" | "drive", opened: { readonly bytes: Uint8Array; readonly entry: { readonly name: string } }): TrackRecord | undefined {
    const tags = readTags(bytesSource(opened.bytes), opened.entry.name);
    const given = Object.fromEntries(
      (["artist", "album", "albumArtist", "trackNo", "discNo", "year", "genre", "durationMs"] as const).flatMap((key) =>
        tags[key] === undefined ? [] : [[key, tags[key]]],
      ),
    );
    const record = trackRecordSchema.safeParse({ v: 1, file: id, title: tags.title, ...given, source, favourite: false, addedAt: this.#host.now(), plays: 0 });
    return record.success ? record.data : undefined;
  }

  async #openFile(files: Files, id: string) {
    try {
      const opened = await files.open(id);
      if (opened === undefined) {
        return "not_found" as const;
      }
      return opened.entry.media.startsWith("audio/") ? opened : ("invalid" as const);
    } catch {
      return "not_found" as const;
    }
  }

  edit(socket: WebSocket, frame: MusicEditFrame): void {
    if (!this.#open(socket, frame.opId)) {
      return;
    }
    const entry = this.#store.track(frame.track);
    if (entry === undefined || entry.hidden) {
      this.#answer(socket, frame.opId, { code: "not_found" });
      return;
    }
    const next: Record<string, unknown> = { ...entry.record };
    for (const [key, value] of Object.entries(frame.fields)) {
      if (value === null) {
        delete next[key];
      } else if (key !== "durationMs" || entry.record.durationMs === undefined) {
        next[key] = value;
      }
    }
    const checked = trackRecordSchema.safeParse(next);
    if (!checked.success) {
      this.#answer(socket, frame.opId, { code: "invalid" });
      return;
    }
    const kept = this.#store.putTrack(entry.id, checked.data, entry);
    this.#host.broadcast({ type: "music_track", track: wireTrack(kept) });
    this.#answer(socket, frame.opId);
  }

  /** "Remove from Music" drops the records and leaves the files; "Delete" moves the files to Trash and the tracks go with them. */
  async remove(socket: WebSocket, frame: MusicRemoveFrame): Promise<void> {
    if (!this.#open(socket, frame.opId)) {
      return;
    }
    const known = frame.tracks.filter((id) => this.#store.track(id) !== undefined);
    if (known.length !== frame.tracks.length) {
      this.#answer(socket, frame.opId, { code: "not_found" });
      return;
    }
    if (frame.delete && !(await (this.#host.files()?.trashFiles(known) ?? Promise.resolve(false)))) {
      this.#answer(socket, frame.opId, { code: "unavailable" });
      return;
    }
    this.#dropTracks(known);
    this.#answer(socket, frame.opId);
  }

  // The tracks go, the playlists lose them, every device is told.
  #dropTracks(ids: readonly string[]): void {
    const gone = this.#store.removeTracks(ids);
    for (const id of gone) {
      this.#kv.delete(coverKey(id));
    }
    if (gone.length === 0) {
      return;
    }
    const set = new Set(gone);
    for (const list of this.#store.playlists()) {
      if (list.record.tracks.some((id) => set.has(id))) {
        const kept = this.#store.putPlaylist(list.id, { ...list.record, tracks: list.record.tracks.filter((id) => !set.has(id)) });
        this.#host.broadcast({ type: "playlist", playlist: wirePlaylist(kept) });
      }
    }
    this.#host.broadcast({ type: "music_gone", tracks: gone.slice(0, MAX_ADD_TRACKS) });
  }

  playlistPut(socket: WebSocket, frame: PlaylistPutFrame): void {
    if (!this.#open(socket, frame.opId)) {
      return;
    }
    const before = frame.id === undefined ? undefined : this.#store.playlist(frame.id);
    if (!playlistNameOk(frame.name) || frame.tracks.length > MAX_PLAYLIST_TRACKS) {
      this.#answer(socket, frame.opId, { code: "invalid" });
      return;
    }
    if (frame.id !== undefined && before === undefined) {
      this.#answer(socket, frame.opId, { code: "not_found" });
      return;
    }
    if (frame.tracks.some((id) => this.#store.track(id) === undefined)) {
      this.#answer(socket, frame.opId, { code: "not_found" });
      return;
    }
    if (before === undefined && this.#store.playlists().length >= MAX_PLAYLISTS) {
      this.#answer(socket, frame.opId, { code: "limit_reached", limit: "playlists_full" });
      return;
    }
    const kept = this.#store.putPlaylist(before?.id ?? newPlaylistId(), { v: 1, name: frame.name, tracks: [...frame.tracks], at: this.#host.now() });
    this.#host.broadcast({ type: "playlist", playlist: wirePlaylist(kept) });
    this.#answer(socket, frame.opId);
  }

  playlistDelete(socket: WebSocket, frame: PlaylistDeleteFrame): void {
    if (!this.#open(socket, frame.opId)) {
      return;
    }
    if (!this.#store.removePlaylist(frame.id)) {
      this.#answer(socket, frame.opId, { code: "not_found" });
      return;
    }
    this.#host.broadcast({ type: "playlist_gone", id: frame.id });
    this.#answer(socket, frame.opId);
  }

  /** The plays a device heard, one write for the frame whatever it carries (a device sends one about every 5 minutes, at most 50 ids). No answer: a lost batch loses only a count. */
  played(frame: MusicPlayedFrame): void {
    if (!this.#store.holds()) {
      return;
    }
    this.#load();
    const now = this.#host.now();
    const counts = new Map<string, number>();
    for (const id of frame.tracks) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const changes = [...counts].flatMap(([id, heard]) => {
      const entry = this.#store.track(id);
      return entry === undefined ? [] : [{ id, record: { ...entry.record, plays: entry.record.plays + heard, lastPlayedAt: now } }];
    });
    if (changes.length === 0) {
      return;
    }
    for (const entry of this.#store.putTracks(changes)) {
      if (!entry.hidden) {
        this.#host.broadcast({ type: "music_track", track: wireTrack(entry) });
      }
    }
  }

  /** What is kept of the song `id`, to go into Locked with its file: its track and its places in the playlists. Undefined for a file that is no song. */
  songOf(id: string): Uint8Array | undefined {
    this.#load();
    const entry = this.#store.track(id);
    if (entry === undefined) {
      return undefined;
    }
    const { record, version, size, media } = entry;
    const places = this.#store.playlists().flatMap((list) => placesIn(list.id, list.record.tracks, id));
    return encodeLockedSong({ v: 1, track: record, version, size, media, places });
  }

  // A song whose file came out of Locked: its track and its places in the playlists that are still there.
  #songBack(id: string, song: LockedSong): void {
    // The delete of the record was a version of it at the backend, so this one follows that.
    const kept = this.#store.putTrack(id, song.track, song, song.version + 1);
    this.#host.broadcast({ type: "music_track", track: wireTrack(kept) });
    const lists = new Map<string, string[]>();
    for (const place of song.places) {
      const tracks = lists.get(place.list) ?? this.#store.playlist(place.list)?.record.tracks;
      if (tracks !== undefined && tracks.length < MAX_PLAYLIST_TRACKS) {
        lists.set(place.list, putBack(tracks, id, place));
      }
    }
    for (const [listId, tracks] of lists) {
      const list = this.#store.playlist(listId);
      if (list !== undefined) {
        this.#host.broadcast({ type: "playlist", playlist: wirePlaylist(this.#store.putPlaylist(listId, { ...list.record, tracks })) });
      }
    }
  }

  /**
   * The Files desk's word that a file went to Trash, came back or was deleted: a track with no file is never listed, and a restore brings it back from the kept record. And that it
   * moved into Locked or out. Into: the song leaves the library, its playlists and the backend, and a cover still waiting for it goes, all in the step that swaps the file's record,
   * so nothing of a locked song is left under a key your Sylo holds; what was kept of it went in with the file (`songOf`). Out: that is `beside`, and the song is back.
   */
  fileGone(id: string, why: FileGone, beside?: Uint8Array): void {
    this.#kv.delete(coverKey(id));
    this.#load();
    const song = beside === undefined ? undefined : decodeLockedSong(beside);
    if (why === "unlocked" && song !== undefined) {
      this.#songBack(id, song);
      this.#findCovers([id]);
      return;
    }
    if (!this.#store.has(id)) {
      return;
    }
    // A track that did not open went nowhere with its file: its row is kept, unseen, for a wake that opens it.
    if (why === "deleted" || (why === "locked" && this.#store.track(id) !== undefined)) {
      this.#dropTracks([id]);
      return;
    }
    const isHidden = why === "trashed" || why === "locked";
    const entry = this.#store.setHidden(id, isHidden);
    if (entry === undefined) {
      return;
    }
    this.#host.broadcast(isHidden ? { type: "music_gone", tracks: [id] } : { type: "music_track", track: wireTrack(entry) });
    if (!isHidden) {
      this.#findCovers([id]);
    }
  }

  // --- Covers: the picture a song's file holds, kept as that file's thumbnail and named by the track ---

  // The ids of the songs still to be looked in, kept so a restart goes on. A library that never had the row starts with every song that shows no cover.
  #coversDue(): readonly string[] | undefined {
    const kept: unknown = this.#kv.get(COVERS_KEY);
    return Array.isArray(kept) ? (kept as string[]) : undefined;
  }

  /** Looks for the covers still due, and those of `added`, one song at a time after whatever asked has been answered. */
  #findCovers(added: readonly string[] = []): void {
    if (this.#host.images() === undefined) {
      return;
    }
    const before = this.#coversDue();
    if (before === undefined || added.length > 0) {
      const due = before ?? this.#store.tracks().map((entry) => entry.id);
      this.#kv.put(COVERS_KEY, [...new Set([...due, ...added])]);
    }
    if (!this.#covering) {
      this.#covering = true;
      this.#host.later(this.#coverAll());
    }
  }

  async #coverAll(): Promise<void> {
    const looked = new Set<string>();
    try {
      for (;;) {
        const id = this.#coversDue()?.find((each) => !looked.has(each));
        const engine = this.#host.images();
        const files = this.#host.files();
        if (id === undefined || engine === undefined || files === undefined || !this.#store.holds()) {
          return;
        }
        looked.add(id);
        const outcome = await this.#cover(id, engine, files).catch((error: unknown) => {
          this.#host.failed(error);
          return "again" as const;
        });
        const rest = (this.#coversDue() ?? []).filter((each) => each !== id);
        if (outcome === "done") {
          this.#kv.delete(coverKey(id));
        }
        // What is not done goes behind the others, so no one song holds them up.
        this.#kv.put(COVERS_KEY, outcome === "done" ? rest : [...rest, id]);
        if (outcome === "stop") {
          return;
        }
      }
    } finally {
      this.#covering = false;
    }
  }

  // One song: `done` when there is nothing more to look for in it, `again` when only it has to wait, `stop` when what is missing (room, a key, the day) is missing for every song.
  async #cover(id: string, engine: ImageEngine, files: MusicFiles): Promise<"done" | "again" | "stop"> {
    const entry = this.#store.track(id);
    if (entry === undefined || entry.hidden || entry.record.art !== undefined || entry.record.source === "made") {
      return "done";
    }
    const room = await files.coverRoom(id);
    if (room === "later") {
      return "stop";
    }
    if (room === "waiting") {
      return "again";
    }
    if (room !== "ok") {
      return this.#named(id, room);
    }
    const made = this.#madeCover(id, files) ?? (await this.#makeCover(id, engine, files));
    if (typeof made === "string") {
      return made;
    }
    const size = webpSize(made.bytes);
    if (size === undefined) {
      return "done";
    }
    const kept = await files.keepCover(id, made.digest, { bytes: made.bytes, w: size.width, h: size.height });
    if (kept === "changed") {
      this.#kv.delete(coverKey(id));
      return "again";
    }
    return kept === "later" ? "stop" : this.#named(id, kept);
  }

  #named(id: string, art: ThumbRef | "gone"): "done" | "stop" {
    if (!this.#store.holds()) {
      return "stop";
    }
    const now = this.#store.track(id);
    if (art !== "gone" && now !== undefined) {
      const told = this.#store.putTrack(id, { ...now.record, art }, now);
      if (!told.hidden) {
        this.#host.broadcast({ type: "music_track", track: wireTrack(told) });
      }
    }
    return "done";
  }

  // A cover made before and not kept yet: sealed in this object, the digest of the file it was made of ahead of the picture, so a song is paid for once. One made
  // of contents the file no longer holds goes, and the song is looked in again.
  #madeCover(id: string, files: MusicFiles): MadeCover | undefined {
    const sealed: unknown = this.#kv.get(coverKey(id));
    if (!(sealed instanceof Uint8Array)) {
      return undefined;
    }
    try {
      const opened = this.#host.keys.open(coverContext(id), sealed);
      const made = { digest: opened.slice(0, DIGEST_BYTES), bytes: opened.slice(DIGEST_BYTES) };
      if (files.holdsNow(id, made.digest)) {
        return made;
      }
    } catch {
      // sealed under a key no longer held: the song is looked in again
    }
    this.#kv.delete(coverKey(id));
    return undefined;
  }

  async #makeCover(id: string, engine: ImageEngine, files: MusicFiles): Promise<MadeCover | "done" | "again" | "stop"> {
    let opened: Awaited<ReturnType<Files["open"]>>;
    try {
      opened = await files.filesFor(LIBRARY_WORK).open(id);
    } catch {
      return "again";
    }
    const art = opened === undefined ? undefined : readTags(bytesSource(opened.bytes), opened.entry.name).art;
    if (opened === undefined || art === undefined) {
      return "done";
    }
    const spend = this.#host.own()("music");
    const made = await makeCoverImage(art.bytes, engine, {
      charge: () => {
        if (!spend.allows()) {
          return false;
        }
        spend.record(transformCostOf(engine), 1);
        return true;
      },
    });
    if (!made.ok) {
      return made.code === "budget" ? "stop" : "done";
    }
    const digest = opened.entry.sha256;
    const plain = new Uint8Array(DIGEST_BYTES + made.data.length);
    plain.set(digest);
    plain.set(made.data, DIGEST_BYTES);
    // Asked with no await before the write: a song trashed, removed or moved into Locked while the engine worked leaves nothing behind.
    const entry = this.#store.track(id);
    if (entry === undefined || entry.hidden || !files.holdsNow(id, digest)) {
      return entry === undefined || entry.hidden ? "done" : "again";
    }
    this.#kv.put(coverKey(id), this.#host.keys.seal(coverContext(id), plain));
    return { digest, bytes: made.data };
  }

  // --- Making ---

  /** Both doors: a turn's or task's work through its commands, and the app's frames through `SCREEN_WORK`. */
  musicFor(work: MusicWork, meter?: MusicSpend): { make(input: MusicMakeInput, signal: AbortSignal): Promise<MadeJob> } {
    return { make: (input, signal) => this.make(work, input, signal, meter) };
  }

  // --- `sylo music`: the same library and desk, with no socket to answer ---

  /** The commands' door: `sylo music` in a turn or a task, in `work`'s name and on its meter. Each answer is a `CommandError` where a frame's would be a refusal code. */
  commandsFor(work: MusicWork, meter?: MusicSpend): Music {
    return {
      make: async (input, signal) => {
        const made = await this.make(work, input, signal, meter);
        const ready = made.takes.flatMap((each) => (each.state === "ready" && each.track !== undefined ? [each.track] : []));
        if (ready.length === 0) {
          throw this.#failed(made.takes[0]?.code);
        }
        return { tracks: ready, seconds: input.seconds };
      },
      add: (files) => this.#commandAdd(files),
      list: async (query) => this.#commandList(query),
      playlist: async (input) => this.#commandPlaylist(input),
    };
  }

  // The refusal a take that came to nothing is told as: the codes the service's answers carry, in the commands' words.
  #failed(code: string | undefined): CommandError {
    if (code === "refused") {
      return new CommandError({ code: "refused", message: "The music service would not make that.", hint: "Change the words; never name an artist to copy." });
    }
    if (code === "limit_reached") {
      return dayOut();
    }
    if (code === "unkept") {
      return noRoom();
    }
    return new CommandError(NO_FILES);
  }

  #commandOpen(): void {
    if (!this.#store.holds()) {
      this.#host.rekey();
      throw new CommandError({
        code: "unavailable",
        message: "Music is locked right now.",
        hint: "Tell the person to open Sylo on a device, and try again then.",
      });
    }
    this.#load();
  }

  async #commandAdd(ids: readonly string[]): Promise<{ readonly added: number; readonly notAudio: number }> {
    this.#commandOpen();
    const files = this.#host.files()?.filesFor(LIBRARY_WORK);
    if (files === undefined) {
      throw new CommandError(NO_FILES_YET);
    }
    const fresh = [...new Set(ids)].filter((id) => this.#store.track(id) === undefined);
    if (this.#store.count() + fresh.length > MAX_TRACKS) {
      throw libraryFull();
    }
    const built: { id: string; record: TrackRecord; size: number; media: string; sha256: Uint8Array }[] = [];
    let notAudio = 0;
    const held = await this.#heldDigests(files, fresh.length);
    const again = new Set<string>();
    for (const id of fresh) {
      const opened = await this.#openFile(files, id);
      if (opened === "not_found") {
        throw notInFiles();
      }
      const record = opened === "invalid" ? undefined : this.#trackOf(id, "upload", opened);
      if (record === undefined || opened === "invalid") {
        notAudio += 1;
        continue;
      }
      const twin = claim(held, opened.entry.sha256, id);
      if (twin !== undefined) {
        again.add(twin);
        continue;
      }
      built.push({ id, record, ...factsOf(opened.entry) });
    }
    if (!this.#areAsRead(built)) {
      throw notInFiles();
    }
    const entries = built.map((each) => this.#store.putTrack(each.id, each.record, each));
    this.#log("music.library", { op: "add", count: entries.length });
    this.#tell(entries, again);
    this.#findCovers(entries.map((entry) => entry.id));
    return { added: entries.length, notAudio };
  }

  #commandList(query: Parameters<Music["list"]>[0]): MusicEntry[] {
    this.#commandOpen();
    const playlist = query.playlist === undefined ? undefined : this.#playlistNamed(query.playlist);
    if (query.playlist !== undefined && playlist === undefined) {
      throw new CommandError({ code: "not_found", message: "They have no playlist of that name.", hint: "Make one with sylo music playlist." });
    }
    const wire = this.#store.tracks().map(wireTrack);
    const filter = { query: query.query, artist: query.artist, album: query.album, favourites: query.favourites, playlist: playlist?.record.tracks };
    const found = isNarrow(filter) ? filtered(wire, filter) : inOrder(wire).reverse();
    return found.slice(0, query.limit).map((track) => ({
      id: track.id,
      title: track.title,
      ...(track.artist === undefined ? {} : { artist: track.artist }),
      ...(track.album === undefined ? {} : { album: track.album }),
      ...(track.durationMs === undefined ? {} : { seconds: Math.round(track.durationMs / 1000) }),
      favourite: track.favourite,
    }));
  }

  #playlistNamed(name: string) {
    const wanted = foldForSearch(name);
    return this.#store.playlists().find((each) => foldForSearch(each.record.name) === wanted);
  }

  #commandPlaylist(input: Parameters<Music["playlist"]>[0]): { readonly name: string; readonly count: number } {
    this.#commandOpen();
    const before = this.#playlistNamed(input.name);
    if (!playlistNameOk(input.name)) {
      throw new CommandError({ code: "invalid_flag_value", message: "That isn't a playlist name.", hint: "Use a short name." });
    }
    if ([...input.add, ...input.remove].some((id) => this.#store.track(id) === undefined)) {
      throw new CommandError({
        code: "not_found",
        message: "One of those songs isn't in their Music.",
        hint: "Use ids from sylo music list; nothing was changed.",
      });
    }
    if (before === undefined && this.#store.playlists().length >= MAX_PLAYLISTS) {
      throw new MusicLimited("playlists_full", { message: `Music holds ${MAX_PLAYLISTS} playlists for now.`, hint: "Tell the person to remove some first." });
    }
    const gone = new Set(input.remove);
    const tracks = [...new Set([...(before?.record.tracks ?? []).filter((id) => !gone.has(id)), ...input.add])];
    if (tracks.length > MAX_PLAYLIST_TRACKS) {
      throw new MusicLimited("playlist_songs", { message: `A playlist holds ${MAX_PLAYLIST_TRACKS} songs.`, hint: "Tell the person; nothing was changed." });
    }
    const kept = this.#store.putPlaylist(before?.id ?? newPlaylistId(), { v: 1, name: before?.record.name ?? input.name, tracks, at: this.#host.now() });
    this.#host.broadcast({ type: "playlist", playlist: wirePlaylist(kept) });
    return { name: kept.record.name, count: kept.record.tracks.length };
  }

  /** The app's `music_make`: answered at once (done once the request is admitted, refused for the cap or a plan the provider would refuse), then told as `music_job`. */
  async makeFrame(socket: WebSocket, frame: MusicMakeFrame): Promise<void> {
    const known = this.#asks.get(frame.ask);
    if (known !== undefined) {
      this.#answer(socket, frame.ask);
      if (known.job !== undefined) {
        this.#tellJob(socket, known.job);
      }
      return;
    }
    const kept = { job: undefined as string | undefined, controller: new AbortController() };
    this.#asks.set(frame.ask, kept);
    while (this.#asks.size > MAX_ASKS) {
      const oldest = this.#asks.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#asks.delete(oldest);
    }
    const input = screenInput(frame);
    try {
      await this.make(this.#screenWork(), input, kept.controller.signal, undefined, {
        ask: frame.ask,
        admitted: (job) => {
          kept.job = job;
          this.#answer(socket, frame.ask);
        },
      });
    } catch (error) {
      if (kept.job === undefined) {
        this.#asks.delete(frame.ask);
        this.#answer(socket, frame.ask, refusalOf(error));
      }
    }
  }

  #screenWork(): MusicWork {
    return {
      key: SCREEN_WORK,
      thread: () => undefined,
      owners: () => true,
      outside: () => false,
      books: this.#host.own(),
    };
  }

  cancel(frame: MusicMakeCancelFrame): void {
    this.#asks.get(frame.ask)?.controller.abort();
  }

  // every song still being made is told ahead of a read's first page, so a device that was away (and missed the take that landed) learns which jobs have ended
  #tellMaking(socket: WebSocket, first: boolean): void {
    if (!first) {
      return;
    }
    for (const [id, row] of this.#jobs()) {
      if (row.state === "making") {
        this.#tellJob(socket, id);
      }
    }
  }

  #tellJob(socket: WebSocket, id: string): void {
    const row = this.#kv.get(jobKey(id)) as JobRow | undefined;
    if (row === undefined) {
      return;
    }
    this.#host.sendTo(socket, this.#jobFrame(id, row, []));
  }

  #jobFrame(id: string, row: JobRow, takes: readonly MadeTake[]): Extract<ServerFrame, { type: "music_job" }> {
    const shown =
      takes.length > 0
        ? takes.map((each) => ({
            take: each.take,
            state: each.state,
            ...(each.track === undefined ? {} : { track: each.track }),
            ...(each.code === undefined ? {} : { code: each.code }),
            ...(each.limit === undefined ? {} : { limit: each.limit }),
          }))
        : Array.from({ length: row.takes }, (_, index) => ({ take: (index + 1) as 1 | 2, state: row.state }));
    return {
      type: "music_job",
      id,
      ...(row.ask === undefined ? {} : { ask: row.ask }),
      state: row.state,
      startedAt: row.startedAt,
      lengthMs: row.length * 1000,
      takes: shown,
    };
  }

  /**
   * The one place a song is asked for. Each step is taken in order and a refusal at one gives back what the ones before it took: the request's flags and plan
   * (nothing taken), the maker (built per request with the work's own guard), the work's place and the in-flight hold (before any await), the day's takes, the account's
   * Sparks and day, Files' room for every take, and last the requests, which count toward the day whatever comes back.
   */
  async make(
    work: MusicWork,
    input: MusicMakeInput,
    signal: AbortSignal,
    meter?: MusicSpend,
    door?: { readonly ask?: string; readonly admitted?: (job: string) => void },
  ): Promise<MadeJob> {
    const request = this.#checked(input);
    const maker = this.#host.musicMaker(meter, work.books("music"));
    const files = this.#host.files();
    if (maker === undefined || files === undefined) {
      throw new CommandError(NO_FILES);
    }
    if (this.#store.holds()) {
      this.#load();
    }
    if (this.#store.count() + input.takes > MAX_TRACKS) {
      throw libraryFull();
    }
    this.#placed(work);
    const price = musicCost(input.seconds);
    const held = { usd: (this.#flyingTakes + input.takes) * price, calls: this.#flyingTakes + input.takes };
    this.#flyingBy.set(work.key, (this.#flyingBy.get(work.key) ?? 0) + 1);
    this.#flyingTakes += input.takes;
    let dayTaken = false;
    const undo = (): void => {
      this.#flyingTakes -= input.takes;
      this.#settled(work);
      if (dayTaken) {
        this.#day.giveBack(input.takes);
      }
    };
    const job = newId(16);
    const jobWork: FilesWork = { key: `music:${job}`, owners: () => true };
    const saved = files.filesFor(jobWork);
    try {
      if (!this.#day.take(input.takes)) {
        throw dayFull();
      }
      dayTaken = true;
      this.#sparks(held);
      for (let each = 0; each < input.takes; each++) {
        const room = await saved.room(MAX_MUSIC_BYTES, each);
        if (room !== "ok") {
          throw room === "unavailable" ? new CommandError(NO_FILES_YET) : noRoom();
        }
      }
    } catch (error) {
      undo();
      throw error;
    }
    return this.#send(work, job, jobWork, saved, maker, request, input, signal, price, door);
  }

  // The flags and the plan, before anything is taken: a request the provider would refuse is a refusal here that cost nothing.
  #checked(input: MusicMakeInput): MusicRequest {
    const request: MusicRequest = {
      prompt: input.prompt,
      lyrics: input.lyrics,
      style: input.style,
      instrumental: input.instrumental,
      seconds: input.seconds,
    };
    try {
      musicBody(request);
    } catch (error) {
      if (error instanceof MusicError) {
        throw new CommandError(
          { code: "invalid_flag_value", message: error.message, hint: "Change the request, or tell the person it can't be made." },
          { cause: error },
        );
      }
      throw error;
    }
    return request;
  }

  #placed(work: MusicWork): void {
    const screen = work.key === SCREEN_WORK;
    const flying = this.#flyingBy.get(work.key) ?? 0;
    if (screen && flying >= MUSIC_SCREEN_REQUESTS) {
      throw workFull();
    }
  }

  #sparks(held: { readonly usd: number; readonly calls: number }): void {
    const limit = this.#host.ledger.limit(held);
    if (limit === "week") {
      throw sparksOut();
    }
    if (limit === "day") {
      throw dayOut();
    }
  }

  // The request's place is given back; a screen's count of requests making goes down with it.
  #settled(work: MusicWork): void {
    const left = (this.#flyingBy.get(work.key) ?? 1) - 1;
    if (left > 0) {
      this.#flyingBy.set(work.key, left);
    } else {
      this.#flyingBy.delete(work.key);
    }
  }

  async #send(
    work: MusicWork,
    job: string,
    jobWork: FilesWork,
    files: Files,
    maker: MusicMaker,
    request: MusicRequest,
    input: MusicMakeInput,
    signal: AbortSignal,
    price: number,
    door: { readonly ask?: string; readonly admitted?: (job: string) => void } | undefined,
  ): Promise<MadeJob> {
    const row: JobRow = {
      state: "making",
      startedAt: this.#host.now(),
      usd: price * input.takes,
      length: input.seconds,
      takes: input.takes,
      ...(door?.ask === undefined ? {} : { ask: door.ask }),
      pending: [],
      tries: {},
    };
    this.#kv.put(jobKey(job), row);
    this.#running.add(job);
    door?.admitted?.(job);
    const states: MadeTake[] = Array.from({ length: input.takes }, (_, index) => ({ take: (index + 1) as 1 | 2, state: "making" as const }));
    this.#host.broadcast(this.#jobFrame(job, row, states));
    const title = input.title ?? artifactTitle(input.prompt ?? input.lyrics ?? "") ?? "Song";
    try {
      const made = await Promise.all(
        states.map(async (each) => {
          const done = await this.#take(job, files, maker, request, { title, take: each.take, takes: input.takes, input }, signal);
          states[each.take - 1] = done.take;
          if (done.songId !== undefined) {
            row.pending.push(done.songId);
          }
          this.#kv.put(jobKey(job), row);
          this.#host.broadcast(this.#jobFrame(job, row, states));
          return done;
        }),
      );
      row.state = made.some((each) => each.take.state === "ready") ? "ready" : "failed";
      this.#keepRow(job, row);
      this.#host.broadcast(this.#jobFrame(job, row, states));
      await this.#forgetAll(maker, job, [...row.pending]);
      return { job, takes: states };
    } finally {
      this.#running.delete(job);
      this.#flyingTakes -= input.takes;
      this.#settled(work);
      this.#host.files()?.workEnded(jobWork.key);
    }
  }

  async #forgetAll(maker: MusicMaker, job: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      await this.#forget(maker, job, id);
    }
  }

  // One take: its own provider request, kept as its own file and track. A take that fails leaves the other.
  async #take(
    job: string,
    files: Files,
    maker: MusicMaker,
    request: MusicRequest,
    shape: { readonly title: string; readonly take: 1 | 2; readonly takes: 1 | 2; readonly input: MusicMakeInput },
    signal: AbortSignal,
  ): Promise<{ take: MadeTake; songId?: string }> {
    const { take } = shape;
    let made: Awaited<ReturnType<MusicMaker["make"]>>;
    try {
      made = await maker.make(request, signal);
    } catch (error) {
      const code = this.#refused(error, signal);
      return { take: { take, state: "failed", code, ...(code === "limit_reached" ? { limit: "account_day" as const } : {}) } };
    }
    const name = `${fileName(shape.title)}${shape.takes === 2 ? ` (take ${take})` : ""}.mp3`;
    if (made.songId === undefined) {
      this.#log("music.unforgotten", { reason: "no_id" });
    }
    const kept = made.songId === undefined ? {} : { songId: made.songId };
    const saved = await this.#keep(files, made, name);
    if (saved === undefined || !saved.ok) {
      this.#log("music.unkept", { why: saved === undefined ? "error" : saved.why, usd: made.costUsd });
      return { take: { take, state: "failed", code: "unkept" }, ...kept };
    }
    if (this.#host.files()?.isLocked(saved.entry.id) === true) {
      this.#log("music.unkept", { why: "locked", usd: made.costUsd });
      return { take: { take, state: "failed", code: "unkept" }, ...kept };
    }
    const record = madeRecord(saved.entry.id, shape, made.seconds, this.#host.now(), job);
    const entry = this.#store.putTrack(saved.entry.id, record, { size: saved.entry.size, media: saved.entry.media });
    this.#host.broadcast({ type: "music_track", track: wireTrack(entry) });
    this.#log("music.made", {
      bytes: made.bytes.length,
      usd: made.costUsd,
      sparks: sparksOf(made.costUsd),
      seconds: made.seconds,
      lyrics: shape.input.lyrics !== undefined,
      retained: MUSIC_RETENTION === "retained",
    });
    const ready: MadeTake = { take, state: "ready", track: saved.entry.id };
    return { take: ready, ...kept };
  }

  // What a refused request tells the take, and whether its take of the day is given back.
  #refused(error: unknown, signal: AbortSignal): string {
    const code = error instanceof MusicError ? error.code : "unavailable";
    // A request the guard or the flags stopped, or a take cut off before it left (the maker then throws the signal's own reason, not a MusicError), never left:
    // its take of the day is given back. Every other failure left, and stays counted.
    const neverLeft = error instanceof MusicError ? code === "day_limit" || code === "invalid_flag_value" : signal.aborted;
    if (neverLeft) {
      this.#day.giveBack(1);
    }
    this.#log("music.refused", error instanceof MusicError && error.status !== undefined ? { code, status: error.status } : { code });
    return this.#codeOf(code);
  }

  // A save that rejects fails this take alone: the job still settles, so the take it booked is not booked again as lost at the next wake.
  #keep(files: Files, made: { readonly bytes: Uint8Array }, name: string) {
    return files.save({ bytes: made.bytes, name, media: "audio/mpeg", source: { kind: "output" }, path: MADE_FOLDER }).catch(() => undefined);
  }

  #codeOf(code: MusicCode): string {
    return code === "day_limit" ? "limit_reached" : code;
  }

  /** "Keep this one": the other take's file goes to Trash, and its track with it. */
  async keepTake(socket: WebSocket, frame: MusicKeepTakeFrame): Promise<void> {
    if (!this.#open(socket, frame.opId)) {
      return;
    }
    const mine = this.#store.tracks().filter((entry) => entry.record.made?.job === frame.job);
    const keep = mine.find((entry) => entry.record.made?.take === frame.take);
    if (keep === undefined) {
      this.#answer(socket, frame.opId, { code: "not_found" });
      return;
    }
    const others = mine.filter((entry) => entry !== keep).map((entry) => entry.id);
    if (others.length > 0 && !(await (this.#host.files()?.trashFiles(others) ?? Promise.resolve(false)))) {
      this.#answer(socket, frame.opId, { code: "unavailable" });
      return;
    }
    this.#answer(socket, frame.opId);
  }

  /** The account's purge or a wipe: the library goes. */
  forget(): void {
    this.#store.forget();
    this.#kv.delete(COVERS_KEY);
    for (const [key] of [...this.#kv.list({ prefix: COVER_PREFIX })]) {
      this.#kv.delete(key);
    }
  }
}

function screenInput(frame: MusicMakeFrame): MusicMakeInput {
  return {
    prompt: frame.prompt,
    lyrics: frame.lyrics,
    style: frame.style,
    instrumental: frame.instrumental,
    seconds: frame.length,
    takes: frame.takes,
    title: frame.title,
  };
}

function madeRecord(
  file: string,
  shape: { readonly title: string; readonly take: 1 | 2; readonly input: MusicMakeInput },
  seconds: number,
  now: number,
  job: string,
): TrackRecord {
  const { input } = shape;
  return trackRecordSchema.parse({
    v: 1,
    file,
    title: [...shape.title].slice(0, 200).join(""),
    durationMs: seconds * 1000,
    source: "made",
    favourite: false,
    made: {
      ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      ...(input.lyrics === undefined ? {} : { lyrics: input.lyrics }),
      ...(input.style === undefined ? {} : { style: input.style }),
      instrumental: input.instrumental === true,
      length: input.seconds,
      job,
      take: shape.take,
    },
    addedAt: now,
    plays: 0,
  });
}

/** A song's file name: its title cut short, with no slash or control character. */
export function fileName(title: string): string {
  const flat = title
    .replace(/[\\/\p{Cc}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return [...flat].slice(0, 60).join("").trim() || "Song";
}
