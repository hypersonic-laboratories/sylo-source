// A file put onto the computer as a stream (the browser-box spec, rules 204 to 207, change `bigger-files-in`): which `computer_put` calls a box of
// minor 43 takes, what an older one refuses, and the answers your Sylo reads.
import { describe, expect, it } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { MAX_FILE_BYTES } from "../client/files.ts";
import { BOX_MINOR } from "./frames.ts";
import {
  COMPUTER_PART_BYTES,
  COMPUTER_STAGED_PREFIX,
  checkBoxArgs,
  MAX_COMPUTER_PUT_BYTES,
  MAX_COMPUTER_STREAM_BYTES,
  MAX_COMPUTER_STREAM_PARTS,
  readBoxComputerPut,
  readBoxComputerStream,
  STREAM_PUT_MINOR,
  WHOLE_PAGE_MINOR,
} from "./ops.ts";

const SHA = "a".repeat(64);
// biome-ignore lint/security/noSecrets: an example stream id, not a secret
const STREAM = "0123456789abcdef0123456789abcdef";
const part = (bytes: number): string => encodeBase64url(new Uint8Array(bytes).fill(1));

/** Part `n` of a file of `size` bytes, its data exactly that part's. */
function args(size: number, n: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  const parts = Math.ceil(size / COMPUTER_PART_BYTES);
  const bytes = n < parts ? COMPUTER_PART_BYTES : size - COMPUTER_PART_BYTES * (parts - 1);
  return { name: "deck.pdf", part: n, parts, size, data: part(bytes), ...more };
}

describe("computer_put as a stream (rule 204)", () => {
  it("is of minor 43, which this module speaks, and holds a file of the person's Files at its largest", () => {
    expect(STREAM_PUT_MINOR).toBe(WHOLE_PAGE_MINOR + 1);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(STREAM_PUT_MINOR);
    expect(MAX_COMPUTER_STREAM_BYTES).toBe(MAX_FILE_BYTES);
    expect(MAX_COMPUTER_STREAM_PARTS).toBe(700);
  });

  it("takes sha256 on the first part and stream on each later one, past 1 MiB up to 10 MiB", () => {
    const size = MAX_COMPUTER_STREAM_BYTES;
    expect(checkBoxArgs("computer_put", args(size, 1, { sha256: SHA }), STREAM_PUT_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("computer_put", args(size, 2, { stream: STREAM }), STREAM_PUT_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("computer_put", args(size, MAX_COMPUTER_STREAM_PARTS, { stream: STREAM }), STREAM_PUT_MINOR)).toEqual({ ok: true });
    // A small file may go as a stream too.
    expect(checkBoxArgs("computer_put", args(20, 1, { sha256: SHA }), STREAM_PUT_MINOR)).toEqual({ ok: true });
  });

  it("refuses a plain put past 1 MiB, a stream past 10 MiB, and an empty stream", () => {
    const over = MAX_COMPUTER_PUT_BYTES + 1;
    expect(checkBoxArgs("computer_put", args(MAX_COMPUTER_PUT_BYTES, 1), STREAM_PUT_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("computer_put", args(over, 1), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(over, 2), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(MAX_COMPUTER_STREAM_BYTES + 1, 1, { sha256: SHA }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", { name: "e.md", part: 1, parts: 1, size: 0, sha256: SHA }, STREAM_PUT_MINOR).ok).toBe(false);
  });

  it("refuses sha256 past the first part, stream on it, and either malformed", () => {
    const size = 3 * MAX_COMPUTER_PUT_BYTES;
    expect(checkBoxArgs("computer_put", args(size, 2, { sha256: SHA }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(size, 1, { stream: STREAM }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(size, 1, { sha256: SHA.toUpperCase() }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(size, 1, { sha256: SHA.slice(1) }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(size, 2, { stream: `${STREAM}0` }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(size, 2, { stream: STREAM, name: "../x" }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(size, 2, { stream: STREAM, name: "a/b" }), STREAM_PUT_MINOR).ok).toBe(false);
    // A name the box stages files under, which its sweep removes (rule 207), on a stream and on a plain put.
    expect(checkBoxArgs("computer_put", args(size, 1, { sha256: SHA, name: `${COMPUTER_STAGED_PREFIX}${"a".repeat(32)}` }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(20, 1, { name: `${COMPUTER_STAGED_PREFIX}1-2` }), STREAM_PUT_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(20, 1, { name: "sylo-put-notes.md" }), STREAM_PUT_MINOR).ok).toBe(true);
  });

  it("takes a path of folders as a plain put's name, never with a staged part, an empty one or a way up, and never on a stream", () => {
    expect(checkBoxArgs("computer_put", args(20, 1, { name: "app/src/index.html" }), STREAM_PUT_MINOR).ok).toBe(true);
    for (const name of ["app/../x", "app//x", "/app/x", "./x", `app/${COMPUTER_STAGED_PREFIX}1-2`]) {
      expect(checkBoxArgs("computer_put", args(20, 1, { name }), STREAM_PUT_MINOR).ok, name).toBe(false);
    }
    const size = 3 * MAX_COMPUTER_PUT_BYTES;
    expect(checkBoxArgs("computer_put", args(size, 1, { sha256: SHA, name: "app/big.bin" }), STREAM_PUT_MINOR).ok).toBe(false);
  });

  it("is refused by a connection of minor 42, which keeps rule 164's 1 MiB", () => {
    expect(checkBoxArgs("computer_put", args(20, 1, { sha256: SHA }), WHOLE_PAGE_MINOR)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("computer_put", args(3 * MAX_COMPUTER_PUT_BYTES, 2, { stream: STREAM }), WHOLE_PAGE_MINOR).ok).toBe(false);
    expect(checkBoxArgs("computer_put", args(MAX_COMPUTER_PUT_BYTES, 70), WHOLE_PAGE_MINOR)).toEqual({ ok: true });
  });

  it("reads the stream's id on a first part's answer, a later part's, and the last's", () => {
    expect(readBoxComputerStream(JSON.stringify({ part: 1, parts: 70, stream: STREAM }))).toEqual({ part: 1, parts: 70, stream: STREAM });
    expect(readBoxComputerStream(JSON.stringify({ part: 2, parts: 70 }))).toEqual({ part: 2, parts: 70 });
    expect(readBoxComputerStream(JSON.stringify({ part: 2, parts: 70, stream: STREAM }))).toBeUndefined();
    expect(readBoxComputerStream(JSON.stringify({ part: 1, parts: 70, stream: "nope" }))).toBeUndefined();
    expect(readBoxComputerStream(JSON.stringify({ part: 70, parts: 70 }))).toBeUndefined();
    expect(readBoxComputerPut(JSON.stringify({ put: 3_000_000 }))).toBe(3_000_000);
    expect(readBoxComputerPut(JSON.stringify({ put: MAX_COMPUTER_STREAM_BYTES + 1 }))).toBeUndefined();
  });
});
