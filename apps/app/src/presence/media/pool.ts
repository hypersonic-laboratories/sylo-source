/**
 * A pool of shared video players, by key: one player per key for the whole app, counted by who holds it, so every renderer of one clip
 * plays one decoder in step. A player is let go `releaseAfter` ms after its last holder lets go, so a quick change back reuses it. Pure (no
 * expo-video here): the filmed creatures' players (./players.ts) and the site's clips (../clips.ts) each keep one.
 *
 *   const pool = createPlayerPool<string, VideoPlayer>(2000);
 *   const p = pool.acquire(key, () => createVideoPlayer(source));   // null when `make` has nothing
 *   pool.release(key);                                              // or pool.releasePlayer(p)
 *   pool.resumeLoops();                                             // the app is back in front
 *
 * Why resumeLoops: iOS and Android pause every player on screen as the app goes to the back (expo-video's VideoManager) and never start
 * them again, so without it each creature came back frozen on a frame until its state next changed.
 */

/** What the pool needs of a player. */
export type PooledPlayer = { loop: boolean; play(): void; release(): void };

type Entry<P> = { player: P; refs: number; releaseTimer: ReturnType<typeof setTimeout> | null };

export type PlayerPool<K, P extends PooledPlayer> = {
  /** The player for `key`, made by `make` the first time (null: nothing to play, and nothing held). Pair every acquire with a release. */
  acquire(key: K, make: () => P | null): P | null;
  release(key: K): void;
  /** Release by the player an acquire gave (a key that may have changed since). */
  releasePlayer(player: P): void;
  /** Start every looping player still held again (after the app comes back to the front). */
  resumeLoops(): void;
  /** How many players the pool holds (tests). */
  size(): number;
};

export function createPlayerPool<K, P extends PooledPlayer>(releaseAfter: number): PlayerPool<K, P> {
  const entries = new Map<K, Entry<P>>();

  const release = (key: K) => {
    const e = entries.get(key);
    if (!e) return;
    e.refs -= 1;
    if (e.refs > 0) return;
    e.releaseTimer = setTimeout(() => {
      if (e.refs > 0 || entries.get(key) !== e) return;
      entries.delete(key);
      try {
        e.player.release();
      } catch {
        // already released by the native side: nothing left to free
      }
    }, releaseAfter);
  };

  return {
    acquire(key, make) {
      let e = entries.get(key);
      if (!e) {
        const player = make();
        if (player === null) return null;
        e = { player, refs: 0, releaseTimer: null };
        entries.set(key, e);
      }
      if (e.releaseTimer) {
        clearTimeout(e.releaseTimer);
        e.releaseTimer = null;
      }
      e.refs += 1;
      return e.player;
    },
    release,
    releasePlayer(player) {
      for (const [key, e] of entries) {
        if (e.player === player) {
          release(key);
          return;
        }
      }
    },
    resumeLoops() {
      for (const e of entries.values()) {
        if (e.refs > 0 && e.player.loop) e.player.play();
      }
    },
    size: () => entries.size,
  };
}
