/**
 * Reading a list until it has been read: a read that cannot be answered yet (the connection is still opening, your Sylo has not handed the Files key
 * over, a slow answer) is tried again after a growing wait, for as long as a screen wants the list, and for a couple of minutes when none does (a
 * prefetch). It stops at the first read that answers. Apart from React Native and the stores, so a test drives it with a clock of its own.
 *
 *   const reader = createReader({ read, after, now });
 *   reader.poke();             // read now (a connection came, a screen opened) and keep trying until a read answers
 *   const release = reader.hold();   // a screen wants it: the same, and it never gives up while held
 *   reader.stop();             // let go of the wait to come (the session ended)
 */
export type ReaderDeps = {
  /** One read: true when it answered. */
  read: () => Promise<boolean>;
  /** Calls `run` after `ms`; returns how to cancel it. */
  after: (ms: number, run: () => void) => () => void;
  now: () => number;
  /** The waits between tries, the last one repeating. */
  delays?: readonly number[];
  /** How long an unheld reader keeps trying. */
  giveUpMs?: number;
};

export type Reader = {
  poke: () => void;
  hold: () => () => void;
  /** Whether a screen holds it. */
  held: () => boolean;
  stop: () => void;
};

/** One, two, three, then every five seconds: the first answer after the Files key comes is at most five seconds late. */
export const READ_DELAYS: readonly number[] = [1_000, 2_000, 3_000, 5_000];
export const GIVE_UP_MS = 120_000;

export function createReader({ read, after, now, delays = READ_DELAYS, giveUpMs = GIVE_UP_MS }: ReaderDeps): Reader {
  let holds = 0;
  let reading = false;
  /** A poke came while a read was on its way: another follows it, whatever it finds. */
  let again = false;
  let misses = 0;
  let since = 0;
  let cancel: (() => void) | undefined;

  const run = async (): Promise<void> => {
    cancel = undefined;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    let ok = false;
    try {
      ok = await read();
    } catch {
      ok = false;
    }
    reading = false;
    if (again) {
      again = false;
      void run();
      return;
    }
    if (ok) {
      misses = 0;
      return;
    }
    misses += 1;
    if (holds === 0 && now() - since > giveUpMs) return;
    cancel = after(delays[Math.min(misses - 1, delays.length - 1)] ?? 5_000, () => void run());
  };

  const poke = () => {
    cancel?.();
    misses = 0;
    since = now();
    void run();
  };

  return {
    poke,
    hold: () => {
      holds += 1;
      poke();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
        // a screen that goes leaves nothing of its own to wait for: what an unheld reader may still try is counted from now
        since = now();
      };
    },
    held: () => holds > 0,
    stop: () => {
      cancel?.();
      cancel = undefined;
      again = false;
      misses = 0;
    },
  };
}
