// For tests only: an account on the real crypto core, your Sylo sealing records to it in an activation as it does at the edge, a backend
// that lists them a page at a time as the backend API spec's rule 45 says, and a reader for the archive the export writes, which checks
// every entry's CRC and sizes against its central directory.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { memoryStore } from "../platform/device-store.ts";
import { crc32 } from "./zip.ts";

export const NOW = Date.UTC(2026, 9, 14, 9, 0, 0);
export const ORIGIN = "https://api.example.com";
export const BACKEND_TOKEN = "backend-token-for-tests";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

function bytes(text: string | undefined): Uint8Array {
  const decoded = decodeBase64url(text ?? "");
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

export interface StoredRecord {
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  /** Base64url; absent for a record the backend withholds. */
  readonly envelope?: string;
  readonly withheld?: string;
}

/** This device on a new account, and your Sylo holding the keys a session and a sub-intent for `connectors` released to it. */
export async function account() {
  const store = memoryStore();
  const device = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const chain = opened.chain;
  const activation = sylo.createActivation();
  const key = encodeBase64url(activation.keyObject);
  /** Every secret this account's fixtures hold, as text: the activation's key object, each intent and the keys sealed to it. */
  const secrets: string[] = [key];
  for (const signed of [device.signSession(key), device.signSubIntent(key, "connectors")]) {
    secrets.push(encodeBase64url(signed?.intent ?? new Uint8Array()), signed?.frame.sealedKeys ?? "");
    const keys = activation.openIntentKeys({ chain, intent: signed?.intent ?? new Uint8Array(), now: NOW, sealed: bytes(signed?.frame.sealedKeys) });
    if (!keys.ok) {
      throw new Error(keys.code);
    }
  }
  /** A record sealed as your Sylo seals it: under the address its context names. */
  const seal = (
    scope: string,
    kind: string,
    id: string,
    payload: unknown,
    version = 1,
    address?: { readonly kind?: string; readonly id?: string },
  ): StoredRecord => {
    const ctx = { use: "record", scope, kind: address?.kind ?? kind, id: address?.id ?? id, version };
    const plaintext = new TextEncoder().encode(typeof payload === "string" ? payload : JSON.stringify(payload));
    const sealed = activation.seal({ chain, scope, ctx, plaintext, now: NOW });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    return { scope, kind, id, version, envelope: encodeBase64url(sealed.envelope) };
  };
  return { device, store, seal, secrets: secrets.filter((secret) => secret.length >= 16) };
}

export interface FakeBackend {
  readonly fetch: FetchFn;
  /** Every path asked for, with its query. */
  readonly asked: string[];
  /** Answers the nth listing request (counting from 1) with this status instead, when set. */
  failAt?: number;
}

/** A backend holding `records`, listing each scope and kind in increasing order of id (ASCII), at most `limit` a page (default 100). */
export function backend(records: readonly StoredRecord[], options: { readonly devices?: unknown[]; readonly epochs?: unknown[] } = {}): FakeBackend {
  const asked: string[] = [];
  let listings = 0;
  const list = (scope: string, kind: string, query: URLSearchParams): Response => {
    listings += 1;
    if (fake.failAt === listings) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    const after = query.get("after");
    const limit = Number(query.get("limit") ?? "100");
    const all = records.filter((record) => record.scope === scope && record.kind === kind).sort((a, b) => (a.id < b.id ? -1 : 1));
    const rest = after === null ? all : all.filter((record) => record.id > after);
    const page = rest.slice(0, limit);
    const next = rest.length > limit ? page.at(-1)?.id : undefined;
    return Response.json({ records: page.map((record) => ({ ...record, at: NOW })), ...(next === undefined ? {} : { next }) });
  };
  const fake: FakeBackend = {
    asked,
    fetch: async (url, init) => {
      const { pathname, searchParams, search } = new URL(url);
      asked.push(`${pathname}${search}`);
      if (new Headers(init.headers).get("authorization") !== `Bearer ${BACKEND_TOKEN}`) {
        return Response.json({ error: "unauthenticated" }, { status: 401 });
      }
      const [, scope, kind] = pathname.match(/^\/v1\/records\/([^/]+)\/([^/]+)$/) ?? [];
      if (scope !== undefined && kind !== undefined) {
        return list(scope, kind, searchParams);
      }
      if (pathname === "/v1/devices") {
        return Response.json({ devices: options.devices ?? [] });
      }
      if (pathname === "/v1/epochs" && options.epochs !== undefined) {
        return Response.json({ epochs: options.epochs });
      }
      return Response.json({ error: "unavailable" }, { status: 503 });
    },
  };
  return fake;
}

/** The backend target the export reads with. */
export function target(fake: FakeBackend) {
  return { origin: ORIGIN, backendToken: async () => BACKEND_TOKEN, fetch: fake.fetch };
}

/**
 * The archive's entries by name, as text, read through its central directory: every local header, data descriptor, size and CRC checked
 * against it, and the archive's end found where its end record says. Throws on anything that doesn't add up.
 */
export function unzip(archive: Uint8Array): Map<string, string> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const end = archive.length - 22;
  if (end < 0 || view.getUint32(end, true) !== 0x0605_4b50) {
    throw new Error("no end of central directory where it belongs");
  }
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (at + view.getUint32(end + 12, true) !== end) {
    throw new Error("the central directory doesn't end where the end record starts");
  }
  const entries = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    const { name, text, next } = entryAt(archive, view, at);
    if (entries.has(name)) {
      throw new Error(`${name}: twice`);
    }
    entries.set(name, text);
    at = next;
  }
  return entries;
}

const strict = new TextDecoder("utf-8", { fatal: true });

/** The entry whose central record starts at `at`, checked against its local header and data descriptor. */
function entryAt(archive: Uint8Array, view: DataView, at: number): { readonly name: string; readonly text: string; readonly next: number } {
  if (view.getUint32(at, true) !== 0x0201_4b50 || view.getUint16(at + 8, true) !== 0x0808 || view.getUint16(at + 10, true) !== 0) {
    throw new Error("a central record isn't a stored entry with a descriptor and a UTF-8 name");
  }
  const crc = view.getUint32(at + 16, true);
  const length = view.getUint32(at + 20, true);
  const nameLength = view.getUint16(at + 28, true);
  const local = view.getUint32(at + 42, true);
  const name = strict.decode(archive.subarray(at + 46, at + 46 + nameLength));
  const localName = view.getUint16(local + 26, true);
  if (
    view.getUint32(at + 24, true) !== length ||
    view.getUint32(local, true) !== 0x0403_4b50 ||
    strict.decode(archive.subarray(local + 30, local + 30 + localName)) !== name
  ) {
    throw new Error(`${name}: its local header or sizes don't match`);
  }
  const start = local + 30 + localName + view.getUint16(local + 28, true);
  const data = archive.subarray(start, start + length);
  const descriptor = start + length;
  if (view.getUint32(descriptor, true) !== 0x0807_4b50 || view.getUint32(descriptor + 4, true) !== crc || view.getUint32(descriptor + 8, true) !== length) {
    throw new Error(`${name}: its data descriptor doesn't match`);
  }
  if (crc32(data) !== crc) {
    throw new Error(`${name}: CRC mismatch`);
  }
  return { name, text: strict.decode(data), next: at + 46 + nameLength };
}

/** The JSON lines of an entry. */
export function jsonLines(text: string | undefined): Record<string, unknown>[] {
  return (text ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
