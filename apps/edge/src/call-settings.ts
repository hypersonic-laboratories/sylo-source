// The person's call settings on your Sylo's side (client protocol, rules 714 and 715): one record, sealed to `core`, the same on every device.
// A full device sets them whole with `call_settings_set` at the version it read; your Sylo checks them against the spec's limits again (the
// codec read them already), keeps them at the next version, tells every connection, and copies the record to the backend. The calls desk reads
// them each time it proposes a call: a call keeps the settings it was proposed with, which its approval card shows.
//
// Storage holds the record sealed, and beside it in the clear only its version, when it was set, and `autoDelete` (0, 30, 90 or 365): the
// alarm deletes kept calls by age while no device has given keys, which deleting needs none of. The person's callback number and the numbers
// they allow (rules 919 to 921) are in the sealed record alone. Logs hold the version, codes, which of the settings are on and how many numbers
// the list holds, never a number, a label or a word of the voicemail.

import {
  type AllowedLine,
  type CallSettings,
  type CallSettingsFrame,
  type CallSettingsResultFrame,
  type CallSettingsSetFrame,
  callSettingsSchema,
  DEFAULT_CALL_SETTINGS,
  settingsFromMinor,
  voiceFromMinor,
} from "@sylo/protocol/client/call";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import type { RecordContext, RecordCopies } from "./sealed-store.ts";
import type { SyloKeys } from "./sylo-keys.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS call_settings (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    version INTEGER NOT NULL,
    at INTEGER NOT NULL,
    auto_delete INTEGER NOT NULL DEFAULT 0,
    sealed BLOB NOT NULL
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const CALL_SETTINGS_TABLES = ["call_settings"] as const;

/** How many `call_settings_set` a person may send in any 60 seconds (rule 715). */
const SETS_PER_MINUTE = 30;
/** The record's id at the backend: one a person, so a fixed word, never content. */
const RECORD_ID = "call-settings";

export type CallSettingsKeys = Pick<SyloKeys, "holds" | "seal" | "open">;

export interface CallSettingsHost {
  readonly storage: DurableObjectStorage;
  readonly keys: CallSettingsKeys;
  readonly log?: Log;
  /** Where the record's copy goes to the backend; none where this Sylo keeps no backend copies. */
  readonly copies?: RecordCopies;
  now(): number;
  /** Whether the person's own voice is ready for a call to speak in (rule 717): `voice` `own` needs it. */
  voiceReady(): boolean;
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** The devices are asked for a session: a set came while no keys were held. */
  rekey(): void;
  /** The outbox has a copy to send. */
  sent(): void;
}

/** The settings as kept, or why they can't be read now. */
export type ReadSettings =
  | { readonly state: "set"; readonly version: number; readonly at: number; readonly settings: CallSettings }
  | { readonly state: "default" }
  | { readonly state: "unavailable"; readonly version: number };

function context(version: number): RecordContext {
  return { use: "record", scope: "core", kind: "call-settings", id: RECORD_ID, version };
}

export class CallSettingsDesk {
  readonly #host: CallSettingsHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  #sets: number[] = [];

  constructor(host: CallSettingsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
  }

  /** The settings as kept: the defaults until a device sets any, or unavailable while the keys that open them aren't held. */
  read(): ReadSettings {
    const row = this.#sql.exec("SELECT version, at, sealed FROM call_settings WHERE slot = 1").toArray()[0];
    if (row === undefined) {
      return { state: "default" };
    }
    const version = Number(row.version);
    if (!this.#host.keys.holds("core") || !(row.sealed instanceof ArrayBuffer)) {
      return { state: "unavailable", version };
    }
    try {
      const opened = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(version), new Uint8Array(row.sealed))));
      const parsed = callSettingsSchema.safeParse(opened);
      return parsed.success ? { state: "set", version, at: Number(row.at), settings: parsed.data } : { state: "unavailable", version };
    } catch {
      return { state: "unavailable", version };
    }
  }

  /** The settings a call is proposed with now: as kept, or the defaults when there are none or they can't be read (rule 714). */
  current(): CallSettings {
    const read = this.read();
    return read.state === "set" ? read.settings : DEFAULT_CALL_SETTINGS;
  }

  /** How many days kept calls are kept (rule 714's `autoDelete`), read without keys; 0 to keep them until the person deletes them. */
  autoDelete(): number {
    const row = this.#sql.exec("SELECT auto_delete FROM call_settings WHERE slot = 1").toArray()[0];
    return row === undefined ? DEFAULT_CALL_SETTINGS.autoDelete : Number(row.auto_delete);
  }

  /** The `call_settings` frame (rule 714), for the sync and each change. */
  frame(): CallSettingsFrame {
    const read = this.read();
    switch (read.state) {
      case "default":
        return { type: "call_settings", version: 0, settings: DEFAULT_CALL_SETTINGS };
      case "unavailable":
        return { type: "call_settings", version: read.version, unavailable: true };
      case "set":
        return { type: "call_settings", version: read.version, at: read.at, settings: read.settings };
    }
  }

  /**
   * A device's `call_settings_set` (rule 715), answered on the sender's connection in the spec's order of codes. From a connection of `minor`
   * below 100, the first voice of the kept voice's family stands for the kept voice, which that connection was told as it (rule 714); below 103
   * the settings carry the list the server keeps, which that connection was never told, so a change made there never drops it (rule 920).
   */
  async set(socket: WebSocket, sent: CallSettingsSetFrame, minor: number): Promise<void> {
    const answer = (code?: CallSettingsResultFrame["code"]): void => {
      this.#host.sendTo(socket, {
        type: "call_settings_result",
        opId: sent.opId,
        ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }),
      });
      if (code !== undefined) {
        this.#log("call.settings", { outcome: "refused", code });
      }
    };
    if (!this.#host.keys.holds("core")) {
      this.#host.rekey();
      answer("no_keys");
      return;
    }
    const now = this.#host.now();
    this.#sets = [...this.#sets.filter((at) => at > now - 60_000), now];
    if (this.#sets.length > SETS_PER_MINUTE) {
      answer("busy");
      return;
    }
    const read = this.read();
    const keptSettings = read.state === "set" ? read.settings : DEFAULT_CALL_SETTINGS;
    const withList = settingsFromMinor(sent.settings, keptSettings, minor);
    const frame = { ...sent, settings: { ...withList, voice: voiceFromMinor(sent.settings.voice, keptSettings.voice, minor) } };
    const version = read.state === "default" ? 0 : read.version;
    if (frame.version !== version) {
      this.#host.sendTo(socket, this.frame());
      answer("changed");
      return;
    }
    if (read.state === "set" && sameSettings(read.settings, frame.settings)) {
      answer();
      return;
    }
    if (frame.settings.voice === "own" && !this.#host.voiceReady()) {
      answer("no_voice");
      return;
    }
    // The codec checked the frame; the record is checked again here, so nothing past the spec's limits is ever kept.
    const checked = callSettingsSchema.safeParse(frame.settings);
    if (!checked.success) {
      answer("refused");
      return;
    }
    this.#keep(version + 1, now, checked.data);
    this.#log("call.settings", {
      outcome: "kept",
      version: version + 1,
      voicemail: checked.data.voicemail,
      share: checked.data.shareCallback,
      record: checked.data.record,
      auto_delete: checked.data.autoDelete,
      allowed: checked.data.allowed?.length ?? 0,
    });
    this.#host.broadcast(this.frame());
    answer();
  }

  #keep(version: number, at: number, settings: CallSettings): void {
    const ctx = context(version);
    const sealed = this.#host.keys.seal(ctx, new TextEncoder().encode(JSON.stringify(settings)));
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        `INSERT INTO call_settings (slot, version, at, auto_delete, sealed) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT (slot) DO UPDATE SET version = excluded.version, at = excluded.at, auto_delete = excluded.auto_delete, sealed = excluded.sealed`,
        version,
        at,
        settings.autoDelete,
        sealed.slice().buffer,
      );
      this.#host.copies?.put(ctx, sealed);
    });
    this.#host.sent();
  }

  /** The account's purge or a wipe: the settings go. */
  forget(): void {
    this.#sql.exec("DELETE FROM call_settings");
  }
}

/** Whether two settings records say the same, member for member, the numbers the person allows entry for entry in order. */
function sameSettings(a: CallSettings, b: CallSettings): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof CallSettings>;
  return [...keys].every((key) => (key === "allowed" ? sameAllowed(a.allowed ?? [], b.allowed ?? []) : a[key] === b[key]));
}

function sameAllowed(a: readonly AllowedLine[], b: readonly AllowedLine[]): boolean {
  return (
    a.length === b.length && a.every((line, index) => line.number === b[index]?.number && line.label === b[index]?.label && line.agreed === b[index]?.agreed)
  );
}
