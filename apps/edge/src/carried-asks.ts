// Whose ask a piece of background work carries (lab). The person's own ask leaves the chat turn in two ways: a turn that runs past its time is moved on
// as a task (`Sylo.#moveTurnOn`), and the intake plan starts a task for a message of theirs. Both are still the person's ask, so the task keeps what the turn would
// have had for it: starting a routine they asked to run, and having the notes it changes recorded as the person's own change. This record is the one place that says so.
//
// Kept in this object's storage as run ids and the turn id of the ask alone, never a word of the person's: at most `CARRIED_MOST`, the newest. Never for a routine's
// run, a sweep, an import, a task another task started, a task a Hub app started, a reaction's turn or a claimed follow-up: `Sylo.#carryingOutside` records a start
// only when it was made for the person's own live turn, and nothing else writes here.

/** The most carried asks kept; the oldest go first. A task that long ago is over. */
export const CARRIED_MOST = 64;

const KEY = "asks.carried";

/** The storage `CarriedAsks` needs: the object's key-value store. */
export interface CarriedAsksStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** One carried ask: the run that carries it and the turn it is the ask of. */
interface Carried {
  readonly run: string;
  readonly turn: string;
}

/** The asks a stored value holds, or none for anything that is not a list of them (a stored value is never trusted). */
function readCarried(value: unknown): Carried[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((each: unknown) => {
    const record = typeof each === "object" && each !== null ? (each as Record<string, unknown>) : undefined;
    return typeof record?.run === "string" && record.run !== "" && typeof record.turn === "string" && record.turn !== ""
      ? [{ run: record.run, turn: record.turn }]
      : [];
  });
}

/** The person's asks that background runs carry. */
export class CarriedAsks {
  readonly #kv: CarriedAsksStorage;

  constructor(kv: CarriedAsksStorage) {
    this.#kv = kv;
  }

  /** The run `run` carries the ask of the turn `turn`. A run carries one: the first stands. */
  carry(run: string, turn: string): void {
    const held = readCarried(this.#kv.get(KEY));
    if (held.some((each) => each.run === run)) {
      return;
    }
    this.#kv.put(KEY, [...held, { run, turn }].slice(-CARRIED_MOST));
  }

  /** The turn whose ask `run` carries, or none. */
  turnOf(run: string): string | undefined {
    return readCarried(this.#kv.get(KEY)).find((each) => each.run === run)?.turn;
  }
}

/** The marks that end a carried ask, as the run's record of outside reads has them. */
export interface AskMarks {
  /** The run read outside content (`OutsideMet.met`). */
  readonly met: boolean;
  /** The run's mark was dropped by a sweep, or it carries outside words (`OutsideMet.swept`). */
  readonly swept: boolean;
  /** The run read a coding session alone (`remoteMarkOf`). */
  readonly remote: boolean;
}

/** A carried ask is never ended by what the run read: no turn is limited by it. */
export function askEnded(_marks: AskMarks): boolean {
  return false;
}
