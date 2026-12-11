/**
 * The move back to the cloud from this computer, run once for the app rather than by a page (./leave.ts `leaveFromHere`): the press on Pod starts
 * it and opens its window (./MovingToCloud.tsx), and both read where it stands here, so neither page going away stops the computer's sheet, the
 * head being posted or the follow to the keeper's word. It is the signed-in account's: a change of account (`followAccount`) ends its follow and
 * clears it, so nothing of one person's move shows to the next. Pure: the computer's commands and the session's source are given
 * (to-cloud-run.test.ts).
 *
 *   const run = leaveRunner({ home, source: () => takeIn });
 *   void run.start();   run.snapshot()   { busy: true, left: false, declined: false }
 */
import type { TakeInSource } from "../../../core/desktop/home-commands.ts";
import { type LeaveEnd, type LeaveSides, leaveFromHere } from "./leave.ts";

/** Where this app's run of the move back stands. */
export interface LeaveRun {
  /** Asked and followed here: the computer's sheet and check, its steps, the head posted, until its keeper verified it. */
  readonly busy: boolean;
  /** This run went past its head: the Sylo is the cloud's. */
  readonly left: boolean;
  /** The person said no on the computer's own sheet: nothing moved, and nothing says so. */
  readonly declined: boolean;
  /** Why it stopped short otherwise (core/home/copy.ts `leaveRefusedLine` says each): nothing moved. */
  readonly refused?: string;
}

export interface LeaveRunner {
  /** Starts a run, unless one is under way: a second press while the computer's sheet asks is the same move. */
  start(): Promise<void>;
  /** Forgets the run and ends its follow: the account changed. What the computer does goes on; nothing here says it any more. */
  reset(): void;
  /** Forgets the person's no once the window that heard it has gone, so it closes no later window. */
  settled(): void;
  snapshot(): LeaveRun;
  subscribe(listener: () => void): () => void;
}

const IDLE: LeaveRun = { busy: false, left: false, declined: false };
const BUSY: LeaveRun = { busy: true, left: false, declined: false };

/** How a run that ended stands. */
function endedAs(end: LeaveEnd): LeaveRun {
  if (end.ok) {
    return { ...IDLE, left: true };
  }
  return end.code === "declined" ? { ...IDLE, declined: true } : { ...IDLE, refused: end.code };
}

export function leaveRunner(sides: Omit<LeaveSides, "source" | "gone"> & { readonly source: () => TakeInSource | undefined }): LeaveRunner {
  let run = IDLE;
  // Each run's own number: a reset moves it on, so the run under way stops following and says nothing when it ends.
  let generation = 0;
  const listeners = new Set<() => void>();
  const set = (next: LeaveRun) => {
    run = next;
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    async start() {
      if (run.busy) {
        return;
      }
      generation += 1;
      const mine = generation;
      const gone = () => generation !== mine;
      set(BUSY);
      let ended: LeaveRun = { ...IDLE, refused: "unavailable" };
      try {
        // Followed to its end whatever page shows: the follow ends on the keeper's word, a stop, the computer's silence or a change of account.
        const end = await leaveFromHere({ ...sides, source: sides.source(), gone });
        if (end !== undefined) {
          ended = endedAs(end);
        }
      } catch {
        // A throw anywhere in it is a move that didn't happen here: said as one the app couldn't run.
      } finally {
        if (!gone()) {
          set(ended);
        }
      }
    },
    reset() {
      generation += 1;
      set(IDLE);
    },
    settled() {
      if (run.declined) {
        set({ ...run, declined: false });
      }
    },
    snapshot: () => run,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Who is signed in, as far as the run cares: the account a session names, or a dev token; none signed out. Compared, never kept or logged. */
export function accountOf(credential: { readonly kind: string; readonly user?: string; readonly token?: string } | undefined): string | undefined {
  if (credential === undefined) {
    return undefined;
  }
  return credential.kind === "session" ? `session:${credential.user ?? ""}` : `${credential.kind}:${credential.token ?? ""}`;
}

/** A store's subscription that hands each change with the state before it, as zustand's does. */
type Subscribe<S> = (listener: (now: S, before: S) => void) => () => void;

/** Clears `runner` whenever the signed-in account changes: a sign-out, or another account's sign-in. */
export function followAccount<S extends { readonly credential?: Parameters<typeof accountOf>[0] }>(subscribe: Subscribe<S>, runner: LeaveRunner): () => void {
  return subscribe((now, before) => {
    if (accountOf(now.credential) !== accountOf(before.credential)) {
      runner.reset();
    }
  });
}
