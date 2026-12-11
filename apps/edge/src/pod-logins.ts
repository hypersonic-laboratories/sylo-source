// The copies of "On its own" logins your Sylo keeps (client protocol rules 1091 and 1092; crypto objects spec, rules 299 to 301). One table in the object's storage holds, for
// each login, the vault record's id, the version the copy was made from, the `logins` epoch it is sealed to, the registrable domains it is filed under and the sealed copy itself.
// Every column but `sealed` is content-free; `sealed` is the bytes a full device put, kept byte for byte and opened only inside `SyloKeys.sealPodFill`, so nothing here ever
// holds a username, a password or an origin in the clear. The domains are the only thing about a site the object learns (spec: decision to confirm 6).
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { PodLoginPutFrame, PodLoginsFrame } from "@sylo/protocol/client/frames";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS pod_logins (
    item TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    epoch INTEGER NOT NULL,
    domains TEXT NOT NULL,
    sealed BLOB NOT NULL,
    made INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID
`;
// The day's count of logins made, by UTC day: how many a Sylo makes in a day is capped (`POD_MAKES_PER_DAY`).
const MAKES_SCHEMA = "CREATE TABLE IF NOT EXISTS pod_makes (day TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID";

/** What a put came to. */
export type PodPut = "kept" | "stale_item" | "too_many";
/** What a drop came to: the copy taken away, none kept, or a copy your Sylo made that no device has put yet, which a drop never takes (client protocol, rule 1167). */
export type PodDrop = "dropped" | "absent" | "made_kept";
/** The most copies kept: what the `pod_logins` frame lists (client protocol, rule 1091). */
const MOST_KEPT = 256;

/** One stored copy as the answer needs it: ids and numbers, and the sealed bytes. */
export interface StoredPodLogin {
  readonly item: string;
  readonly version: number;
  readonly epoch: number;
  readonly sealed: Uint8Array;
  /** Made by your Sylo for a sign-up, and no device has put a copy of the item yet. */
  readonly made: boolean;
}

/** A login your Sylo made, as it files it: the item and the numbers the core gave, the registrable domains it is filed under, and the seal. */
export interface MadePodLogin {
  readonly item: string;
  readonly version: 1;
  readonly epoch: number;
  readonly domains: readonly string[];
  readonly sealed: Uint8Array;
}

interface Row {
  readonly item: string;
  readonly version: number;
  readonly epoch: number;
  readonly domains: string;
}

export class PodLogins {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
    this.#sql.exec(SCHEMA);
    // A table made before copies could be made by your Sylo has no `made` column.
    if (
      !this.#sql
        .exec("PRAGMA table_info(pod_logins)")
        .toArray()
        .some((column) => column.name === "made")
    ) {
      this.#sql.exec("ALTER TABLE pod_logins ADD COLUMN made INTEGER NOT NULL DEFAULT 0");
    }
    this.#sql.exec(MAKES_SCHEMA);
  }

  /** What is kept, ids and numbers, newest version first and ties by item id: the order the pod picks in. */
  list(): readonly { readonly item: string; readonly version: number; readonly epoch: number; readonly made?: true }[] {
    return this.#sql
      .exec("SELECT item, version, epoch, made FROM pod_logins ORDER BY version DESC, item ASC")
      .toArray()
      .map((row) => ({
        item: String(row.item),
        version: Number(row.version),
        epoch: Number(row.epoch),
        ...(Number(row.made) === 1 ? { made: true as const } : {}),
      }));
  }

  /**
   * The frame that tells a device what is kept (client protocol, rules 1091 and 1165). `makes` says the mode makes logins on a sign-up, and a made entry says `made`; a connection
   * that did not say `pod_made` is told neither (`CAP_LOWERINGS`).
   */
  frame(on: boolean, options: { readonly refused?: PodLoginsFrame["refused"]; readonly makes?: boolean } = {}): PodLoginsFrame {
    const logins = on ? this.list() : [];
    return {
      type: "pod_logins",
      on,
      ...(on && options.makes === true ? { makes: true as const } : {}),
      logins: [...logins],
      ...(options.refused === undefined ? {} : { refused: options.refused }),
    };
  }

  /** Whether any copy is kept. */
  any(): boolean {
    return this.#sql.exec("SELECT 1 FROM pod_logins LIMIT 1").toArray().length > 0;
  }

  /**
   * Keeps a device's copy, replacing the one kept for the item. Refused below the version kept (`stale_item`): a device that lost a drop, or an older one, cannot put an
   * older login back; and for an item not yet kept once 256 are, `too_many`. Writes the `sealed` bytes it was given and nothing derived from them.
   */
  put(frame: PodLoginPutFrame): PodPut {
    const sealed = decodeBase64url(frame.sealed);
    if (sealed === undefined) {
      return "stale_item";
    }
    const kept = this.#sql.exec("SELECT version FROM pod_logins WHERE item = ?", frame.item).toArray()[0];
    if (kept !== undefined && Number(kept.version) > frame.version) {
      return "stale_item";
    }
    if (kept === undefined && this.#count() >= MOST_KEPT) {
      return "too_many";
    }
    // A device's own copy of an item replaces the one your Sylo made, whatever its version: the Vault has it now.
    this.#sql.exec(
      "INSERT OR REPLACE INTO pod_logins (item, version, epoch, domains, sealed, made) VALUES (?, ?, ?, ?, ?, 0)",
      frame.item,
      frame.version,
      frame.epoch,
      JSON.stringify(frame.domains),
      sealed.buffer.slice(sealed.byteOffset, sealed.byteOffset + sealed.byteLength),
    );
    return "kept";
  }

  #count(): number {
    return Number(this.#sql.exec("SELECT COUNT(*) AS n FROM pod_logins").toArray()[0]?.n ?? 0);
  }

  /**
   * Keeps the login your Sylo made for a sign-up, with `made` set (client protocol, rule 1165). `too_many` past the 256 it lists; the copy is the core's seal, kept byte for byte.
   * Only what `make` returns is kept here.
   */
  keepMade(made: MadePodLogin): "kept" | "too_many" {
    if (this.#count() >= MOST_KEPT) {
      return "too_many";
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO pod_logins (item, version, epoch, domains, sealed, made) VALUES (?, ?, ?, ?, ?, 1)",
      made.item,
      made.version,
      made.epoch,
      JSON.stringify(made.domains),
      made.sealed.buffer.slice(made.sealed.byteOffset, made.sealed.byteOffset + made.sealed.byteLength),
    );
    return "kept";
  }

  /** Takes the copy of an item away, whatever its version, unless it is a login your Sylo made that no device has put yet: that stays until a put of the item replaces it. */
  drop(item: string): PodDrop {
    const kept = this.#sql.exec("SELECT made FROM pod_logins WHERE item = ?", item).toArray()[0];
    if (kept === undefined) {
      return "absent";
    }
    if (Number(kept.made) === 1) {
      return "made_kept";
    }
    this.#sql.exec("DELETE FROM pod_logins WHERE item = ?", item);
    return "dropped";
  }

  /** The made copy of an item for a device that asks for it (client protocol, rule 1166): none for an item that is not kept or was put by a device. */
  madeCopy(item: string): { readonly item: string; readonly version: number; readonly sealed: Uint8Array } | undefined {
    const stored = this.stored(item);
    return stored?.made === true ? { item: stored.item, version: stored.version, sealed: stored.sealed } : undefined;
  }

  /** How many logins were made on the UTC day `day` (`YYYY-MM-DD`). */
  makesOn(day: string): number {
    return Number(this.#sql.exec("SELECT n FROM pod_makes WHERE day = ?", day).toArray()[0]?.n ?? 0);
  }

  /** Counts one login made on `day`; the days before it are forgotten. */
  countMake(day: string): void {
    this.#sql.exec("INSERT INTO pod_makes (day, n) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1", day);
    this.#sql.exec("DELETE FROM pod_makes WHERE day < ?", day);
  }

  /** Every copy gone: the account's purge. */
  clear(): void {
    this.#sql.exec("DELETE FROM pod_logins");
    this.#sql.exec("DELETE FROM pod_makes");
  }

  /** The copies filed under the registrable domain `domain`, in the order the pod picks in: newest version first, ties by item id. The sealed bytes are read for the one chosen alone. */
  candidates(domain: string): readonly { readonly item: string; readonly version: number; readonly epoch: number }[] {
    const rows = this.#sql.exec("SELECT item, version, epoch, domains FROM pod_logins ORDER BY version DESC, item ASC").toArray() as unknown as Row[];
    return rows
      .filter((row) => domainsOf(row.domains).includes(domain))
      .map((row) => ({ item: String(row.item), version: Number(row.version), epoch: Number(row.epoch) }));
  }

  /** Whether your Sylo made a login for the registrable domain `domain` that no device has put yet (a `made` row filed under it). */
  hasMade(domain: string): boolean {
    const rows = this.#sql.exec("SELECT domains FROM pod_logins WHERE made = 1").toArray() as unknown as Row[];
    return rows.some((row) => domainsOf(row.domains).includes(domain));
  }

  /** The sealed copy of an item, for one fill. */
  stored(item: string): StoredPodLogin | undefined {
    const row = this.#sql.exec("SELECT item, version, epoch, sealed, made FROM pod_logins WHERE item = ?", item).toArray()[0];
    if (row === undefined || !(row.sealed instanceof ArrayBuffer)) {
      return undefined;
    }
    return { item: String(row.item), version: Number(row.version), epoch: Number(row.epoch), sealed: new Uint8Array(row.sealed), made: Number(row.made) === 1 };
  }
}

function domainsOf(text: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((each): each is string => typeof each === "string") : [];
  } catch {
    return [];
  }
}
