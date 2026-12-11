// The tests' world for a Hub app's saved items (`sealed-app-kv.test.ts`, `hub-apps/kv.test.ts`): a real sealed store in a real Durable Object's storage, a sealer that
// scrambles with a key of its own so a marker planted in a value is not found in what is stored, and a way to read every byte the object keeps.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { SealedAppKv } from "./sealed-app-kv.ts";
import { SealedStore, SealedStoreLocked, type Sealer, type SealingContext } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";

const encoder = new TextEncoder();

/** A sealer for the tests: a header naming the record, then the bytes scrambled by a random key. It opens only the record it sealed for, at its version. */
export class FakeSealer implements Sealer {
  unlocked: boolean = true;
  readonly #key = crypto.getRandomValues(new Uint8Array(37));

  seal(ctx: SealingContext, plaintext: Uint8Array): Uint8Array {
    if (!this.unlocked) {
      throw new SealedStoreLocked();
    }
    const header = encoder.encode(JSON.stringify(ctx));
    const out = new Uint8Array(2 + header.length + plaintext.length);
    out[0] = header.length >> 8;
    out[1] = header.length & 255;
    out.set(header, 2);
    plaintext.forEach((byte, index) => {
      out[2 + header.length + index] = byte ^ (this.#key[index % this.#key.length] ?? 0);
    });
    return out;
  }

  open(ctx: SealingContext, envelope: Uint8Array): Uint8Array {
    if (!this.unlocked) {
      throw new SealedStoreLocked();
    }
    const length = ((envelope[0] ?? 0) << 8) | (envelope[1] ?? 0);
    const header = new TextDecoder().decode(envelope.slice(2, 2 + length));
    if (header !== JSON.stringify(ctx)) {
      throw new Error("not the record this was sealed for");
    }
    return envelope.slice(2 + length).map((byte, index) => byte ^ (this.#key[index % this.#key.length] ?? 0));
  }

  sealToWait(): Uint8Array {
    throw new Error("not in these tests");
  }

  sealWaiting(): never {
    throw new Error("not in these tests");
  }
}

export interface KvWorld {
  readonly storage: DurableObjectStorage;
  readonly store: SealedStore;
  readonly kv: SealedAppKv;
  readonly sealer: FakeSealer;
  /** How many times the store said the outbox has something to send. */
  sent: number;
  /** Every changeset-to-be: the outbox's changes as `op kind vN` with their record ids. */
  outbox(): { readonly op: string; readonly kind: string; readonly record: string; readonly version: number }[];
  /** Every byte this object keeps, as text one can search for a marker: each table's cells (blobs in hex and latin-1) and every key and value of the key-value storage. */
  everything(): Promise<string>;
}

function hexAndLatin1(cell: ArrayBuffer): string[] {
  const bytes = new Uint8Array(cell);
  return [Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""), Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")];
}

function dump(storage: DurableObjectStorage): string {
  const parts: string[] = [];
  const tables = storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray();
  for (const table of tables) {
    parts.push(String(table.name));
    for (const row of storage.sql.exec(`SELECT * FROM "${String(table.name)}"`).toArray()) {
      for (const cell of Object.values(row)) {
        parts.push(...(cell instanceof ArrayBuffer ? hexAndLatin1(cell) : [String(cell)]));
      }
    }
  }
  for (const [key, value] of storage.kv.list()) {
    parts.push(key, JSON.stringify(value));
  }
  return parts.join("\n");
}

/** Runs `use` inside a fresh Durable Object, with a sealed store and the saved items over it. */
export async function inKvWorld(use: (world: KvWorld) => Promise<void>): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const sealer = new FakeSealer();
    const store = new SealedStore(state.storage, sealer);
    const world: KvWorld = {
      storage: state.storage,
      store,
      sealer,
      sent: 0,
      kv: new SealedAppKv({
        storage: state.storage,
        keys: { holds: () => sealer.unlocked, seal: (ctx, plain) => sealer.seal(ctx, plain), open: (ctx, envelope) => sealer.open(ctx, envelope) },
        copies: store.copies,
        sent: () => {
          world.sent += 1;
        },
        log: () => undefined,
      }),
      outbox: () =>
        state.storage.sql
          .exec("SELECT op, kind, record, version FROM outbox ORDER BY id")
          .toArray()
          .map((row) => ({ op: String(row.op), kind: String(row.kind), record: String(row.record), version: Number(row.version) })),
      everything: async () => dump(state.storage),
    };
    await use(world);
  });
}
