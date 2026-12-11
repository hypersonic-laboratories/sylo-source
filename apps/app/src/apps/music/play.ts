/**
 * Playing a list of songs from the library: the player takes a song with its file's digest (it checks what it fetched against it), which the library's frames
 * do not carry, so it is read from the person's Files, which hold it. A song whose file has no digest on this device yet is left out of what plays.
 */
import { t } from "@lingui/core/macro";
import type { MusicTrack } from "@sylo/protocol/client/music";
import type { MusicEngine } from "@/audio/engine-core";
import { useAudioNow } from "@/audio/now-playing";
import type { PlayerState, MusicTrack as PlayerTrack } from "@/audio/types";
import { fileLibrary } from "@/core/files/files";
import { liveChat } from "@/features/chat/live-chat";
import { useOnboarding } from "@/state/onboarding";
import { musicEngine } from "./engine";
import { toPlayerTrack } from "./model";

/** What the screens read of the player: its state and its queue, kept by one subscription made with the engine. */
export const usePlayer = useAudioNow;

export type PlayHow = "now" | "next" | "queue";

/** The part of the player that playing a list uses: `MusicEngine`'s, so a test gives a real engine over a fake backend. */
export type PlayEngine = Pick<MusicEngine, "playNow" | "playNext" | "addToQueue" | "getState" | "queued" | "subscribe">;

export interface PlayDeps {
  readonly engine: () => PlayEngine;
  /** Each id's file digest (base64url) as the person's Files hold it; ids it does not know are left out. */
  readonly digests: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}

export function createPlay(deps: PlayDeps) {
  const known = new Map<string, string>();
  let wiredTo: PlayEngine | undefined;

  const digestsFor = async (ids: readonly string[]): Promise<void> => {
    if (ids.every((id) => known.has(id))) return;
    for (const [id, digest] of await deps.digests(ids)) known.set(id, digest);
  };

  const wire = (engine: PlayEngine): void => {
    if (wiredTo === engine) return;
    wiredTo = engine;
    const show = () => usePlayer.setState({ state: engine.getState(), queue: engine.queued() });
    engine.subscribe(show);
    show();
  };

  /** The songs as the player takes them, in order, with those that cannot be played yet dropped; `start` is moved to follow the drops. */
  async function playable(songs: readonly MusicTrack[], start = 0): Promise<{ tracks: PlayerTrack[]; start: number }> {
    await digestsFor(songs.map((song) => song.id));
    const unknown = t`Unknown artist`;
    const named = useOnboarding.getState().agentName.trim();
    const madeBy = named === "" ? t`Your Sylo` : named;
    const tracks: PlayerTrack[] = [];
    let at = 0;
    for (const [index, song] of songs.entries()) {
      const track = toPlayerTrack(song, known.get(song.id), unknown, madeBy);
      if (!track) continue;
      if (index === start) at = tracks.length;
      tracks.push(track);
    }
    return { tracks, start: at };
  }

  /** Plays `songs` from `start` (or puts them next or last in the queue). False when none can be played. */
  async function playSongs(songs: readonly MusicTrack[], start = 0, how: PlayHow = "now"): Promise<boolean> {
    const { tracks, start: at } = await playable(songs, start);
    if (tracks.length === 0) return false;
    const engine = deps.engine();
    wire(engine);
    if (how === "now") engine.playNow(tracks, at);
    else if (how === "next") engine.playNext(tracks);
    else engine.addToQueue(tracks);
    return true;
  }

  return { playable, playSongs };
}

const { playable, playSongs } = createPlay({
  engine: musicEngine,
  async digests() {
    const chat = liveChat()?.chat;
    const files = chat ? await fileLibrary(chat) : undefined;
    return new Map((files ?? []).map((file) => [file.id, file.sha256]));
  },
});

export { playable, playSongs };

/** The player's state for the screens; undefined while nothing was ever played. */
export const useNowPlaying = (): PlayerState | undefined => usePlayer((s) => s.state);
