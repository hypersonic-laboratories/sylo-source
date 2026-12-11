/**
 * Listening to a stopped take before it is sent: the take in hand is played through the same platform player a voice bubble uses
 * (./clip-player), made on the first play and let go with the take. Playing it pauses every other clip first, and it stops when it ends.
 */
import { useEffect, useRef, useState } from "react";
import { makePlayer } from "./clip-player";
import type { HeldTake } from "./controller";
import { playback } from "./live";
import type { ClipPlayer } from "./player";

export type TakePlayer = {
  readonly playing: boolean;
  /** How far in, in ms. */
  readonly at: number;
  /** How much of it has been heard, 0 to 1. */
  readonly played: number;
  toggle(): void;
};

export function useTakePlayer(take: HeldTake | undefined): TakePlayer {
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const player = useRef<ClipPlayer | undefined>(undefined);
  const finished = useRef(false);

  // a different take, or none: the one playing is let go
  useEffect(() => {
    return () => {
      player.current?.dispose();
      player.current = undefined;
      finished.current = false;
      setPlaying(false);
      setAt(0);
    };
  }, [take]);

  const toggle = () => {
    if (!take) return;
    if (playing) {
      player.current?.pause();
      setPlaying(false);
      return;
    }
    playback.pauseAll();
    if (!player.current) {
      player.current = makePlayer(take, {
        onProgress: (ms) => setAt(ms),
        onEnded: () => {
          finished.current = true;
          setPlaying(false);
          setAt(0);
        },
        onError: () => setPlaying(false),
      });
    }
    if (finished.current) {
      player.current.seek(0);
      finished.current = false;
    }
    player.current.play();
    setPlaying(true);
  };

  return { playing, at, played: take && take.ms > 0 ? Math.min(1, at / take.ms) : 0, toggle };
}
