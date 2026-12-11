// A home channel's plaintexts (the home spec, rule 17) and the record frames inside it (client protocol, rule 956): a frame cut into
// fragments and joined again whatever its size and wherever its code points fall, the refusals that end a channel, and the record frames'
// limits; and the move's frames (rules 958 and 959). The spec's own fragment cases run in packages/vectors.
import { describe, expect, it } from "vitest";
import { frameMinor } from "./frames.ts";
import {
  cutBinary,
  cutFrame,
  FragmentReader,
  HOME_MINOR,
  homeMoveAbortFrameSchema,
  homeMoveFrameSchema,
  MAX_FRAGMENT_BYTES,
  MAX_INNER_FRAME_BYTES,
  readFragments,
  recordAnswerFrameSchema,
  recordRequestFrameSchema,
} from "./home.ts";

describe("a channel's fragments", () => {
  it("cuts a frame into fragments of at most 65518 bytes, the last marked, and joins them again", () => {
    for (const text of ["", "{}", "é".repeat(MAX_FRAGMENT_BYTES), "x".repeat(MAX_FRAGMENT_BYTES), "😀".repeat(70_000)]) {
      const plaintexts = cutFrame(text);
      expect(plaintexts.every((plaintext) => plaintext.length - 1 <= MAX_FRAGMENT_BYTES)).toBe(true);
      expect(plaintexts.map((plaintext) => plaintext[0])).toEqual([...plaintexts.slice(1).map(() => 0), 1]);
      expect(readFragments(plaintexts)).toEqual({ ok: true, frames: [text], pending: 0 });
    }
  });

  it("ends the channel on a frame past 2359296 bytes before it holds more, and on bytes that aren't UTF-8", () => {
    const reader = new FragmentReader();
    const fragment = new Uint8Array(MAX_FRAGMENT_BYTES + 1);
    let taken: ReturnType<FragmentReader["take"]> = { ok: true };
    let sent = 0;
    while (taken.ok && sent <= MAX_INNER_FRAME_BYTES) {
      taken = reader.take(fragment);
      sent += MAX_FRAGMENT_BYTES;
    }
    expect(taken).toEqual({ ok: false, code: "frame_too_large" });
    expect(readFragments([new Uint8Array([1, 0xc3])])).toEqual({ ok: false, code: "bad_fragment" });
  });
});

describe("the record frames", () => {
  it("carry a proof exactly for a write, and parts with their count", () => {
    const read = { type: "record_request", requestId: "r-1", method: "GET", target: "/v1/usage" };
    expect(recordRequestFrameSchema.safeParse(read).success).toBe(true);
    expect(recordRequestFrameSchema.safeParse({ ...read, proof: "AAAA" }).success).toBe(false);
    const write = { type: "record_request", requestId: "r-2", method: "PUT", target: "/v1/blobs/b-1", proof: "AAAA", body: "AAAA", part: 0, parts: 2 };
    expect(recordRequestFrameSchema.safeParse(write).success).toBe(true);
    const { proof: _proof, ...unproved } = write;
    expect(recordRequestFrameSchema.safeParse(unproved).success).toBe(false);
    expect(recordRequestFrameSchema.safeParse({ ...write, part: 2 }).success).toBe(false);
    const { parts: _parts, ...uncounted } = write;
    expect(recordRequestFrameSchema.safeParse(uncounted).success).toBe(false);
    expect(recordAnswerFrameSchema.safeParse({ type: "record_answer", requestId: "r-2", status: 507, body: "AAAA" }).success).toBe(true);
    expect(recordAnswerFrameSchema.safeParse({ type: "record_answer", requestId: "r-2", status: 199 }).success).toBe(false);
  });
});

describe("the move's frames (rules 958 and 959)", () => {
  const move = "A".repeat(43);
  it("carry a statement and an id, at the home's minor", () => {
    const begin = { type: "home_move_begin", statement: "AQID" };
    const abort = { type: "home_move_abort", move };
    expect(frameMinor(begin)).toBe(HOME_MINOR);
    expect(frameMinor(abort)).toBe(HOME_MINOR);
    expect(homeMoveAbortFrameSchema.safeParse({ type: "home_move_abort", move: "short" }).success).toBe(false);
  });

  it("say where the move stands with exactly the members its state takes", () => {
    const ok = (frame: unknown) => homeMoveFrameSchema.safeParse(frame).success;
    expect(ok({ type: "home_move", state: "moving", move, to: "B".repeat(22) })).toBe(true);
    expect(ok({ type: "home_move", state: "ready", move, manifest: "bWFu", storage: 3 })).toBe(true);
    expect(ok({ type: "home_move", state: "aborted", move, code: "timeout" })).toBe(true);
    expect(ok({ type: "home_move", state: "aborted", move })).toBe(true);
    expect(ok({ type: "home_move", state: "refused", code: "moving" })).toBe(true);
    expect(ok({ type: "home_move", state: "refused", move, code: "moving" })).toBe(false);
    expect(ok({ type: "home_move", state: "refused" })).toBe(false);
    expect(ok({ type: "home_move", state: "ready", move, storage: 3 })).toBe(false);
    expect(ok({ type: "home_move", state: "moving", move, manifest: "bWFu", storage: 3 })).toBe(false);
    expect(ok({ type: "home_move", state: "ready", move, to: "B".repeat(22), manifest: "bWFu", storage: 3 })).toBe(false);
    expect(ok({ type: "home_move", state: "moving", move, code: "x" })).toBe(false);
  });
});

describe("binary frames in a channel's fragments (home spec, rule 17)", () => {
  it("join to the same bytes, whatever their length, and never as text", () => {
    const bytes = Uint8Array.from({ length: 200_000 }, (_, at) => (at * 7) % 256);
    const reader = new FragmentReader();
    const taken = cutBinary(bytes).map((plaintext) => reader.take(plaintext));
    expect(taken.every((each) => each.ok)).toBe(true);
    const last = taken.at(-1);
    expect(last?.ok && last.frame).toBeUndefined();
    expect(last?.ok && Array.from(last.binary ?? [])).toEqual(Array.from(bytes));
    expect(cutBinary(bytes).length).toBeGreaterThan(1);
  });

  it("refuse a frame whose fragments mix text and binary", () => {
    const reader = new FragmentReader();
    const [first] = cutBinary(new Uint8Array(70_000));
    const [text] = cutFrame("hi");
    expect(first && reader.take(first).ok).toBe(true);
    expect(text && reader.take(text)).toEqual({ ok: false, code: "bad_fragment" });
  });
});
