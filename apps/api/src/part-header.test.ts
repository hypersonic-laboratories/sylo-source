// A package part's header read with no key (backend API spec, rule 162): where its first CBOR value ends, then the core's canonical decoding
// and rule 48's checks for a backup's header, against headers the real core encodes and a part it seals.
import type { SyloCrypto, TapeMap } from "@sylo/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { firstValueEnd, PART_HEADER_MAX, readPartHeader } from "./part-header.ts";
import { instance } from "./test/core.ts";

let crypto: SyloCrypto;

beforeAll(async () => {
  crypto = await instance("local");
});

const ACCOUNT = new Uint8Array(32).fill(1);
const PACKAGE = new Uint8Array(16).fill(2);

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

function read(bytes: Uint8Array, length = bytes.length) {
  return readPartHeader(bytes, length, (data, limit) => crypto.decodeCbor(data, limit));
}

describe("firstValueEnd", () => {
  it("finds where the first value ends from its heads, whatever follows", () => {
    const bytes = encoded(header());
    expect(firstValueEnd(new Uint8Array([...bytes, 0xa1, 0x61]))).toBe(bytes.length);
    expect(firstValueEnd(new Uint8Array([0x83, 0x01, 0x82, 0x02, 0x03, 0x04, 0x05]))).toBe(6);
    expect(firstValueEnd(new Uint8Array([0xc1, 0x1a, 0, 0, 0, 1]))).toBe(6);
  });

  it("says when the bytes end inside it, and refuses indefinite lengths and reserved heads", () => {
    expect(firstValueEnd(encoded(header()).subarray(0, 40))).toBe("short");
    expect(firstValueEnd(new Uint8Array([0x5a, 0xff, 0xff, 0xff, 0xff]))).toBe("short");
    expect(firstValueEnd(new Uint8Array([0x9b, 0, 0, 0, 0, 0, 0, 0, 9]))).toBe("short");
    expect(firstValueEnd(new Uint8Array([0x9f, 0x01, 0xff]))).toBe("bad");
    expect(firstValueEnd(new Uint8Array([0x1c]))).toBe("bad");
    expect(firstValueEnd(new Uint8Array())).toBe("short");
  });
});

describe("readPartHeader", () => {
  it("reads a part the core sealed: its context, its key id and where its segments begin", () => {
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
    const part = new Uint8Array([...begun.header, ...finished.segment]);
    const result = read(part);
    expect(result).toMatchObject({ ok: true, headerLength: begun.header.length, ctx: { use: "package", scope: "core", part: 3 } });
    expect(result.ok && Buffer.from(result.kid).equals(opened.chain.last().scopes[0]?.kid ?? new Uint8Array())).toBe(true);
  });

  it("refuses in rule 48's order for a backup's header", () => {
    expect(read(encoded(header({ v: 2 })))).toEqual({ ok: false, code: "unsupported_version" });
    expect(read(encoded(header({ type: "envelope" })))).toEqual({ ok: false, code: "wrong_type" });
    expect(read(encoded(header({ kem: 33 })))).toEqual({ ok: false, code: "unknown_kem" });
    expect(read(encoded(header({ kem: 0 })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ wrap: new Uint8Array(47) })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ extra: 1 })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ ctx: "core" })))).toEqual({ ok: false, code: "invalid_object" });
    expect(read(encoded(header({ ext: { "!later": true } })))).toEqual({ ok: false, code: "unknown_critical_extension" });
    expect(read(encoded(header({ ext: { later: true } })))).toMatchObject({ ok: true });
    expect(read(new Uint8Array([0x83, 0x01, 0x02, 0x03]))).toEqual({ ok: false, code: "malformed" });
    // A length written longer than it needs to be is the core's to refuse.
    expect(read(new Uint8Array([0xb8, 0x00]))).toEqual({ ok: false, code: "non_canonical" });
  });

  it("is too large past 4096 bytes, and malformed cut short within them", () => {
    const long = encoded(header({ ext: { note: new Uint8Array(PART_HEADER_MAX) } }));
    expect(read(long.subarray(0, PART_HEADER_MAX), long.length)).toEqual({ ok: false, code: "too_large" });
    const bytes = encoded(header());
    expect(read(bytes.subarray(0, 50))).toEqual({ ok: false, code: "malformed" });
  });
});
