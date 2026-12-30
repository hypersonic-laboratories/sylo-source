// The account's own talk secrets as this device's crypto core holds them, open for as long as the chats are in use (the crypto objects spec, rules 373 and
// 374): each of the vault's `talk` records, old ones too, since an old card's set is opened by that card's record alone. Shared by every chat.
import type { StoredItem } from "../vault/records.ts";
import type { OpenTalk } from "./key-ring.ts";

/** A record's secrets, which leave the core's memory with `drop`. */
export interface HeldTalk extends OpenTalk {
  drop(): void;
}

export interface TalkSecretsInput {
  /** The vault's live `talk` records; it throws when they can't be read. */
  readonly records: () => Promise<readonly StoredItem[]>;
  /** Opens a record in the core; undefined for one that doesn't open here. */
  readonly openTalk: (record: StoredItem) => Promise<HeldTalk | undefined>;
}

export class TalkSecrets {
  readonly #input: TalkSecretsInput;
  /** By their records' ids. A record written anew holds the same secrets, sealed under a newer epoch, so one that is open stays. */
  readonly #held = new Map<string, HeldTalk>();
  #reading: Promise<boolean> | undefined;
  #isClosed: boolean = false;

  constructor(input: TalkSecretsInput) {
    this.#input = input;
  }

  /** The secrets open now. */
  get open(): readonly OpenTalk[] {
    return [...this.#held.values()];
  }

  /** Reads the records and opens those that aren't open yet; false when they couldn't be read. Everyone who waits shares one read. */
  read(): Promise<boolean> {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  close(): void {
    this.#isClosed = true;
    for (const talk of this.#held.values()) {
      talk.drop();
    }
    this.#held.clear();
  }

  async #read(): Promise<boolean> {
    let records: readonly StoredItem[];
    try {
      records = await this.#input.records();
    } catch {
      return false;
    }
    if (this.#isClosed) {
      return false;
    }
    for (const record of records.filter(({ id }) => !this.#held.has(id))) {
      const talk = await this.#input.openTalk(record);
      if (this.#isClosed) {
        // closed while the core opened it: the secrets leave the core's memory at once, as those held did
        talk?.drop();
        return false;
      }
      if (talk !== undefined && !this.#held.has(record.id)) {
        this.#held.set(record.id, talk);
      } else {
        talk?.drop();
      }
    }
    return true;
  }
}
