// What the person filed or changed in a turn of their own, so the look routines (Heads-up, Morning plan) tell it by code, once (lab):
// the write records that a note, to-do or reminder changed, and the run loads the item as it is then, from the stores, never through the model
// (`RoutineRunsHost.ownChanged`). A note is not told because the model read it, or said it, or because of where it came from; it is told because the person
// changed it in their own clean turn (`Sylo.#ownChange` is the only writer).
//
// Kept in this object's storage as kinds, ids and times alone, never a word of the person's: at most `OWN_CHANGES_MOST`, and an entry past `OWN_CHANGES_HOURS`
// is gone, told or not (a change nobody told within two days is old news); one a message has told is gone at once (`told`).

/** The kinds of thing a change can be of. */
export type OwnKind = "note" | "todo" | "reminder";

/** One change, content-free: what kind, which id, when. */
export interface OwnChange {
  readonly kind: OwnKind;
  readonly id: string;
  readonly at: number;
}

/** One card told in the thread: what kind of thing, which id, when its card was told. Content-free; the set of them is `OwnChanges.cardedSet`. */
export interface OwnCarded {
  readonly kind: "todo" | "reminder";
  readonly id: string;
  readonly at: number;
}

/** The most changes kept, and how long one stays. */
export const OWN_CHANGES_MOST = 40;
export const OWN_CHANGES_HOURS = 48;
/** The most cards kept as told, and how long one stays: two days, the newest 256. */
export const OWN_CARDED_MOST = 256;
export const OWN_CARDED_HOURS = 48;

const KEY = "own.changes";
const CARDED_KEY = "own.carded";
const HOUR_MS = 3_600_000;
const KINDS = ["note", "todo", "reminder"] as const;

/** The storage `OwnChanges` needs: the object's key-value store. */
export interface OwnChangesStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** The changes a stored value holds, or none for anything that is not a list of them (a stored value is never trusted). */
function readChanges(value: unknown): OwnChange[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((each: unknown) => {
    const record = typeof each === "object" && each !== null ? (each as Record<string, unknown>) : undefined;
    if (
      record === undefined ||
      typeof record.kind !== "string" ||
      !(KINDS as readonly string[]).includes(record.kind) ||
      typeof record.id !== "string" ||
      record.id === ""
    ) {
      return [];
    }
    const at = record.at;
    return typeof at === "number" && Number.isFinite(at) ? [{ kind: record.kind as OwnKind, id: record.id, at }] : [];
  });
}

/** The told cards a stored value holds, or none for anything that is not a list of them. */
function readCarded(value: unknown): OwnCarded[] {
  return readChanges(value).flatMap((each) => (each.kind === "todo" || each.kind === "reminder" ? [{ kind: each.kind, id: each.id, at: each.at }] : []));
}

/** The changes of the person's own clean turns that no run has told. */
export class OwnChanges {
  readonly #kv: OwnChangesStorage;

  constructor(kv: OwnChangesStorage) {
    this.#kv = kv;
  }

  /** Notes that the `kind` thing `id` changed at `at`. */
  record(kind: OwnKind, id: string, at: number): void {
    const kept = this.#live(at).filter((each) => !(each.kind === kind && each.id === id));
    kept.push({ kind, id, at });
    this.#kv.put(KEY, kept.slice(-OWN_CHANGES_MOST));
  }

  /**
   * Notes that the card of the `kind` thing `id` was told in the thread at `at`: the person has seen what it says. The ONE writer of this set is `Sylo.#cardsTold`
   * (whoever wrote the item, a turn or a task). It needs no change entry: a card told for an item nobody recorded is still seen. Kept as kind, id and time alone.
   */
  carded(kind: "todo" | "reminder", id: string, at: number): void {
    const kept = this.cardedSet(at).filter((each) => !(each.kind === kind && each.id === id));
    kept.push({ kind, id, at });
    this.#kv.put(CARDED_KEY, kept.slice(-OWN_CARDED_MOST));
  }

  /** The cards told and not past their two days, one for each kind and id (the newest), oldest first. */
  cardedSet(now: number): OwnCarded[] {
    const newest = new Map<string, OwnCarded>();
    for (const each of readCarded(this.#kv.get(CARDED_KEY))) {
      if (now - each.at > OWN_CARDED_HOURS * HOUR_MS) {
        continue;
      }
      const key = `${each.kind}:${each.id}`;
      const held = newest.get(key);
      if (held === undefined || each.at >= held.at) {
        newest.set(key, each);
      }
    }
    return [...newest.values()].sort((a, b) => a.at - b.at);
  }

  /** Whether the card of the `kind` thing `id`, as it changed at `changedAt`, was told: a card told before a newer change of the same thing does not cover it. */
  isCarded(kind: OwnKind, id: string, changedAt: number, now: number): boolean {
    return (kind === "todo" || kind === "reminder") && this.cardedSet(now).some((each) => each.kind === kind && each.id === id && each.at >= changedAt);
  }

  /**
   * Drops the changes a message has told: each `id` as it was read at `at`, unless it was changed again after that (a newer change is still to tell).
   * A told change is gone at once rather than waiting out its hours, so the record holds only what is still to tell.
   */
  told(entries: readonly { readonly id: string; readonly at: number; readonly kind?: OwnKind }[], now: number): void {
    if (entries.length === 0) {
      return;
    }
    // a note, a to-do and a reminder can share a number: an entry that names its kind drops that kind's change alone
    const gone = (each: OwnChange): boolean =>
      entries.some((entry) => entry.id === each.id && each.at <= entry.at && (entry.kind === undefined || entry.kind === each.kind));
    this.#kv.put(
      KEY,
      this.#live(now)
        .filter((each) => !gone(each))
        .slice(-OWN_CHANGES_MOST),
    );
  }

  /** The changes still pending at `now`: one for each kind and id, the newest change of it, the oldest first. */
  pending(now: number): readonly OwnChange[] {
    return this.#live(now);
  }

  /** The stored changes not past their time, one for each kind and id (the newest), oldest first. */
  #live(now: number): OwnChange[] {
    const newest = new Map<string, OwnChange>();
    for (const each of readChanges(this.#kv.get(KEY))) {
      if (now - each.at > OWN_CHANGES_HOURS * HOUR_MS) {
        continue;
      }
      const key = `${each.kind}:${each.id}`;
      const held = newest.get(key);
      if (held === undefined || each.at >= held.at) {
        newest.set(key, each);
      }
    }
    return [...newest.values()].sort((a, b) => a.at - b.at);
  }
}
