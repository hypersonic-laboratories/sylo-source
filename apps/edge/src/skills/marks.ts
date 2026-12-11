// The skill a turn or run read, kept beside the object the moment it is read: a turn or run that comes back after a restart, even one cut off between a
// `skill read` and the end of its step, is held to the same skill by the same body (the commands spec, rule 184). Ids only, one kv key each, ended with
// the work; the header in a command's result is no way to find a skill again, since a page or a mail can print one.
const PREFIX = "skills.followed:";

export interface FollowedStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
}

/** A skill by its id and the hash of the body that was read. */
export interface FollowedRef {
  readonly id: string;
  readonly hash: string;
}

/** What a mark that can't be read stands for: no skill has this id, so no body is found and the run keeps to the commands every restricted run may. */
const LOST = { id: "unknown-skill", hash: "0000000000000000000000000000000000000000000000000000000000000000" } as const;
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/u;
const HASH = /^[0-9a-f]{64}$/u;

export class FollowedMarks {
  readonly #kv: FollowedStorage;

  constructor(kv: FollowedStorage) {
    this.#kv = kv;
  }

  /**
   * The skill the turn or run `work` read, or undefined where it read none. Something kept that is no skill is a skill that can't be found: the run is
   * held to the commands every restricted run may call and no more, never let go.
   */
  get(work: string): FollowedRef | undefined {
    const kept = this.#kv.get(PREFIX + work);
    if (kept === undefined) {
      return undefined;
    }
    const id: unknown = typeof kept === "object" && kept !== null ? Reflect.get(kept, "id") : undefined;
    const hash: unknown = typeof kept === "object" && kept !== null ? Reflect.get(kept, "hash") : undefined;
    return typeof id === "string" && typeof hash === "string" && ID.test(id) && HASH.test(hash) ? { id, hash } : LOST;
  }

  put(work: string, followed: FollowedRef): void {
    this.#kv.put(PREFIX + work, { id: followed.id, hash: followed.hash });
  }

  /** `work` ended. */
  end(work: string): void {
    this.#kv.delete(PREFIX + work);
  }
}
