// The library's rows in the object's own SQL: each track and playlist is one sealed record (scope `files`) beside content-free columns (version, size, media type, time,
// whether the file is in Trash). What is decrypted lives in this instance's fields only, loaded once while the keys are held, and is never in module scope.
import type { MusicTrack, Playlist, PlaylistRecord, TrackRecord } from "@sylo/protocol/client/music";
import { type PutAgain, type RecordCopies, SealedStoreLocked } from "../sealed-store.ts";
import type { SyloKeys } from "../sylo-keys.ts";
import { decodePlaylist, encodePlaylist, PLAYLIST_KIND, playlistContext } from "./playlist-record.ts";
import { decodeTrack, encodeTrack, TRACK_KIND, trackContext } from "./track-record.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS music_tracks (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    size INTEGER NOT NULL,
    media TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS music_playlists (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const MUSIC_TABLES = ["music_tracks", "music_playlists"] as const;

export type MusicKeys = Pick<SyloKeys, "holds" | "seal" | "open">;

export interface MusicStoreHost {
  readonly storage: DurableObjectStorage;
  readonly keys: MusicKeys;
  readonly copies?: RecordCopies | undefined;
  /** The outbox has a copy to send. */
  sent(): void;
}

export interface TrackEntry {
  readonly id: string;
  readonly record: TrackRecord;
  readonly version: number;
  readonly size: number;
  readonly media: string;
  readonly hidden: boolean;
}

interface PlaylistEntry {
  readonly id: string;
  readonly record: PlaylistRecord;
  readonly version: number;
}

const VERSION_KEY = "music-version";

export function wireTrack(entry: TrackEntry): MusicTrack {
  // The record's own `v` is not a member the wire carries: the codec refuses a track that has it.
  const { v: _version, ...members } = entry.record;
  return { id: entry.id, ...members, size: entry.size, media: entry.media };
}

export function wirePlaylist(entry: PlaylistEntry): Playlist {
  return { id: entry.id, name: entry.record.name, tracks: entry.record.tracks, at: entry.record.at };
}

export class MusicStore {
  readonly #host: MusicStoreHost;
  readonly #sql: SqlStorage;
  readonly #tracks = new Map<string, TrackEntry>();
  readonly #lists = new Map<string, PlaylistEntry>();
  #loaded = false as boolean;

  constructor(host: MusicStoreHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
    // A record's versions at the backend can be other than the row says: one that came out of Locked, or that was removed and added again, follows a delete that may have found nothing.
    host.copies?.remakes?.("files", TRACK_KIND, (id, held) => this.#trackAgain(id, held));
    // A playlist's follows one that never went, set aside because no key held opened it.
    host.copies?.remakes?.("files", PLAYLIST_KIND, (id, held) => this.#playlistAgain(id, held));
  }

  #needLoaded(): void {
    if (!this.holds()) {
      throw new SealedStoreLocked();
    }
    this.load();
  }

  #trackAgain(id: string, held: number): ReturnType<PutAgain> {
    this.#needLoaded();
    const entry = this.#tracks.get(id);
    if (entry === undefined) {
      return undefined;
    }
    const version = held + 1;
    const ctx = trackContext(id, version);
    const envelope = this.#host.keys.seal(ctx, encodeTrack(entry.record));
    this.#sql.exec("UPDATE music_tracks SET version = ?, sealed = ? WHERE id = ?", version, envelope.slice().buffer, id);
    this.#tracks.set(id, { ...entry, version });
    return { ctx, envelope };
  }

  #playlistAgain(id: string, held: number): ReturnType<PutAgain> {
    this.#needLoaded();
    const entry = this.#lists.get(id);
    if (entry === undefined) {
      return undefined;
    }
    const version = held + 1;
    const ctx = playlistContext(id, version);
    const envelope = this.#host.keys.seal(ctx, encodePlaylist(entry.record));
    this.#sql.exec("UPDATE music_playlists SET version = ?, sealed = ? WHERE id = ?", version, envelope.slice().buffer, id);
    this.#lists.set(id, { ...entry, version });
    return { ctx, envelope };
  }

  holds(): boolean {
    return this.#host.keys.holds("files");
  }

  /** The library changes counted, so a device holding an older page knows it is stale. */
  version(): number {
    const kept: unknown = this.#host.storage.kv.get(VERSION_KEY);
    return typeof kept === "number" ? kept : 0;
  }

  #bump(): void {
    this.#host.storage.kv.put(VERSION_KEY, this.version() + 1);
  }

  /** Opens every row once. A row that does not open (an old key, a damaged record) is left out and kept, so a later wake may read it. */
  load(): void {
    if (this.#loaded || !this.holds()) {
      return;
    }
    this.#loaded = true;
    for (const row of this.#sql.exec("SELECT id, version, size, media, hidden, sealed FROM music_tracks").toArray()) {
      const id = String(row.id);
      const record = this.#open(row.sealed, () => trackContext(id, Number(row.version)), decodeTrack);
      if (record !== undefined) {
        this.#tracks.set(id, { id, record, version: Number(row.version), size: Number(row.size), media: String(row.media), hidden: Number(row.hidden) === 1 });
      }
    }
    for (const row of this.#sql.exec("SELECT id, version, sealed FROM music_playlists").toArray()) {
      const id = String(row.id);
      const record = this.#open(row.sealed, () => playlistContext(id, Number(row.version)), decodePlaylist);
      if (record !== undefined) {
        this.#lists.set(id, { id, record, version: Number(row.version) });
      }
    }
  }

  #open<T>(sealed: unknown, context: () => Parameters<MusicKeys["open"]>[0], decode: (bytes: Uint8Array) => T | undefined): T | undefined {
    if (!(sealed instanceof ArrayBuffer)) {
      return undefined;
    }
    try {
      return decode(this.#host.keys.open(context(), new Uint8Array(sealed)));
    } catch {
      return undefined;
    }
  }

  /** Every track whose file is not in Trash. */
  tracks(): TrackEntry[] {
    return [...this.#tracks.values()].filter((entry) => !entry.hidden);
  }

  /** Every track, Trash's too, which counts toward the cap. */
  count(): number {
    return this.#tracks.size;
  }

  track(id: string): TrackEntry | undefined {
    return this.#tracks.get(id);
  }

  playlists(): PlaylistEntry[] {
    return [...this.#lists.values()];
  }

  playlist(id: string): PlaylistEntry | undefined {
    return this.#lists.get(id);
  }

  /** Keeps a track at its next version (the one after `last`, for a record that was deleted): sealed, with its copy queued for the backend in the same transaction. */
  putTrack(id: string, record: TrackRecord, file: { readonly size: number; readonly media: string }, last = 0): TrackEntry {
    const before = this.#tracks.get(id);
    const version = (before?.version ?? last) + 1;
    const context = trackContext(id, version);
    const sealed = this.#host.keys.seal(context, encodeTrack(record));
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        `INSERT INTO music_tracks (id, version, size, media, hidden, added_at, sealed) VALUES (?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT (id) DO UPDATE SET version = excluded.version, size = excluded.size, media = excluded.media, sealed = excluded.sealed`,
        id,
        version,
        file.size,
        file.media,
        record.addedAt,
        sealed.slice().buffer,
      );
      this.#host.copies?.put(context, sealed);
      this.#bump();
    });
    const entry: TrackEntry = { id, record, version, size: file.size, media: file.media, hidden: before?.hidden ?? false };
    this.#tracks.set(id, entry);
    this.#host.sent();
    return entry;
  }

  /** Rewrites several tracks in one transaction: a `music_played` frame is one write. */
  putTracks(changes: readonly { readonly id: string; readonly record: TrackRecord }[]): TrackEntry[] {
    const done: TrackEntry[] = [];
    this.#host.storage.transactionSync(() => {
      for (const change of changes) {
        const before = this.#tracks.get(change.id);
        if (before === undefined) {
          continue;
        }
        const version = before.version + 1;
        const context = trackContext(change.id, version);
        const sealed = this.#host.keys.seal(context, encodeTrack(change.record));
        this.#sql.exec("UPDATE music_tracks SET version = ?, sealed = ? WHERE id = ?", version, sealed.slice().buffer, change.id);
        this.#host.copies?.put(context, sealed);
        done.push({ ...before, record: change.record, version });
      }
      this.#bump();
    });
    for (const entry of done) {
      this.#tracks.set(entry.id, entry);
    }
    this.#host.sent();
    return done;
  }

  /** Whether the file is in Trash, or in Locked with a track that could not go in with it. Needs no key: the clear column is all it writes. */
  setHidden(id: string, hidden: boolean): TrackEntry | undefined {
    const before = this.#tracks.get(id);
    this.#sql.exec("UPDATE music_tracks SET hidden = ? WHERE id = ?", hidden ? 1 : 0, id);
    if (before === undefined) {
      return undefined;
    }
    const entry = { ...before, hidden };
    this.#tracks.set(id, entry);
    this.#bump();
    return entry;
  }

  /** Whether a row is kept for the track, whether or not it was opened: the row alone knows a track whose keys were not held when it was last loaded. */
  has(id: string): boolean {
    return this.#sql.exec("SELECT 1 FROM music_tracks WHERE id = ?", id).toArray().length > 0;
  }

  removeTracks(ids: readonly string[]): string[] {
    const gone: string[] = [];
    this.#host.storage.transactionSync(() => {
      for (const id of ids) {
        const row = this.#sql.exec("SELECT version FROM music_tracks WHERE id = ?", id).toArray()[0];
        if (row === undefined) {
          continue;
        }
        this.#sql.exec("DELETE FROM music_tracks WHERE id = ?", id);
        this.#host.copies?.drop(trackContext(id, Number(row.version)));
        this.#tracks.delete(id);
        gone.push(id);
      }
      if (gone.length > 0) {
        this.#bump();
      }
    });
    if (gone.length > 0) {
      this.#host.sent();
    }
    return gone;
  }

  putPlaylist(id: string, record: PlaylistRecord): PlaylistEntry {
    const version = (this.#lists.get(id)?.version ?? 0) + 1;
    const context = playlistContext(id, version);
    const sealed = this.#host.keys.seal(context, encodePlaylist(record));
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        "INSERT INTO music_playlists (id, version, sealed) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version, sealed = excluded.sealed",
        id,
        version,
        sealed.slice().buffer,
      );
      this.#host.copies?.put(context, sealed);
      this.#bump();
    });
    const entry = { id, record, version };
    this.#lists.set(id, entry);
    this.#host.sent();
    return entry;
  }

  removePlaylist(id: string): boolean {
    const entry = this.#lists.get(id);
    if (entry === undefined) {
      return false;
    }
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM music_playlists WHERE id = ?", id);
      this.#host.copies?.drop(playlistContext(id, entry.version));
      this.#bump();
    });
    this.#lists.delete(id);
    this.#host.sent();
    return true;
  }

  /** The account's purge or a wipe: the library goes. */
  forget(): void {
    this.#sql.exec("DELETE FROM music_tracks");
    this.#sql.exec("DELETE FROM music_playlists");
    this.#tracks.clear();
    this.#lists.clear();
    this.#loaded = false;
  }
}
