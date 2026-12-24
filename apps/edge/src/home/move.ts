// A cloud Sylo moving to the person's computer (the client protocol, rules 958 to 960; the home spec, rules 52 and 54). The computer that
// will host sends `home_move_begin` with a move statement its own presence key signed; the object checks it with the core against its pinned
// chain and enters **moving**: it starts no turn, run, routine, reminder or background pass, parks its browser box (whose home's backup is made
// first), writes its outbox to the backend, and keeps taking the person's messages. Once nothing it drives is working, or two minutes on, it
// exports its whole storage as the move's package (`purpose` `move`), its parts written to the backend under a live session naming `core`,
// and answers the connection that began it `home_move` `ready`. The computer takes the package in and posts the head that names it as the
// home: the only commit. When the object pins that head it exports its storage once more, the **tail** (whatever it took since the first
// package: the person's messages, what devices changed, a run's checkpoint), into the relay's own storage, with the activation that signed it
// and the pointer of its newest box backup, and becomes the relay, which hands both to the computer over its tunnel.
//
// A move ends without its head on `home_move_abort` from the device that began it, at its statement's `exp`, 30 minutes after it began, two
// minutes after the connection that began it went with no package ready, or on an export refused for good, told with the refusal's code:
// the object leaves moving, deletes the package's parts at the backend (as soon as a session lets it), and starts again what it held back.
// The newest statement taken is kept after the move ends, so a head posted late still finds its tail made under it; every statement taken
// is kept until its `exp`, so none is taken twice.
//
// What this keeps is content-free: statement ids and times, a package's id and its signed manifest (public), the device moved to. The keys
// are the object's own `move.` KV keys, which no package carries or replaces (package.ts).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { HomeMoveFrame } from "@sylo/protocol/client/home";
import type { Log } from "../log.ts";
import type { ExportedPackage, PackageRefusal } from "../package.ts";
import { packageBlobId } from "../package.ts";
import type { SyloKeys } from "../sylo-keys.ts";

/** The move under way, the newest statement taken, and the packages whose parts wait to be deleted at the backend. */
export const MOVE_KEY = "move.state";
export const MOVE_LAST_KEY = "move.last";
export const MOVE_LEFT_KEY = "move.left";
/** Every statement taken whose `exp` hasn't passed: each is taken once (crypto objects spec, `already_used`), not only the newest. */
export const MOVE_TAKEN_KEY = "move.taken";
/**
 * Set while a relay keeps the cloud's storage whole with no tail held for the computer (a head that named a home with no statement taken for
 * that computer, or a tail that couldn't be made): no tail can be acknowledged, so nothing is wiped, and a move back takes this copy as it
 * stands (the client protocol, rules 960 and 961). A computer that goes on with the move's first package (`no_tail`, the home spec's rule 52)
 * clears it: the copy is kept, as the only one of what the cloud took after that package, but a move back takes the computer's package over it.
 */
export const MOVE_WHOLE_KEY = "move.whole";
/** When the storage a relay keeps whole stood, beside `MOVE_WHOLE_KEY`. */
export const MOVE_WHOLE_AT_KEY = "move.whole_at";
/**
 * When the copy stood that a relay kept after the computer went on with no tail (`MOVE_WHOLE_KEY` cleared): a move back takes it unless it finds
 * a package made after it (the client protocol, rule 995).
 */
export const MOVE_KEPT_KEY = "move.kept";
/**
 * Set from the head that names a computer until the hand-over ended, whichever way: a tail held, none to make, or one that couldn't be made, each of
 * which logs itself. An object that starts with it set was cut off in between (the runtime's 30 seconds, a deploy), and says so then (`home.tail`,
 * `cut`): nothing could at the moment it happened.
 */
export const MOVE_HANDING_KEY = "move.handing";
/** Every key this module keeps starts so: the object's own, never a package's (package.ts). */
export const MOVE_KEY_PREFIX = "move.";

/** Marks the cloud's storage as a relay keeps it whole for no tail, as it stands at `at` (the client protocol, rule 960). */
export function keepWhole(kv: SyncKvStorage, at: number): void {
  kv.put(MOVE_WHOLE_KEY, true);
  kv.put(MOVE_WHOLE_AT_KEY, at);
}
/** How long a move may stay in moving (rule 959). */
export const MOVING_MS = 30 * 60_000;
/** How long the export waits for the work going to yield, the box to park and the outbox to empty (rule 958). */
export const SETTLE_MS = 2 * 60_000;
/** How often a moving object looks again: whether its work yielded, whether its time ran out. */
export const MOVE_TICK_MS = 5000;
/** How long an export refused for want of a session or the backend is tried again before the move ends with that code (rule 959). */
export const EXPORT_TRIES_MS = 5 * 60_000;
/** How long a move whose package isn't ready waits for the connection that began it, which a waiting window begins again every 15 s. */
export const BEGUN_GONE_MS = 2 * 60_000;
/** The export's refusals a later try may cure: a device brings a session, the backend answers again. Any other ends the move at once. */
const EXPORT_TRIES_AGAIN: readonly string[] = Object.freeze(["no_session", "unavailable"]);

/** The move under way, as kept between the object's starts. */
export interface MoveState {
  /** The statement's id (b64u), the statement itself (b64u), the device it moves to (b64u) and the statement's `exp`. */
  readonly id: string;
  readonly statement: string;
  readonly to: string;
  readonly exp: number;
  readonly began: number;
  /** Once exported: the package's id, its manifest (b64u, public and signed), its storage version and its parts' count. */
  readonly package?: string;
  readonly manifest?: string;
  readonly storage?: number;
  readonly parts?: number;
}

/** The newest statement taken, kept past its move's end for a head posted late (rule 960). */
export interface LastMove {
  readonly id: string;
  readonly to: string;
  readonly exp: number;
}

/** A statement taken, by id, until its `exp`. */
interface TakenStatement {
  readonly id: string;
  readonly exp: number;
}

/** A package whose parts the backend may still hold, deleted once a session lets the object (rule 959). */
interface LeftPackage {
  readonly package: string;
  readonly parts: number;
}

/** What the move needs of its object. */
export interface MoveSides {
  readonly kv: SyncKvStorage;
  readonly keys: Pick<SyloKeys, "verifyHomeMove">;
  readonly now: () => number;
  readonly log: Log;
  /** Whether anything the object drives is still working (a turn, a run, a call, an alarm's step), and whether its outbox is empty. */
  readonly working: () => boolean;
  readonly outboxEmpty: () => boolean;
  /** Parks the browser box, its home's backup first (the browser-box spec, rule 180); asked once, as the move begins. */
  readonly parkBox: () => Promise<void>;
  /** Sends the outbox to the backend now, once. */
  readonly flush: () => void;
  /** Exports the storage as a move's package to the backend under a live session; `no_session` when none names `core`. */
  readonly export: (move: Uint8Array) => Promise<ExportedPackage | PackageRefusal>;
  /** Deletes the backend's blobs `ids` under a live session: false when none lets it now. */
  readonly deleteBlobs: (ids: readonly string[]) => Promise<boolean>;
  /** Asks the devices for a session, for an export or a deletion that needs one. */
  readonly rekey: () => void;
  readonly wakeAt: (at: number) => void;
  /** Tells every client connection of the home's minor a `home_move` frame, or one connection alone. */
  readonly broadcast: (frame: HomeMoveFrame) => void;
  readonly answer: (socket: WebSocket, frame: HomeMoveFrame) => void;
  /** The connection that began the move, if it is still open, found by the tag it was given. */
  readonly began: () => WebSocket | undefined;
  readonly tagBegun: (socket: WebSocket) => void;
  /** Starts again what moving held back: the drive and the passes, at the next alarm. */
  readonly resume: () => void;
}

/**
 * Why a move ended without its head (rule 959): the device's abort, time, the connection that began it gone before its package was ready, or an
 * export refused for good (its code, told as `aborted`'s).
 */
export type MoveEnd = "aborted" | "timeout" | "left" | { readonly refused: string };
/** The code `aborted` carries for an end of the move's own: time's alone. */
const codeOf: Readonly<Record<"aborted" | "timeout" | "left", string | undefined>> = Object.freeze({ aborted: undefined, timeout: "timeout", left: undefined });

export class CloudMove {
  readonly #sides: MoveSides;
  #exporting = false;
  /** Since when, in this instance, the export was refused with a code a later try may cure, and the connection that began the move was gone. */
  #refusedSince: number | undefined;
  #goneSince: number | undefined;

  constructor(sides: MoveSides) {
    this.#sides = sides;
  }

  /** The move under way, or none. */
  state(): MoveState | undefined {
    return this.#sides.kv.get<MoveState>(MOVE_KEY);
  }

  /** Whether the object is moving: no turn, run, routine, reminder or pass starts (rule 958). */
  moving(): boolean {
    return this.state() !== undefined;
  }

  /** Whether the alarm has anything of a move to do: one under way, or a package's parts left to delete. */
  pending(): boolean {
    return this.moving() || (this.#sides.kv.get<readonly LeftPackage[]>(MOVE_LEFT_KEY)?.length ?? 0) > 0;
  }

  /** The newest statement the object took, for the tail's `move` (rule 960). */
  last(): LastMove | undefined {
    return this.#sides.kv.get<LastMove>(MOVE_LAST_KEY);
  }

  /**
   * `home_move_begin` (rule 958): the statement checked with the core against the pinned chain, its clock and the statements taken; the same
   * statement again answers the move's state as it stands, so a take-in resumes.
   */
  async begin(socket: WebSocket, statement: string): Promise<void> {
    const bytes = decodeBase64url(statement);
    const now = this.#sides.now();
    const under = this.state();
    if (under !== undefined && under.statement === statement) {
      this.#sides.tagBegun(socket);
      this.#sides.answer(socket, this.#stateFrame(under));
      return;
    }
    if (under !== undefined) {
      this.#sides.answer(socket, { type: "home_move", state: "refused", code: "moving" });
      return;
    }
    const kept = this.#taken(now);
    const taken = kept.map((each) => decodeBase64url(each.id) ?? new Uint8Array());
    const verified =
      bytes === undefined ? { ok: false as const, code: "malformed" } : this.#sides.keys.verifyHomeMove({ move: bytes, now, taken, current: null });
    if (!verified.ok) {
      this.#sides.log("home.move", { step: "refused", code: verified.code });
      this.#sides.answer(socket, { type: "home_move", state: "refused", code: verified.code });
      return;
    }
    if (verified.to === "cloud") {
      this.#sides.answer(socket, { type: "home_move", state: "refused", code: "wrong_device" });
      return;
    }
    const id = encodeBase64url(verified.id);
    const to = encodeBase64url(verified.to);
    const state: MoveState = { id, statement, to, exp: verified.exp, began: now };
    this.#sides.kv.put(MOVE_KEY, state);
    this.#sides.kv.put(MOVE_LAST_KEY, { id, to, exp: verified.exp } satisfies LastMove);
    this.#sides.kv.put(MOVE_TAKEN_KEY, [...kept, { id, exp: verified.exp }] satisfies TakenStatement[]);
    this.#sides.tagBegun(socket);
    this.#sides.log("home.move", { step: "moving" });
    this.#sides.broadcast({ type: "home_move", state: "moving", move: id, to });
    this.#sides.flush();
    void this.#sides.parkBox().catch(() => undefined);
    this.#sides.wakeAt(now);
  }

  /** `home_move_abort` (rule 959) from the device that began it: only the move under way, by its statement's id. */
  abort(move: string): void {
    const under = this.state();
    if (under === undefined || under.id !== move) {
      return;
    }
    this.#end(under, "aborted");
  }

  /**
   * The moving object's alarm: past the statement's `exp` or 30 minutes the move ends; before its package, the export once nothing works and
   * the outbox is empty, or two minutes on; and the parts of packages a move left are deleted once a session lets it.
   */
  async alarm(): Promise<void> {
    const now = this.#sides.now();
    await this.#deleteLeft();
    const under = this.state();
    if (under === undefined) {
      return;
    }
    if (now >= under.exp || now - under.began >= MOVING_MS) {
      this.#end(under, "timeout");
      return;
    }
    if (this.#left(under, now)) {
      this.#end(under, "left");
      return;
    }
    if (under.package === undefined && !this.#exporting) {
      const settled = (!this.#sides.working() && this.#sides.outboxEmpty()) || now - under.began >= SETTLE_MS;
      if (settled) {
        await this.#export(under);
      } else if (!this.#sides.outboxEmpty()) {
        this.#sides.flush();
      }
    }
    const next = this.state();
    this.#sides.wakeAt(next === undefined ? now + MOVE_TICK_MS : Math.min(now + MOVE_TICK_MS, next.began + MOVING_MS, next.exp));
  }

  /**
   * The head that names a home is pinned (rule 960): the move under way, if any, is over by its commit, and its first package is the
   * computer's to delete with the rest of the backend's copies (rule 166). The statement the tail is made under: the newest taken, or none.
   */
  committed(): LastMove | undefined {
    this.#sides.kv.delete(MOVE_KEY);
    this.#sides.kv.delete(MOVE_LEFT_KEY);
    return this.last();
  }

  /** Whether the window quit before the package was ready: it waits for it no more, and the cloud's Sylo isn't held still for the rest of the half hour. */
  #left(under: MoveState, now: number): boolean {
    this.#goneSince = under.package !== undefined || this.#sides.began() !== undefined ? undefined : (this.#goneSince ?? now);
    return this.#goneSince !== undefined && now - this.#goneSince >= BEGUN_GONE_MS;
  }

  /** The statements taken whose `exp` hasn't passed at `now`, the newest's included (kept before `MOVE_TAKEN_KEY` was). */
  #taken(now: number): TakenStatement[] {
    const kept = (this.#sides.kv.get<readonly TakenStatement[]>(MOVE_TAKEN_KEY) ?? []).filter((each) => each.exp > now);
    const last = this.last();
    return last !== undefined && last.exp > now && !kept.some((each) => each.id === last.id) ? [...kept, { id: last.id, exp: last.exp }] : kept;
  }

  async #export(under: MoveState): Promise<void> {
    this.#exporting = true;
    try {
      const exported = await this.#sides.export(decodeBase64url(under.id) ?? new Uint8Array());
      const now = this.state();
      if (now === undefined || now.id !== under.id) {
        // The move ended while the package was written: its parts go with the move's others.
        if (exported.ok) {
          this.#leave({ package: encodeBase64url(exported.package), parts: exported.parts });
        }
        return;
      }
      if (!exported.ok) {
        this.#sides.log("home.move", { step: "export_refused", code: exported.code });
        // The page waits for `ready` for the move's whole half hour: a refusal no try cures, or one that lasted, ends the move and says why.
        const at = this.#sides.now();
        this.#refusedSince ??= at;
        if (!EXPORT_TRIES_AGAIN.includes(exported.code) || at - this.#refusedSince >= EXPORT_TRIES_MS) {
          this.#end(now, { refused: exported.code });
        } else if (exported.code === "no_session") {
          this.#sides.rekey();
        }
        return;
      }
      this.#refusedSince = undefined;
      const ready: MoveState = {
        ...now,
        package: encodeBase64url(exported.package),
        manifest: encodeBase64url(exported.manifest),
        storage: exported.storage,
        parts: exported.parts,
      };
      this.#sides.kv.put(MOVE_KEY, ready);
      this.#sides.log("home.move", { step: "ready", parts: exported.parts, bytes: exported.bytes });
      const began = this.#sides.began();
      if (began !== undefined) {
        this.#sides.answer(began, this.#stateFrame(ready));
      }
    } finally {
      this.#exporting = false;
    }
  }

  #stateFrame(state: MoveState): HomeMoveFrame {
    if (state.manifest !== undefined && state.storage !== undefined) {
      return { type: "home_move", state: "ready", move: state.id, manifest: state.manifest, storage: state.storage };
    }
    return { type: "home_move", state: "moving", move: state.id, to: state.to };
  }

  #end(under: MoveState, why: MoveEnd): void {
    this.#sides.kv.delete(MOVE_KEY);
    this.#refusedSince = undefined;
    this.#goneSince = undefined;
    if (under.package !== undefined && under.parts !== undefined) {
      this.#leave({ package: under.package, parts: under.parts });
    }
    const code = typeof why === "object" ? why.refused : codeOf[why];
    this.#sides.log("home.move", typeof why === "object" ? { step: "export_ended", code: why.refused } : { step: why });
    this.#sides.broadcast(
      code === undefined ? { type: "home_move", state: "aborted", move: under.id } : { type: "home_move", state: "aborted", move: under.id, code },
    );
    this.#sides.resume();
    this.#sides.wakeAt(this.#sides.now());
  }

  #leave(left: LeftPackage): void {
    const kept = this.#sides.kv.get<readonly LeftPackage[]>(MOVE_LEFT_KEY) ?? [];
    this.#sides.kv.put(MOVE_LEFT_KEY, [...kept.filter((each) => each.package !== left.package), left]);
  }

  async #deleteLeft(): Promise<void> {
    const kept = this.#sides.kv.get<readonly LeftPackage[]>(MOVE_LEFT_KEY) ?? [];
    if (kept.length === 0) {
      return;
    }
    const ids = kept.flatMap((left) => {
      const pkg = decodeBase64url(left.package) ?? new Uint8Array();
      return [packageBlobId(pkg, "m"), ...Array.from({ length: left.parts }, (_, part) => packageBlobId(pkg, part))];
    });
    if (await this.#sides.deleteBlobs(ids)) {
      this.#sides.kv.delete(MOVE_LEFT_KEY);
      this.#sides.log("home.move", { step: "parts_deleted", count: ids.length });
    } else {
      this.#sides.rekey();
    }
  }
}
