/**
 * What the computer that holds your Sylo provides onboarding (host.ts is the seam that picks one): the steps of moving in and how a move ends,
 * a build with no computer side, the sample-data build's, the desktop window's own Mac or PC (`desktopComputerHome`), a phone's or any window's
 * that sets up another computer (`anotherComputerHome`), and `homeMovedIn`, which waits for this device's own chain and the relay's word that
 * the computer the person approved holds the Sylo. Pure: the Mac's commands, this device and the session's view are given, so the tests run
 * it against fakes.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type CancelAnswer, type Home, type Moved, TAKE_IN_STEPS, type TakeInRefusal, type TakeInSource } from "../../../core/desktop/home-commands.ts";

/** The steps of moving in, in order, as the computer reports them. */
export const MOVE_STEPS = TAKE_IN_STEPS;
export type MoveStep = (typeof MOVE_STEPS)[number];

/** How far moving in got: the steps done, and the one under way (null once all are done). */
export interface MoveProgress {
  readonly done: readonly MoveStep[];
  readonly now: MoveStep | null;
}

/**
 * How it ended. `offline`: the computer isn't reachable now. `refused`: the computer said no (it is set up for another account, or the
 * person said no there). `failed`: it went wrong on the computer. `unavailable`: this build has no computer side. `cancelled`: `cancel` ended it.
 * Another computer only: `elsewhere`, this device's own chain names a different device as the one that holds your Sylo, not the computer the
 * person approved; `unknown`, this device can't tell which device the computer it approved is (core/pairing/joined.ts), so it says nothing of it.
 */
export type HomeAnswer =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "offline" | "refused" | "failed" | "unavailable" | "cancelled" | "elsewhere" | "unknown";
      readonly reason?: MoveRefusal;
    };

/** Why a move in stopped, when the person can do something about it (core/home/copy.ts `moveRefusedLine` says each). */
export type MoveRefusal = "newer" | "elsewhere" | "moving" | "disk_full" | "damaged" | "ended" | "putting_back";
const MOVE_REFUSALS: readonly MoveRefusal[] = ["newer", "elsewhere", "moving", "disk_full", "damaged", "ended", "putting_back"];

export interface ComputerHome {
  /** Whether this computer can hold your Sylo itself (the desktop app on a Mac or PC that can), so `takeIn` can run here and This computer is offered. */
  readonly holdsHere: boolean;
  /** This computer (the desktop app): makes your Sylo's space here and moves it in, reporting each step. */
  takeIn(onStep: (progress: MoveProgress) => void): Promise<HomeAnswer>;
  /**
   * Another computer, which this device just approved onto the account: resolves once that computer says your Sylo lives on it, or why
   * not. `computer` is the pairing's own name for it, so the answer is about the computer the person approved and no other; `setUpAt` is
   * when the person said they set it up, which tells it apart after a relaunch (core/pairing/joined.ts).
   */
  movedIn(computer: string, setUpAt?: number | null): Promise<HomeAnswer>;
  /**
   * Gives up this computer's move in before its head is stored: a `takeIn` under way ends `cancelled`, what the take-in made here goes, and the
   * cloud's move under it ends (client protocol, rule 959), so the Sylo in the cloud isn't held still for the rest of its half hour.
   */
  cancel(): Promise<CancelAnswer>;
}

const UNAVAILABLE: HomeAnswer = { ok: false, code: "unavailable" };
const CANCELLED: HomeAnswer = { ok: false, code: "cancelled" };

/** A build with no computer side: nothing can move, and nothing says it did. */
export const noComputerHome: ComputerHome = {
  holdsHere: false,
  takeIn: async () => UNAVAILABLE,
  movedIn: async () => UNAVAILABLE,
  cancel: async () => ({ ok: false, code: "unsupported" }),
};

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The sample-data build's computer: each step a moment, then moved in. Only ever in the sample-data build. */
export function sampleComputerHome(stepMs = 900): ComputerHome {
  return {
    holdsHere: true,
    takeIn: async (onStep) => {
      for (let i = 0; i < MOVE_STEPS.length; i++) {
        onStep({ done: MOVE_STEPS.slice(0, i), now: MOVE_STEPS[i] ?? null });
        await wait(stepMs);
      }
      onStep({ done: MOVE_STEPS, now: null });
      return { ok: true };
    },
    movedIn: async () => {
      await wait(stepMs * 2);
      return { ok: true };
    },
    cancel: async () => ({ ok: true }),
  };
}

/** Where this device's own chain says the Sylo lives, and the home's online state as the relay said it (core/home/transport.ts `HomeView`). */
export interface HomeWatch {
  view(): { readonly where: "cloud" | "home"; readonly device?: string; readonly state: string };
  subscribe(listener: () => void): () => void;
}

/** How long `movedIn` waits for the computer to say it holds the Sylo before it answers `offline`. */
export const MOVED_IN_WAIT_MS = 10 * 60_000;

/**
 * Resolves once `watch` says this device's verified chain names `device` as the home and the relay says it is online; `elsewhere` for a home
 * the chain names that is another device; `offline` after `waitMs` without it. Never on the backend's word alone: the view's `where` and
 * `device` are the device's own pinned chain's.
 */
export function homeMovedIn(watch: HomeWatch, device: Uint8Array, waitMs: number = MOVED_IN_WAIT_MS): Promise<HomeAnswer> {
  const wanted = encodeBase64url(device);
  return new Promise((resolve) => {
    let ended = false;
    let unsubscribe: () => void = () => {};
    const end = (answer: HomeAnswer) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(answer);
    };
    const look = () => {
      const view = watch.view();
      if (view.where !== "home" || view.device === undefined) return;
      if (view.device !== wanted) end({ ok: false, code: "elsewhere" });
      else if (view.state === "online") end({ ok: true });
    };
    const timer = setTimeout(() => end({ ok: false, code: "offline" }), waitMs);
    unsubscribe = watch.subscribe(look);
    look();
  });
}

/**
 * What waiting for another computer needs: the session's view of where its Sylo lives, and the device the computer the person approved is,
 * by the pairing's name for it (core/pairing/joined.ts): undefined when that can't be told.
 */
export interface AnotherComputerSide {
  readonly watch?: () => HomeWatch | undefined;
  readonly joined?: (computer: string, setUpAt: number | null) => Promise<Uint8Array | undefined>;
}

/**
 * Another computer's `movedIn`: `unavailable` without the session's view or a way to tell the device; `unknown` when which device `computer`
 * is can't be told; else `homeMovedIn` on that device, so only the head naming the device the person approved says it moved in.
 */
export async function anotherComputerMovedIn(
  side: AnotherComputerSide,
  computer: string,
  setUpAt: number | null = null,
  waitMs: number = MOVED_IN_WAIT_MS,
): Promise<HomeAnswer> {
  const watch = side.watch?.();
  if (watch === undefined || side.joined === undefined) return UNAVAILABLE;
  const device = await side.joined(computer, setUpAt);
  return device === undefined ? { ok: false, code: "unknown" } : homeMovedIn(watch, device, waitMs);
}

/** A phone's, a browser's or a window's that can't hold your Sylo itself: nothing moves in here; another computer it approved may hold it. */
export function anotherComputerHome(side: AnotherComputerSide): ComputerHome {
  return {
    holdsHere: false,
    takeIn: async () => UNAVAILABLE,
    movedIn: (computer, setUpAt) => anotherComputerMovedIn(side, computer, setUpAt ?? null),
    // nothing moves in here, so there is nothing to give up
    cancel: async () => ({ ok: false, code: "unsupported" }),
  };
}

/** The window's own connection to its Sylo in the cloud, as the move uses it (client protocol, rules 958 and 959). */
export interface MoveConnection {
  beginMove(statement: string): void;
  abortMove(move: string): void;
  onHomeMove(
    listener: (event: {
      readonly frame: { readonly state: string; readonly manifest?: string; readonly storage?: number; readonly code?: string };
      readonly activation?: string;
    }) => void,
  ): () => void;
}

/** How often the window begins its move again while it waits for `ready`: an instance of the cloud Sylo that started since answers then. */
export const BEGIN_AGAIN_MS = 15_000;
/** How long the window waits for the cloud Sylo's package at most: a move statement's life. */
export const READY_WAIT_MS = 30 * 60_000;

/**
 * Begins the move with `statement` on `connection` and resolves with what the cloud Sylo answered: `ready` with the package's manifest, its
 * storage version and the activation the connection's welcome named; `refused` with its code; `aborted` with the cloud's code when the move
 * ended (or never readied in time, or `stop` ended the wait). The statement is sent again while it waits, which the cloud answers with the move's
 * state.
 */
export function beginMove(connection: MoveConnection, statement: string, againMs = BEGIN_AGAIN_MS, waitMs = READY_WAIT_MS, stop?: AbortSignal): Promise<Moved> {
  return new Promise((resolve) => {
    let ended = false;
    const end = (moved: Moved) => {
      if (ended) return;
      ended = true;
      clearInterval(again);
      clearTimeout(timer);
      unsubscribe();
      stop?.removeEventListener("abort", stopped);
      resolve(moved);
    };
    const unsubscribe = connection.onHomeMove(({ frame, activation }) => {
      if (frame.state === "ready" && frame.manifest !== undefined && frame.storage !== undefined && activation !== undefined) {
        end({ state: "ready", manifest: frame.manifest, storage: frame.storage, activation });
      } else if (frame.state === "refused") {
        end({ state: "refused", code: frame.code ?? "refused" });
      } else if (frame.state === "aborted") {
        end(frame.code === undefined ? { state: "aborted" } : { state: "aborted", code: frame.code });
      }
    });
    const stopped = () => end({ state: "aborted" });
    stop?.addEventListener("abort", stopped, { once: true });
    const again = setInterval(() => connection.beginMove(statement), againMs);
    const timer = setTimeout(() => end({ state: "aborted" }), waitMs);
    if (stop?.aborted === true) {
      stopped();
      return;
    }
    connection.beginMove(statement);
  });
}

/** What the desktop window's computer needs: its home commands, this device's side, and where the chain says the Sylo lives. */
export interface DesktopHomeSide {
  /** This Mac or PC and build can hold your Sylo (release.ts `computerHomeAvailable`). */
  readonly holdsHere: boolean;
  readonly home: Home;
  readonly source: () => TakeInSource | undefined;
  /** The window's connection to its Sylo in the cloud, for a move in of an account with something to move. */
  readonly connection?: () => MoveConnection | undefined;
  /** For `movedIn`: the session's view of where its Sylo lives, and the device id the pairing named `computer` by. */
  readonly watch?: () => HomeWatch | undefined;
  readonly joined?: (computer: string, setUpAt: number | null) => Promise<Uint8Array | undefined>;
  readonly pollMs?: number;
}

/** How a take-in that stopped is told to the walk: the sheet's no and this Mac's refusals as `refused`, with a move's reason when it has one. */
function answerOf(code: TakeInRefusal, reason?: string): HomeAnswer {
  const known = MOVE_REFUSALS.find((each) => each === reason);
  switch (code) {
    case "offline":
      return { ok: false, code: "offline" };
    case "refused":
      return known === undefined ? { ok: false, code: "refused" } : { ok: false, code: "refused", reason: known };
    case "declined":
    case "throttled":
    case "busy":
      return { ok: false, code: "refused" };
    case "unsupported":
      return UNAVAILABLE;
    case "failed":
      return { ok: false, code: "failed" };
  }
}

/** How many times one `takeIn` asks again: a head posted, a move begun, and another device's head first costing the Mac one more signature. */
const COMMITS = 8;

/** The desktop window's own computer: its take-in, a Mac's or a PC's, run and resumed by `home_take_in`, each step read from `home_status`. */
export function desktopComputerHome(side: DesktopHomeSide): ComputerHome {
  const pollMs = side.pollMs ?? 400;
  // The take-in under way's, which `cancel` ends: the wait for the cloud's package, and every ask of the Mac after it; and a head being posted,
  // which a cancel waits for, so the Mac's own check of whether it is stored decides between them.
  let stopping = new AbortController();
  let posting: Promise<unknown> = Promise.resolve();
  return {
    holdsHere: side.holdsHere,
    takeIn: async (onStep) => {
      if (!side.holdsHere) return UNAVAILABLE;
      stopping = new AbortController();
      const stop = stopping.signal;
      const source = side.source();
      const who = await source?.who();
      if (source === undefined || who === undefined) return UNAVAILABLE;
      let running = true;
      // The steps as the Mac says them, while its take-in runs: nothing said once it ended, so a late answer can't take a step back.
      void (async () => {
        while (running) {
          const status = await side.home.status();
          if (running && status.ok && status.where !== undefined && status.where.place !== "none" && status.where.place !== "failed") {
            onStep({ done: status.where.done, now: status.where.place === "home" ? null : (status.where.step ?? null) });
          }
          await wait(pollMs);
        }
      })();
      try {
        let moved: Moved | undefined;
        for (let asked = 0; asked < COMMITS; asked++) {
          if (stop.aborted) return CANCELLED;
          const answer = await side.home.takeIn(who.tag, who.heads, moved);
          moved = undefined;
          if (answer.ok) {
            running = false;
            onStep({ done: MOVE_STEPS, now: null });
            return { ok: true };
          }
          if (answer.code === "begin") {
            // A Sylo with something to move: the cloud's move begins on this window's own connection, the one before it ended first.
            const connection = side.connection?.();
            if (connection === undefined) return { ok: false, code: "failed" };
            if (answer.abort !== undefined) connection.abortMove(answer.abort);
            moved = await beginMove(connection, answer.statement, BEGIN_AGAIN_MS, READY_WAIT_MS, stop);
            continue;
          }
          if (answer.code !== "commit") {
            if (answer.abort !== undefined) side.connection?.()?.abortMove(answer.abort);
            return stop.aborted ? CANCELLED : answerOf(answer.code, answer.reason);
          }
          if (stop.aborted) return CANCELLED;
          const post = source.post(answer.head);
          posting = post;
          const posted = await post;
          if (posted === "offline") return { ok: false, code: "offline" };
          if (posted === "failed") return { ok: false, code: "failed" };
        }
        return { ok: false, code: "failed" };
      } finally {
        running = false;
      }
    },
    movedIn: (computer, setUpAt) => anotherComputerMovedIn(side, computer, setUpAt ?? null),
    cancel: async () => {
      stopping.abort();
      if (!side.holdsHere) return { ok: false, code: "unsupported" };
      await posting.catch(() => undefined);
      // The Mac ends a take-in under way first, its import's wait among it (`home_cancel`), and names the cloud's move under it, which ends here.
      const answer = await side.home.cancel();
      if (answer.ok && answer.abort !== undefined) side.connection?.()?.abortMove(answer.abort);
      return answer;
    },
  };
}
