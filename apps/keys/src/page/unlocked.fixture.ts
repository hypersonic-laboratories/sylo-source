// A real unlocked vault for the fill engine's tests: a dev device of a real account (the crypto core's own, with a `vault` scope), the sealed records it
// keeps, and a backend that serves them as `list_records` does. The web device's ops (`web_device.*`) share their bodies with the dev device's, so the
// engine's seal, the labels and the rollback check are the core's own; only the handle they are called on is a stand-in until the web ops land.
import { type BundleChain, type DevDevice, type FillKey, type Result, type SeedFillInput, SyloCrypto, type VaultFillInput } from "@sylo/crypto";
import { loadKeyPageModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { SigninFrame } from "@sylo/protocol/client/frames";
import type { ConnectionVault } from "./connection.ts";
import type { FillVault } from "./fill.ts";
import type { FetchLike, RecordsVault } from "./records.ts";

export const NOW = Date.UTC(2026, 9, 21, 12, 0, 0);
export const ORIGIN = "https://login.example.com";
/** Another port of the login's domain: the one origin a login does not take in by itself (rule 181); another host on the same port is its own. */
export const SIBLING = "https://accounts.example.com:8443";
export const TOP = "https://www.example.com";
export const PASSWORD = "correct horse battery staple";
export const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
export const KEY_URI = `otpauth://totp/Example:ana@example.com?secret=${SECRET}&issuer=Example`;
const START = encodeBase64url(new Uint8Array(16).fill(9));

const module = await loadKeyPageModule();

export function ok<T>(outcome: Result<T>): Extract<Result<T>, { ok: true }> {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

export interface Sealed {
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

export type Kind = "login" | "never-fill" | "otp" | "lock";

/** Whether the module under test seals a login with a sign-in method and no password (rule 122); a module built before that does not, and the cases about
 * such a login skip there. CI builds the module from this commit's core, where they run. */
export function sealsMethodLogins(): boolean {
  const vault = new RealVault();
  return vault.dev.sealVaultItem({
    chain: vault.chain,
    id: null,
    version: 1,
    now: NOW,
    contents: { kind: "login", origins: [ORIGIN], username: "a", method: "email" },
  }).ok;
}

export class RealVault {
  readonly crypto = SyloCrypto.instantiate(module, { environment: "staging" });
  readonly dev: DevDevice;
  readonly chain: BundleChain;
  readonly records: Record<Kind, Sealed[]> = { login: [], "never-fill": [], otp: [], lock: [] };
  /** Every value the core handed back to this code, to look for what must never be there. */
  readonly given: unknown[] = [];
  readonly requests: string[] = [];
  readonly seenSaved: Map<string, number>[] = [];
  refreshed = 0;
  /** Opens that fail with this code, once, by record id: a record sealed to an epoch not held yet. */
  readonly failOpen = new Map<string, string>();
  offline: boolean = false;

  constructor() {
    this.dev = this.crypto.createDevDevice();
    const genesis = ok(
      this.dev.genesis({ at: NOW - 86_400_000, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: NOW - 86_400_000 })) }),
    ).head;
    this.chain = ok(this.crypto.openChain({ heads: [genesis], pinned: null })).chain;
  }

  #seal(kind: Kind, sealed: { readonly envelope: Uint8Array; readonly id: string }): Sealed {
    const record = { id: sealed.id, version: 1, envelope: sealed.envelope };
    this.records[kind].push(record);
    return record;
  }

  login(
    origin: string,
    fields: {
      username?: string;
      password?: string | null;
      allow?: "site";
      method?: "email";
      at?: number;
      fills?: "ask" | "own";
      also?: readonly string[];
    } = {},
  ): Sealed {
    const password = fields.password === null ? undefined : (fields.password ?? PASSWORD);
    return this.#seal(
      "login",
      ok(
        this.dev.sealVaultItem({
          chain: this.chain,
          id: null,
          version: 1,
          now: fields.at ?? NOW,
          contents: {
            kind: "login",
            origins: [origin, ...(fields.also ?? [])],
            username: fields.username ?? "ana@example.com",
            ...(password === undefined ? { method: fields.method ?? "email" } : { password }),
            ...(fields.allow === undefined ? {} : { allow: fields.allow }),
            ...(fields.fills === undefined ? {} : { ext: { fills: fields.fills } }),
          },
        }),
      ),
    );
  }

  neverFill(host: string): Sealed {
    return this.#seal("never-fill", ok(this.dev.sealVaultItem({ chain: this.chain, id: null, version: 1, now: NOW, contents: { kind: "never-fill", host } })));
  }

  seed(origin: string): Sealed {
    return this.#seal("otp", ok(this.dev.sealOtp({ chain: this.chain, id: null, version: 1, text: KEY_URI, choices: { origins: [origin] }, now: NOW })));
  }

  /** A lock's vault item (rule 303), as a full device seals it: the lock's id, key id and secret. */
  lockItem(lock: Uint8Array, kid: Uint8Array, ls: Uint8Array): Sealed {
    return this.#seal("lock", ok(this.dev.sealVaultItem({ chain: this.chain, id: null, version: 1, now: NOW, contents: { kind: "lock", lock, kid, ls } })));
  }

  #given<T>(value: T): T {
    this.given.push(value);
    return value;
  }

  /** The web device's handle as the engine and the records use it. */
  readonly webDevice = {
    openLoginLabels: (input: Parameters<DevDevice["openVaultLabels"]>[0]) => {
      const code = this.failOpen.get(input.id);
      if (code !== undefined) {
        this.failOpen.delete(input.id);
        return { ok: false as const, code };
      }
      const labels = this.dev.openVaultLabels(input);
      if (labels.ok && labels.labels.kind === "login") {
        // A module built before the labels said `hasPassword` (this checkout's local one may be): the fixture reads it off the whole item, outside the record of what the
        // engine was given. Built by CI from this commit's core, the labels say it themselves.
        const item = this.dev.openVaultItem(input);
        const has = labels.labels.hasPassword || (item.ok && item.item.kind === "login" && item.item.password !== null);
        return this.#given({ ...labels, labels: { ...labels.labels, hasPassword: has } });
      }
      return this.#given(labels);
    },
    openOtpLabels: (input: Parameters<DevDevice["openOtpLabels"]>[0]) => {
      const code = this.failOpen.get(input.id);
      if (code !== undefined) {
        this.failOpen.delete(input.id);
        return { ok: false as const, code };
      }
      return this.#given(this.dev.openOtpLabels(input));
    },
    // the core's `open_lock_item`: a `lock` record and no other kind, refused before anything is opened
    openLockItem: (input: Parameters<DevDevice["openVaultItem"]>[0]) => {
      if (input.kind !== "lock") {
        return { ok: false as const, code: "invalid_object" };
      }
      const opened = this.dev.openVaultItem(input);
      if (!opened.ok) {
        return opened;
      }
      return opened.item.kind === "lock"
        ? { ok: true as const, lock: opened.item.lock, kid: opened.item.kid, ls: opened.item.ls }
        : { ok: false as const, code: "invalid_object" };
    },
    sealLoginFill: (input: VaultFillInput) => this.#given(this.dev.sealLoginFill(input)),
    sealOtpFill: (input: SeedFillInput) => this.#given(this.dev.sealOtpFill(input)),
  };

  /** The unlocked vault, as the records, the engine and the connection use it. */
  readonly vault: FillVault & RecordsVault & ConnectionVault & { readonly proofs: string[] } = {
    webDevice: this.webDevice,
    chain: () => this.chain,
    refresh: async () => {
      this.refreshed += 1;
    },
    seen: async () => new Map(),
    saveSeen: async (seen) => void this.seenSaved.push(new Map(seen)),
    tokens: async () => ({ backendToken: "backend-token", edgeToken: "edge-token" }),
    statement: () => new Uint8Array([1, 2, 3]),
    resume: async () => new Uint8Array([4, 5, 6]),
    connectionProof: async () => new Uint8Array([7, 8, 9]),
    proofs: [],
  };

  /** `list_records` as the backend answers it: increasing ids, a page at a time, the backend token alone. */
  readonly fetch: FetchLike = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    this.requests.push(`${pathname}?${searchParams.toString()}`);
    if (this.offline || init.headers.authorization !== "Bearer backend-token") {
      return new Response("{}", { status: 503 });
    }
    const kind = pathname.split("/").at(-1) as Kind;
    const after = searchParams.get("after");
    const limit = Number(searchParams.get("limit") ?? "100");
    const live = [...this.records[kind]].sort((a, b) => (a.id < b.id ? -1 : 1)).filter((record) => after === null || record.id > after);
    const page = live.slice(0, limit);
    const next = live.length > limit ? page.at(-1)?.id : undefined;
    return new Response(
      JSON.stringify({
        records: page.map((record) => ({ scope: "vault", kind, id: record.id, version: record.version, at: NOW, envelope: encodeBase64url(record.envelope) })),
        ...(next === undefined ? {} : { next }),
      }),
      { status: 200 },
    );
  };

  /** The box's filler key for a run, and a request for it. */
  fillKey(run = "run-1"): FillKey {
    return ok(this.crypto.createFillKey({ run, start: START })).fillKey;
  }

  request(fillKey: FillKey, more: Partial<SigninFrame> = {}): SigninFrame {
    return {
      type: "signin",
      requestId: more.requestId ?? "request-1",
      state: "open",
      runId: fillKey.run,
      fill: encodeBase64url(new Uint8Array(16).fill(5)),
      key: encodeBase64url(fillKey.key),
      origin: ORIGIN,
      top: ORIGIN,
      field: "password",
      username: false,
      expires: NOW + 3_600_000,
      ...more,
    };
  }
}

/** Waits for what the engine does after the turn it is given a frame in: reads, asks, and the row written before an answer. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}
