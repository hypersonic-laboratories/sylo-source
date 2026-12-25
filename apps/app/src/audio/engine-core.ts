import { artHue } from "./art";
import { PlayCounter, type PlaysTimers } from "./plays";
import { PlayQueue } from "./queue";
import type { InterruptKind, MusicTrack, PlayerState, RepeatMode, SongCovers } from "./types";
import { type PlayWindow, WINDOW_MAX_TRACKS } from "./window";

/** What the lock screen, the notification and a headset show for a song. */
export interface LockScreenMetadata {
  readonly title: string;
  readonly artist: string;
  readonly albumTitle: string | undefined;
  readonly artworkUrl: string | undefined;
}

export interface BackendStatus {
  readonly positionMs: number;
  readonly playing: boolean;
  /** Loading or buffering: `playing` then says nothing of what anyone asked for. */
  readonly waiting: boolean;
  readonly didJustFinish: boolean;
}

/** The one platform player under the engine: expo-audio's on a phone, its web player with the media session in a browser. Every call is synchronous. */
export interface AudioBackend {
  /** The audio session: plays when the ringer is off, in the background, taking the session from others. Called again to take the session back from a voice message. */
  applyMode(): void;
  /** Makes this player the one the lock screen and notification show, with next and previous buttons and no seek ones. Once. */
  activateLockScreen(metadata: LockScreenMetadata): void;
  replace(address: string): void;
  updateLockScreenMetadata(metadata: LockScreenMetadata): void;
  /** The address of the generated cover for a hue (art.ts), written once and reused; asked only when a song with no picture of its own starts. */
  cover(hue: number): string | undefined;
  /** The address the platform's media session reads a song's own cover (a `data:` address) at, in place of the last one's; undefined lets the last one go. */
  picture(uri: string | undefined): string | undefined;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  /** Lets go of what is loaded and takes it off the lock screen; the next `replace` and `activateLockScreen` start again. */
  unload(): void;
  onStatus(listener: (status: BackendStatus) => void): () => void;
  /** The lock screen's, the notification's or a headset's next (true) and previous (false). */
  onRemote(listener: (next: boolean) => void): () => void;
  release(): void;
}

/** The part of the app's presence the engine uses: it keeps the connection through the grace while the window fills, and flushes plays on the way out. */
export interface EnginePresence {
  keep(holding: () => boolean): () => void;
  subscribe(listener: (event: "hidden" | "away" | "back" | "front", backgroundMs: number) => void): () => void;
  isHidden(): boolean;
  isAway(): boolean;
}

export interface EngineDeps {
  readonly backend: AudioBackend;
  readonly window: PlayWindow;
  readonly presence: EnginePresence;
  /** One `music_played` frame's ids (the app's wiring over the connection). */
  readonly sendPlays: (trackIds: readonly string[]) => Promise<void>;
  readonly timers: PlaysTimers;
  /** The notification's words when the window ran out in the background. */
  readonly openToKeepListening: string;
  readonly random?: () => number;
}

/** A real cover is used as given; otherwise the hue's generated one, asked for here and never for a queue's other songs. */
const metadataOf = (track: MusicTrack, own: string | undefined, backend: AudioBackend): LockScreenMetadata => ({
  title: track.title,
  artist: track.artist,
  albumTitle: track.albumTitle,
  artworkUrl: track.artworkUrl ?? backend.picture(own) ?? backend.cover(artHue(track.title)),
});

/**
 * The player: a queue, a play-ahead window of held songs and one platform player. A song's end and a remote next both move on from the held copy with no
 * network and no await before `replace`: on iOS the app is suspended shortly after its audio stops, so the next song must be handed over first.
 */
export class MusicEngine {
  private readonly queue: PlayQueue;
  private readonly plays: PlayCounter;
  private readonly listeners = new Set<(state: PlayerState) => void>();
  private readonly stops: (() => void)[] = [];
  private status: PlayerState["status"] = "idle";
  private position = 0;
  private needsApp = false;
  private lockScreenOn = false;
  /** Bumped by every song change, so a fetch that lands for a song already skipped does nothing. */
  private generation = 0;
  private finishedGeneration = -1;
  private voices = 0;
  private resumeAfterVoice = false;
  /** The platform was heard doing what it was last told; until then a status may be one from before that. */
  private caughtUp = false;
  /** The platform stopped without being told to: the lock screen, a call, or the end of a song on a platform that says "stopped" before "finished". */
  private stoppedOutside = false;
  private covers: SongCovers | undefined;
  /** The last song's own cover, kept here so a store that lets it go takes nothing off the lock screen or Now Playing. */
  private own: { readonly id: string; readonly uri: string } | undefined;
  /** The song change the lock screen's words are of, and the cover beside them: one that arrives while another song loads waits for its turn. */
  private shown: { readonly generation: number; readonly uri: string | undefined } | undefined;

  private readonly deps: EngineDeps;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.queue = new PlayQueue(deps.random);
    this.plays = new PlayCounter(deps.sendPlays, deps.timers);
    this.stops.push(deps.backend.onStatus((status) => this.heard(status)));
    this.stops.push(deps.backend.onRemote((next) => (next ? this.next() : this.previous())));
    // a phone locked right after Play keeps its connection for the existing grace while the window fills; nothing else about presence changes
    this.stops.push(deps.presence.keep(() => deps.window.filling()));
    this.stops.push(
      deps.presence.subscribe((event) => {
        if (event === "hidden" || event === "away") {
          void this.plays.flush();
        } else if ((event === "front" || event === "back") && this.needsApp) {
          this.resumeFromNotice();
        }
      }),
    );
  }

  /** Where the songs' own covers come from; Music gives it when it loads. */
  showCovers(covers: SongCovers): void {
    this.covers = covers;
    this.stops.push(covers.subscribe(() => this.coverArrived()));
    this.wantCovers();
    this.coverArrived();
  }

  getState(): PlayerState {
    const current = this.queue.current();
    return {
      current,
      artwork: current === undefined ? undefined : this.ownCover(current),
      status: this.status,
      positionMs: this.position,
      shuffle: this.queue.shuffle,
      repeat: this.queue.repeat,
      needsApp: this.needsApp,
    };
  }

  queued(): MusicTrack[] {
    return this.queue.list();
  }

  subscribe(listener: (state: PlayerState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  playNow(tracks: readonly MusicTrack[], start = 0): void {
    this.queue.playNow(tracks, start);
    this.startCurrent();
  }

  /** A play of one item from anywhere: it replaces what plays, and the earlier queue stays behind it, reached with Next. */
  playItem(item: MusicTrack): void {
    const now = this.queue.current();
    if (!now || this.status === "idle" || this.status === "ended") {
      this.playNow([item]);
      return;
    }
    this.playNow([item, now, ...this.queue.following(this.queue.list().length)]);
  }

  playNext(tracks: readonly MusicTrack[]): void {
    this.queue.playNext(tracks);
    this.refill();
    if (this.status === "idle") {
      this.startCurrent();
    }
  }

  addToQueue(tracks: readonly MusicTrack[]): void {
    this.queue.addToQueue(tracks);
    this.refill();
    if (this.status === "idle") {
      this.startCurrent();
    }
  }

  pause(): void {
    this.tell("pause");
    if (this.status === "playing") {
      this.set({ status: "paused" });
    }
  }

  resume(): void {
    if (this.status === "ended" || this.needsApp) {
      this.resumeFromNotice();
      return;
    }
    if (this.status !== "paused") {
      return;
    }
    this.tell("play");
    this.set({ status: "playing" });
  }

  toggle(): void {
    if (this.status === "playing" || this.status === "loading") {
      this.pause();
    } else {
      this.resume();
    }
  }

  next(): void {
    const track = this.queue.advance(false);
    if (track) {
      this.startCurrent();
    } else {
      this.finishQueue();
    }
  }

  previous(): void {
    const { track, restart } = this.queue.previous(this.position);
    if (!track) {
      return;
    }
    if (restart) {
      this.seek(0);
    } else {
      this.startCurrent();
    }
  }

  seek(ms: number): void {
    this.deps.backend.seek(ms);
    this.position = ms;
    this.emit();
  }

  setShuffle(on: boolean): void {
    this.queue.setShuffle(on);
    this.refill();
    this.emit();
  }

  setRepeat(mode: RepeatMode): void {
    this.queue.setRepeat(mode);
    this.refill();
    this.emit();
  }

  /** Empties the queue: playback stops and the held copies go. */
  clear(): void {
    this.generation += 1;
    this.queue.clear();
    this.tell("pause");
    this.deps.window.drop();
    this.own = undefined;
    this.deps.backend.picture(undefined);
    this.covers?.want([]);
    this.status = "idle";
    this.position = 0;
    this.needsApp = false;
    this.emit();
  }

  /**
   * Songs that are not to be played any more (one moved into Locked, trashed, taken out of the library) leave the queue, and their held copies go. One that plays stops at once, and
   * the next in the queue follows it as after a Next; one that was paused leaves nothing loaded, and Play starts the next.
   */
  leave(isGone: (track: MusicTrack) => boolean): void {
    if (!this.queue.list().some(isGone)) {
      return;
    }
    const wasGoing = this.status === "playing" || this.status === "loading";
    const outcome = this.queue.remove(isGone);
    if (outcome === "kept") {
      this.refill();
      this.emit();
      return;
    }
    this.generation += 1;
    this.own = undefined;
    this.resumeAfterVoice = false;
    const next = this.queue.current();
    if (outcome === "next" && wasGoing && next !== undefined && this.deps.window.addressOf(next) !== undefined) {
      this.startCurrent();
      return;
    }
    this.tell("pause");
    this.deps.backend.unload();
    // The song's own cover is on this device as a file for the lock screen: it goes with the song, whatever comes next.
    this.deps.backend.picture(undefined);
    this.lockScreenOn = false;
    if (next === undefined) {
      this.clear();
      return;
    }
    if (outcome === "next" && wasGoing) {
      this.startCurrent();
      return;
    }
    this.needsApp = false;
    this.position = 0;
    this.refill();
    this.set({ status: "ended" });
  }

  /** Pauses the session until the returned release is called; the last release resumes it only if it was playing when the first began. */
  interrupt(kind: InterruptKind): () => void {
    void kind;
    this.voiceBegan();
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.voiceEnded();
    };
  }

  /** A voice message plays or records: the music pauses and, when the last one is done, takes the audio session back and carries on. */
  voiceBegan(): void {
    this.voices += 1;
    if (this.voices > 1 || this.status !== "playing") {
      return;
    }
    this.tell("pause");
    this.resumeAfterVoice = true;
    this.set({ status: "paused" });
  }

  voiceEnded(): void {
    this.voices = Math.max(0, this.voices - 1);
    if (this.voices > 0 || !this.resumeAfterVoice) {
      return;
    }
    this.resumeAfterVoice = false;
    this.deps.backend.applyMode();
    this.tell("play");
    this.set({ status: "playing" });
  }

  /** Runs `stop` when the engine is disposed: what a platform wired to it (a voice gate) lets go. */
  onDispose(stop: () => void): void {
    this.stops.push(stop);
  }

  /** Sign-out or Music removed: everything held and counted is let go. */
  dispose(): void {
    for (const stop of this.stops) {
      stop();
    }
    this.stops.length = 0;
    this.generation += 1;
    this.deps.backend.pause();
    this.deps.backend.release();
    this.deps.window.dispose();
    this.plays.dispose();
    this.listeners.clear();
  }

  private startCurrent(): void {
    const track = this.queue.current();
    if (!track) {
      this.finishQueue();
      return;
    }
    this.generation += 1;
    const generation = this.generation;
    this.needsApp = false;
    this.position = 0;
    // the held address is read before the window follows the queue, which deletes the copy of the song that just left
    const held = this.deps.window.addressOf(track);
    if (held !== undefined) {
      this.handOver(track, held);
      this.refill();
      return;
    }
    this.refill();
    if (this.inBackground()) {
      this.stopForApp(track);
      return;
    }
    this.tell("pause");
    this.set({ status: "loading" });
    this.deps.window.ready(track).then(
      (address) => {
        if (generation === this.generation) {
          this.handOver(track, address);
        }
      },
      () => {
        if (generation === this.generation) {
          this.set({ status: "paused" });
        }
      },
    );
  }

  /** `replace` and the lock-screen update follow each other with no await between them, so the notification always names the song that plays. */
  private handOver(track: MusicTrack, address: string): void {
    const { backend } = this.deps;
    backend.replace(address);
    const uri = this.ownCover(track);
    const metadata = metadataOf(track, uri, backend);
    this.shown = { generation: this.generation, uri };
    if (this.lockScreenOn) {
      backend.updateLockScreenMetadata(metadata);
    } else {
      backend.activateLockScreen(metadata);
      backend.updateLockScreenMetadata(metadata);
      this.lockScreenOn = true;
    }
    this.tell("play");
    // only Music's songs are counted as plays of the library
    if (track.origin === undefined || track.origin.app === "music") {
      this.plays.started(track.id, track.durationMs);
    }
    this.set({ status: "playing" });
  }

  private tell(what: "play" | "pause"): void {
    this.caughtUp = false;
    this.stoppedOutside = false;
    this.deps.backend[what]();
  }

  /** The platform started or stopped on its own (the lock screen, the notification, a headset, a call): the session says what it does. */
  private follow(playing: boolean): void {
    if (this.needsApp || (this.status !== "playing" && this.status !== "paused")) {
      return;
    }
    if (playing === (this.status === "playing")) {
      this.caughtUp = true;
    } else if (this.caughtUp) {
      this.status = playing ? "playing" : "paused";
      this.stoppedOutside = !playing;
    }
  }

  private heard(status: BackendStatus): void {
    if (status.didJustFinish && this.finishedGeneration !== this.generation && (this.status === "playing" || this.stoppedOutside)) {
      this.finishedGeneration = this.generation;
      this.finished();
      return;
    }
    if (!status.waiting) {
      this.follow(status.playing);
    }
    this.position = status.positionMs;
    if (status.playing && (this.queue.current()?.origin ?? { app: "music" }).app === "music") {
      this.plays.progressed(status.positionMs);
    }
    this.emit();
  }

  /** The song ran out: the next one starts from its held copy, in this same call. */
  private finished(): void {
    const track = this.queue.advance(true);
    if (track) {
      this.startCurrent();
    } else {
      this.finishQueue();
    }
  }

  private finishQueue(): void {
    this.tell("pause");
    this.set({ status: this.queue.current() ? "ended" : "idle" });
  }

  private refill(): void {
    this.deps.window.update(this.queue.current(), this.queue.following(WINDOW_MAX_TRACKS));
    this.wantCovers();
  }

  /** The covers of the songs the window holds: a phone in the background has no connection to ask for one when its song starts. */
  private wantCovers(): void {
    const current = this.queue.current();
    if (current !== undefined) {
      this.covers?.want([current, ...this.queue.following(WINDOW_MAX_TRACKS)].map((track) => track.id));
    }
  }

  private ownCover(track: MusicTrack): string | undefined {
    const uri = this.covers?.of(track.id);
    if (uri !== undefined && (this.own?.id !== track.id || this.own.uri !== uri)) {
      this.own = { id: track.id, uri };
    }
    return this.own?.id === track.id ? this.own.uri : undefined;
  }

  /** The current song's cover came after the song started: the screens and, once the song is on it, the lock screen take it. */
  private coverArrived(): void {
    const track = this.queue.current();
    const uri = track === undefined ? undefined : this.ownCover(track);
    if (track === undefined || uri === undefined) {
      return;
    }
    if (this.shown?.generation === this.generation && this.shown.uri !== uri && !this.needsApp) {
      this.shown = { generation: this.generation, uri };
      this.deps.backend.updateLockScreenMetadata(metadataOf(track, uri, this.deps.backend));
    }
    this.emit();
  }

  private inBackground(): boolean {
    return this.deps.presence.isHidden() || this.deps.presence.isAway();
  }

  /** The window ran out while the app was in the background: playback stops here and the notification says why. */
  private stopForApp(track: MusicTrack): void {
    this.tell("pause");
    this.deps.backend.updateLockScreenMetadata({ title: this.deps.openToKeepListening, artist: track.artist, albumTitle: undefined, artworkUrl: undefined });
    this.needsApp = true;
    this.set({ status: "paused" });
  }

  private resumeFromNotice(): void {
    this.needsApp = false;
    this.startCurrent();
  }

  private set(change: Partial<{ status: PlayerState["status"] }>): void {
    if (change.status !== undefined) {
      this.status = change.status;
    }
    this.emit();
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}
