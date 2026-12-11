// A locked file's bytes against the real crypto core: what the device seals for an upload opens again, in pieces the object can store, and not under another key.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { FILE_PIECE_BYTES } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import { blobContext, openStream, paddedLength, sealPieces, wholePieceBytes } from "./lock-bytes";

const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const made = crypto.lockMake();
const key = crypto.lockItemKey();
if (!(made.ok && key.ok)) throw new Error("no lock");
const item = `f${"A".repeat(21)}`;
const who = { ik: key.ik, lock: made.lock, kid: made.kid, item };
const body = (length: number) => Uint8Array.from({ length }, (_, at) => (at * 31 + 7) % 251);

describe("locked file bytes", () => {
  it("seals a file so every piece but the last is one stored piece long, and opens it again", () => {
    expect(wholePieceBytes(crypto, who)).toBeLessThan(FILE_PIECE_BYTES);
    for (const size of [0, 1, 5000, FILE_PIECE_BYTES, 2_500_000]) {
      const plain = body(size);
      const sealed = sealPieces(crypto, who, plain);
      expect(sealed).toBeDefined();
      if (!sealed) return;
      if (sealed.pieceIds.length > 1) expect(sealed.stream.length).toBeGreaterThan((sealed.pieceIds.length - 1) * FILE_PIECE_BYTES);
      const opened = openStream(crypto, who, { ids: sealed.pieceIds, plainSize: size, pieceBytes: sealed.pieceBytes }, sealed.stream);
      expect(opened && Array.from(opened)).toEqual(Array.from(plain));
    }
  });

  it("opens pieces the object sealed itself (whole pieces, ids of its own) and nothing under another key or a changed stream", () => {
    const sizes = [FILE_PIECE_BYTES, 3000];
    const ids = ["b1", "b2"];
    const plain = body(FILE_PIECE_BYTES + 3000);
    const parts = sizes.map((size, at) => {
      const slice = plain.subarray(at * FILE_PIECE_BYTES, at * FILE_PIECE_BYTES + size);
      const padded = new Uint8Array(at === 1 ? paddedLength(size) : size);
      padded.set(slice);
      const sealed = crypto.lockSeal({ ...who, ctx: blobContext(ids[at] as string), plaintext: padded });
      if (!sealed.ok) throw new Error("no seal");
      return sealed.sealed;
    });
    const stream = Uint8Array.from([...(parts[0] as Uint8Array), ...(parts[1] as Uint8Array)]);
    const facts = { ids, plainSize: plain.length };
    expect(Array.from(openStream(crypto, who, facts, stream) ?? [])).toEqual(Array.from(plain));
    const other = crypto.lockItemKey();
    if (!other.ok) throw new Error("no key");
    expect(openStream(crypto, { ...who, ik: other.ik }, facts, stream)).toBeUndefined();
    const flipped = stream.slice();
    flipped[100] ^= 1;
    expect(openStream(crypto, who, facts, flipped)).toBeUndefined();
    expect(openStream(crypto, who, facts, stream.subarray(0, stream.length - 1))).toBeUndefined();
  });
});
