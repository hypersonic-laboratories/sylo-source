// The two custom record kinds, sealed and kept (the connectors spec, rules 119 and 120): the same envelope, version and compare-and-set the connection
// records go through (rule 12), in their own table because their kinds differ and a device that cannot read a kind must not choke on it.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  CUSTOM_KIND,
  CUSTOM_SCOPE,
  CUSTOM_TOOLS_KIND,
  type CustomRecord,
  type CustomToolsRecord,
  decodeCustomRecord,
  decodeCustomToolsRecord,
} from "@sylo/protocol/connectors/custom-record";
import type { LogEvent } from "../../log.ts";
import { type FlowContext, type RecordContext, SealedStoreUnavailable } from "../../sealed-store.ts";
import type { RecordAnswer, SyloBackend } from "../../sylo-backend.ts";
import type { LiveIntent, SyloKeys } from "../../sylo-keys.ts";
import type { CustomStore, HeldCustom } from "./store.ts";

const MAX_PAGES = 8;
const encoder = new TextEncoder();
const LISTED = "custom.listed";

export interface RecordsHost {
  readonly store: CustomStore;
  readonly keys: SyloKeys;
  readonly backend: SyloBackend | undefined;
  readonly register: (intent: LiveIntent) => Promise<boolean>;
  readonly kv: DurableObjectStorage["kv"];
  readonly log: (event: LogEvent, fields: Record<string, number | string | boolean | undefined>) => void;
}

export type Opened = { readonly kind: "custom"; readonly record: CustomRecord } | { readonly kind: "custom_tools"; readonly record: CustomToolsRecord };

// The scope and kind are written as literals the export's record map reads from this source.
const context = (kind: HeldCustom["kind"], id: string, version: number): RecordContext => ({
  use: "record",
  scope: "connectors",
  kind: kind === "custom" ? "custom" : "custom_tools",
  id,
  version,
});

export const proposalContext = (id: string): FlowContext => ({ use: "connect-flow", scope: "connectors", nonce: `proposal.${id}`, part: "verifier" });

export class CustomRecords {
  readonly #host: RecordsHost;
  #writing: Promise<unknown> = Promise.resolve();

  constructor(host: RecordsHost) {
    this.#host = host;
  }

  #open(held: HeldCustom): Opened | undefined {
    if (held.envelope === undefined) {
      return undefined;
    }
    try {
      const text = new TextDecoder().decode(this.#host.keys.open(context(held.kind, held.id, held.version), held.envelope));
      if (held.kind === "custom") {
        const decoded = decodeCustomRecord(text, held.id);
        return decoded.ok ? { kind: "custom", record: decoded.record } : undefined;
      }
      const decoded = decodeCustomToolsRecord(text);
      return decoded.ok ? { kind: "custom_tools", record: decoded.record } : undefined;
    } catch {
      this.#host.log("custom.unread", {});
      return undefined;
    }
  }

  /** Every `custom` record held, opened; one that does not open is left out. */
  connections(): CustomRecord[] {
    return this.#host.store.records("custom").flatMap((held) => {
      const opened = this.#open(held);
      return opened?.kind === "custom" ? [opened.record] : [];
    });
  }

  /** Every `custom_tools` snapshot held, with the id it is kept under. */
  snapshots(): { readonly id: string; readonly record: CustomToolsRecord }[] {
    return this.#host.store.records("custom_tools").flatMap((held) => {
      const opened = this.#open(held);
      return opened?.kind === "custom_tools" ? [{ id: held.id, record: opened.record }] : [];
    });
  }

  has(id: string): boolean {
    return this.#host.store.record("custom", id)?.envelope !== undefined;
  }

  /** Reads the backend's two kinds into this object's table once, so a restart or a second device's connection is seen. */
  async list(intent: LiveIntent): Promise<void> {
    if (this.#host.kv.get(LISTED) === true || this.#host.backend === undefined || !(await this.#host.register(intent))) {
      return;
    }
    for (const kind of [CUSTOM_KIND, CUSTOM_TOOLS_KIND] as const) {
      let after: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const answer = await this.#host.backend.listRecords(intent, CUSTOM_SCOPE, kind, after);
        if (!answer.ok) {
          return;
        }
        for (const found of answer.body.records) {
          this.#adopt(kind, found);
        }
        after = answer.body.next;
        if (after === undefined) {
          break;
        }
      }
    }
    this.#host.kv.put(LISTED, true);
  }

  #adopt(kind: HeldCustom["kind"], found: RecordAnswer): void {
    const envelope = found.envelope === undefined ? undefined : decodeBase64url(found.envelope);
    const held = this.#host.store.record(kind, found.id);
    if (envelope === undefined || envelope.length === 0 || (held !== undefined && (held.pending || held.version >= found.version))) {
      return;
    }
    this.#host.store.keep(found.id, kind, found.version, envelope, false);
  }

  /** Seals `payload` at the version after the newest and sends it; serialised, so two writes never take one version. */
  put(kind: HeldCustom["kind"], id: string, payload: CustomRecord | CustomToolsRecord, intent: LiveIntent): Promise<void> {
    return this.#serially(async () => {
      const held = this.#host.store.record(kind, id);
      const version = held === undefined ? (await this.#backendVersion(kind, id, intent)) + 1 : nextVersion(held);
      const envelope = this.#host.keys.seal(context(kind, id, version), encoder.encode(JSON.stringify(payload)));
      this.#host.store.keep(id, kind, version, envelope, true);
      await this.#flush(kind, id, intent);
    });
  }

  /** Marks the record deleted here and at the backend. */
  remove(kind: HeldCustom["kind"], id: string, intent: LiveIntent): Promise<void> {
    return this.#serially(async () => {
      const held = this.#host.store.record(kind, id);
      if (held === undefined) {
        return;
      }
      this.#host.store.keep(id, held.kind, nextVersion(held), undefined, true);
      await this.#flush(kind, id, intent);
    });
  }

  /** Sends what the backend has not taken, for a sub-intent that comes later. */
  async resume(intent: LiveIntent): Promise<void> {
    for (const held of this.#host.store.records()) {
      if (held.pending) {
        await this.#serially(() => this.#flush(held.kind, held.id, intent));
      }
    }
  }

  async #backendVersion(kind: string, id: string, intent: LiveIntent): Promise<number> {
    const backend = this.#host.backend;
    if (backend === undefined || !(await this.#host.register(intent))) {
      return 0;
    }
    const answer = await backend.getRecord(intent, CUSTOM_SCOPE, kind, id);
    return answer.ok ? answer.body.version : 0;
  }

  async #flush(kind: HeldCustom["kind"], id: string, intent: LiveIntent): Promise<void> {
    const backend = this.#host.backend;
    for (let attempt = 0; attempt < 3; attempt++) {
      const held = this.#host.store.record(kind, id);
      if (held === undefined || !held.pending || backend === undefined || !(await this.#host.register(intent))) {
        return;
      }
      const address = { scope: CUSTOM_SCOPE, kind: held.kind, id, version: held.version };
      const change = held.envelope === undefined ? { op: "delete", ...address } : { op: "put", ...address, envelope: encodeBase64url(held.envelope) };
      const answer = await backend.changeset(
        intent,
        encoder.encode(JSON.stringify({ id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))), changes: [change] })),
      );
      if (answer.ok) {
        this.#host.store.sent(kind, id, held.version);
        return;
      }
      if (answer.code !== "version_conflict") {
        this.#host.log("custom.held", { code: answer.code });
        return;
      }
      // Ours goes again on top of the backend's newest: the only writer of a record is the one object that holds it.
      const newest = answer.conflicts?.[0]?.version ?? (await this.#backendVersion(held.kind, id, intent));
      const open = held.envelope === undefined ? undefined : this.#open(held);
      const next = Math.max(newest, held.version) + 1;
      this.#host.store.keep(
        id,
        held.kind,
        next,
        open === undefined ? undefined : this.#host.keys.seal(context(held.kind, id, next), encoder.encode(JSON.stringify(open.record))),
        true,
      );
    }
  }

  /** Seals text to the current epoch of `connectors` with the public key, so a person's typed address waits for the tap without a key open (rule 14's way). */
  seal(ctx: FlowContext, text: string): Uint8Array | undefined {
    try {
      return this.#host.keys.sealToWait(ctx, encoder.encode(text));
    } catch (error) {
      if (error instanceof SealedStoreUnavailable) {
        return undefined;
      }
      throw error;
    }
  }

  /** What was sealed with `seal`, opened under the live sub-intent: sealed again, authenticated, inside the core, then opened. */
  openSealed(envelope: Uint8Array, ctx: FlowContext): string | undefined {
    const resealed = this.#host.keys.sealWaiting(ctx, envelope);
    if (!resealed.ok) {
      return undefined;
    }
    try {
      return new TextDecoder().decode(this.#host.keys.open(ctx, resealed.envelope));
    } catch {
      return undefined;
    }
  }

  #serially<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#writing.then(task, task);
    this.#writing = run.catch(() => undefined);
    return run;
  }
}

/** A version the backend has not taken is replaced in place; one it has is followed by the next. */
function nextVersion(held: HeldCustom): number {
  return held.pending ? held.version : held.version + 1;
}
