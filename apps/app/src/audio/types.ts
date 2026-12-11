/** Where an item's bytes come from: a Drive file of the person's, or a chat attachment this device holds. Never an address. */
export type AudioSource = { readonly kind: "file" | "attachment"; readonly id: string };

/** Where the global player goes when tapped, and which app started the item. */
export interface AudioOrigin {
  readonly app: "music" | "chat" | "drive" | "pod";
  readonly href: string;
  readonly appId?: string;
}

/** What the player needs to know about one item (a song, a chat clip, a Drive file); the library's own record is mapped to this at the screen's edge. */
export interface MusicTrack {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly albumTitle: string | undefined;
  readonly artworkUrl: string | undefined;
  readonly durationMs: number;
  readonly sizeBytes: number;
  /** Lower-case hex SHA-256 of the file's bytes: the held copy is checked against it before it plays; empty for an attachment, which has no digest (its size is checked). */
  readonly sha256: string;
  /** Absent means a Drive file (`id`). */
  readonly source?: AudioSource;
  /** Absent means Music. */
  readonly origin?: AudioOrigin;
}

export type AudioItem = MusicTrack;

/** What may pause the session until it is released. */
export type InterruptKind = "voice-clip" | "recording" | "call" | "video";

/** Where a song's bytes come from: the Files desk's `file_get` in the app (one fetch at a time), anything in a test. */
export interface TrackSource {
  fetch(track: MusicTrack): Promise<Uint8Array>;
}

export type RepeatMode = "off" | "all" | "one";

/** One play to count: the app batches these into a `music_played` frame. */
export type PlayCount = { readonly trackId: string };

/** The state a Now Playing screen draws. */
export interface PlayerState {
  readonly current: MusicTrack | undefined;
  readonly status: "idle" | "loading" | "playing" | "paused" | "ended";
  readonly positionMs: number;
  readonly shuffle: boolean;
  readonly repeat: RepeatMode;
  /** The window ran out while the app was in the background: the notification says "Open Sylo to keep listening". */
  readonly needsApp: boolean;
}
