// A package part's header as the backend reads one, with no key (backend API spec, rule 162), through the adapter it runs: the core finds where
// the header ends, decodes it, makes rule 48's checks for a backup's header and holds its context to the part the blob id names.
import type { SyloCrypto, TapeMap } from "@sylo/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { type Core, HEADER_MAX, type PartName } from "./core.ts";
import { MAX_CALL_BYTES, wasmCore } from "./core-wasm.ts";
import { instance } from "./test/core.ts";

let crypto: SyloCrypto;
let core: Core;

beforeAll(async () => {
  crypto = await instance("local");
  core = wasmCore(await instance("local"));
});

const ACCOUNT = new Uint8Array(32).fill(1);
const PACKAGE = new Uint8Array(16).fill(2);
const NAME: PartName = { account: ACCOUNT, package: PACKAGE, part: 0 };

function header(members: TapeMap = {}): TapeMap {
  return {
    v: 1,
    type: "backup",
    backup: new Uint8Array(16).fill(3),
    kem: 32,
    kid: new Uint8Array(32).fill(4),
    enc: new Uint8Array(32).fill(5),
    wrap: new Uint8Array(48).fill(6),
    ctx: { use: "package", scope: "core", account: ACCOUNT, package: PACKAGE, part: 0 },
    ...members,
  };
}

function encoded(value: TapeMap): Uint8Array {
  const result = crypto.encodeCbor(value);
  if (!result.ok) {
    throw new Error(result.code);
  }
  return result.bytes;
}

function read(part: Uint8Array, name = NAME) {
  return core.decodePart(part.subarray(0, HEADER_MAX), part.length, name);
}

/** A part the core sealed: its bytes, how long its header is, and what names it. */
function sealedPart() {
  const device = crypto.createDevDevice();
  const genesis = device.genesis({ at: 1, epochs: [{ scope: "core", epoch: 1, from: 1 }] });
  if (!genesis.ok) {
    throw new Error(genesis.code);
  }
  const opened = crypto.openChain({ heads: [genesis.head], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const begun = opened.chain.beginPackagePart({ package: PACKAGE, part: 3, now: 2 });
  if (!begun.ok) {
    throw new Error(begun.code);
  }
  const finished = begun.backupSealer.finish(new TextEncoder().encode("rows"));
  if (!finished.ok) {
    throw new Error(finished.code);
  }
  const kid = opened.chain.last().scopes[0]?.kid;
  const name: PartName = { account: opened.account, package: PACKAGE, part: 3 };
  return { bytes: new Uint8Array([...begun.header, ...finished.segment]), headerLength: begun.header.length, kid, name };
}

describe("a part's header", () => {
  it("is read from a part the core sealed: its key id and where its segments begin, as the part its id names alone", () => {
    const { bytes, headerLength, kid, name } = sealedPart();
    expect(read(bytes, name)).toEqual({ ok: true, kid, headerLength });
    for (const other of [{ part: 2 }, { package: new Uint8Array(16) }, { account: ACCOUNT }, { account: new Uint8Array() }]) {
      expect(read(bytes, { ...name, ...other })).toEqual({ ok: false, code: "wrong_context" });
    }
  });

  it("is read on a person's own server, whose core makes no home operation", async () => {
    const { bytes, headerLength, kid, name } = sealedPart();
    const own = wasmCore(await instance("production", { maxCallBytes: MAX_CALL_BYTES, server: new Uint8Array(32).fill(7) }));
    expect(own.decodePart(bytes, bytes.length, name)).toEqual({ ok: true, kid, headerLength });
  });

  it("ends where its first value does, whatever follows, and is malformed cut short or of an indefinite length", () => {
    const bytes = encoded(header());
    expect(read(new Uint8Array([...bytes, 0xa1, 0x61]))).toMatchObject({ ok: true, headerLength: bytes.length });
    for (const malformed of [
      bytes.subarray(0, 40),
      new Uint8Array([0x5a, 0xff, 0xff, 0xff, 0xff]),
      new Uint8Array([0x9b, 0, 0, 0, 0, 0, 0, 0, 9]),
      new Uint8Array([0x83, 0x01, 0x82, 0x02, 0x03, 0x04, 0x05]),
      new Uint8Array([0xc1, 0x1a, 0, 0, 0, 1]),
      new Uint8Array([0x9f, 0x01, 0xff]),
      new Uint8Array([0x1c]),
      new Uint8Array(),
    ]) {
      expect(read(malformed)).toEqual({ ok: false, code: "malformed" });
    }
  });

  it("is refused in rule 48's order for a backup's header, then for its context", () => {
    expect(read(encoded(header({ v: 2 })))).toEqual({ ok: false, code: "unsupported_version" });
    expect(read(encoded(header({ type: "envelope" })))).toEqual({ ok: false, code: "wrong_type" });
    expect(read(encoded(header({ kem: 33 })))).toEqual({ ok: false, code: "unknown_kem" });
    expect(read(encoded(header({ kem: 0 })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ wrap: new Uint8Array(47) })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ extra: 1 })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ ctx: "core" })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ ctx: {} })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ ext: {} })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ ext: { "!later": true } })))).toEqual({ ok: false, code: "unknown_critical_extension" });
    expect(read(encoded(header({ ext: { later: true } })))).toMatchObject({ ok: true });
    expect(read(new Uint8Array([0x83, 0x01, 0x02, 0x03]))).toEqual({ ok: false, code: "malformed" });
    // A length written longer than it needs to be.
    expect(read(new Uint8Array([0xb8, 0x00]))).toEqual({ ok: false, code: "non_canonical" });
  });

  it("is too large past 4096 bytes, and malformed cut short within them", () => {
    const long = encoded(header({ ext: { note: new Uint8Array(HEADER_MAX) } }));
    expect(read(long)).toEqual({ ok: false, code: "too_large" });
    expect(read(encoded(header()).subarray(0, 50))).toEqual({ ok: false, code: "malformed" });
  });

  it("is never read from fewer bytes than the part has there, which ends no instance", () => {
    const { bytes, headerLength, name } = sealedPart();
    expect(() => core.decodePart(bytes.subarray(0, 100), bytes.length, name)).toThrow(/shorter than the bytes/u);
    expect(read(bytes, name)).toMatchObject({ ok: true, headerLength });
  });
});
