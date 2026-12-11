/**
 * A song made from Music's Make plays by itself, once, and only when the person would expect it. This is the one place that starts playback without a tap;
 * its five rules are in docs/architecture/music.md ("Plays by itself").
 *
 *   const { ask } = autoplay.make(request);        // instead of music.make: the ask is remembered until it settles
 *   const outcome = useAutoplay((s) => s[ask]);    // "waiting" | "played" | "next" | "held", for the row; undefined when this device holds no such ask
 */
import { create } from "zustand";
import type { PlayerState } from "@/audio/types";
import { appPresence } from "@/core/app-presence-platform";
import { voiceAudio } from "@/features/voice/voice-audio";
import type { Job } from "./data/reduce";
import { music as appMusic, type MakeRequest, type Music } from "./data/store";
import { engineMade, musicEngine } from "./engine";
import { type PlayHow, playSongs } from "./play";

/** What became of an ask: still waiting for take 1, started, queued behind what plays, or left for the person's tap. */
export type Outcome = "waiting" | "played" | "next" | "held";

export interface AutoplayDeps {
  readonly music: Pick<Music, "make" | "cancelMake" | "useMusic">;
  readonly play: (songs: Parameters<typeof playSongs>[0], start: number, how: PlayHow) => Promise<boolean>;
  readonly player: () => PlayerState | undefined;
  readonly presence: { subscribe(listener: (event: "hidden" | "away" | "back" | "front", backgroundMs: number) => void): () => void };
  readonly voice: { subscribe(listener: { began(): void; ended(): void }): () => void };
}

export function createAutoplay(deps: AutoplayDeps) {
  const useAutoplay = create<Readonly<Record<string, Outcome>>>(() => ({}));
  /** The asks this device sent from Make that nothing has settled yet. */
  const pending = new Set<string>();
  let voices = 0;
  let stopStore: (() => void) | undefined;
  let stopPresence: (() => void) | undefined;
  // counted from the start, not from an ask: a voice message may already be playing when Make is tapped
  deps.voice.subscribe({ began: () => void (voices += 1), ended: () => void (voices = Math.max(0, voices - 1)) });

  const settle = (ask: string, outcome: Outcome) => {
    pending.delete(ask);
    useAutoplay.setState({ [ask]: outcome });
    if (pending.size === 0) unwatch();
  };
  const forget = (ask: string) => {
    pending.delete(ask);
    const { [ask]: _, ...rest } = useAutoplay.getState();
    useAutoplay.setState(rest, true);
    if (pending.size === 0) unwatch();
  };
  const forgetAll = () => {
    pending.clear();
    useAutoplay.setState({}, true);
    unwatch();
  };

  function unwatch(): void {
    stopStore?.();
    stopPresence?.();
    stopStore = stopPresence = undefined;
  }

  /** Take 1 once it is ready and held; the first ready take only once the job has left `making` (take 1 failed). Undefined while it is not yet known. */
  const chosen = (job: Job, held: Readonly<Record<string, unknown>>): { track: string } | "none" | undefined => {
    const ready = (take: Job["takes"][number]) =>
      take.state === "ready" && take.track !== undefined && held[take.track] !== undefined ? take.track : undefined;
    const first = job.takes.find((take) => take.take === 1);
    const one = first && ready(first);
    if (one) return { track: one };
    if (job.state === "making") return undefined;
    const other = job.takes.map(ready).find((track) => track !== undefined);
    return other ? { track: other } : "none";
  };

  const evaluate = () => {
    const { jobs, tracks } = deps.music.useMusic.getState();
    for (const job of Object.values(jobs)) {
      const ask = job.ask;
      if (ask === undefined || !pending.has(ask)) continue;
      const pick = chosen(job, tracks);
      if (pick === undefined) continue;
      // once per ask: settled before anything is awaited, so a frame told again finds nothing to do
      if (pick === "none") {
        settle(ask, "held");
        continue;
      }
      const song = tracks[pick.track];
      if (!song) continue;
      const state = deps.player();
      const playing = state !== undefined && state.status !== "idle" && state.status !== "ended";
      const busy = state !== undefined && (state.status === "playing" || state.status === "loading");
      // an idle player asked to queue would start at once, over the voice message: with one going and nothing playing the song waits for a tap
      if (voices > 0 && !playing) {
        settle(ask, "held");
        continue;
      }
      const how: PlayHow = busy || voices > 0 ? "next" : "now";
      settle(ask, "waiting");
      void deps.play([song], 0, how).then(
        (done) => useAutoplay.setState({ [ask]: done ? (how === "now" ? "played" : "next") : "held" }),
        () => useAutoplay.setState({ [ask]: "held" }),
      );
    }
  };

  function watch(): void {
    if (stopStore) return;
    let before = deps.music.useMusic.getState().status;
    stopStore = deps.music.useMusic.subscribe((state) => {
      const was = before;
      before = state.status;
      // a connection that changed or a sign-out resets the store to idle from a read one: no ask outlives it
      if (state.status === "idle" && was !== "idle") forgetAll();
      else evaluate();
    });
    // away from the app between Make and the ready ends the autoplay for good: nothing starts when the person comes back
    stopPresence = deps.presence.subscribe((event) => {
      if (event !== "hidden" && event !== "away") return;
      for (const ask of [...pending]) settle(ask, "held");
    });
  }

  return {
    useAutoplay,
    /** `music.make`, remembering the ask so its first take plays when it lands. */
    make(request: MakeRequest): ReturnType<Music["make"]> {
      const made = deps.music.make(request);
      pending.add(made.ask);
      useAutoplay.setState({ [made.ask]: "waiting" });
      watch();
      void made.answer.then((answer) => {
        if (!answer.ok) forget(made.ask);
      });
      return made;
    },
    cancel(ask: string): void {
      forget(ask);
      deps.music.cancelMake(ask);
    },
  };
}

/** The app's own: built over its library, its player and its presence, and alive for an ask's life, not for a screen's. */
export const autoplay = createAutoplay({
  music: appMusic,
  play: playSongs,
  player: () => (engineMade() ? musicEngine().getState() : undefined),
  presence: appPresence,
  voice: voiceAudio,
});
export const useAutoplay = autoplay.useAutoplay;
