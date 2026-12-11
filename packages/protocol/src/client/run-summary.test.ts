// A run's one line of what it found is kept whole (client protocol 1.147, rule 634): up to a bound against abuse, never cut. A connection below 1.147
// still validates 160, so it is sent a summary only when it fits and none otherwise.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame, FrameError } from "./codec.ts";
import { forMinor, keptRunSummary, PROTOCOL_MINOR, RUN_SUMMARY_MINOR, type ServerFrame, withKeptRunSummary } from "./frames.ts";
import { MAX_OLD_RUN_SUMMARY, MAX_RUN_SUMMARY } from "./journal.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 9, 31, 9, 0, 0);
const BELOW = RUN_SUMMARY_MINOR - 1;

const end = (summary: string): ServerFrame => ({ type: "run_end", runId: "run-1", outcome: "done", at: AT, summary, sparks: 900 });
const detail = (summary: string): ServerFrame => ({
  type: "run_detail",
  opId: "op-1",
  runId: "run-1",
  title: "Finding flights",
  summary,
  steps: [],
  outcome: "done",
  startedAt: AT,
  endedAt: AT,
});

/** A finding as a run's first sentence, long enough that 160 would have cut it inside a word. */
const SENTENCE = `${"I put together a plan for a real fifteen minute conversation with your landlord about the lease renewal, the rent increase and the repairs ".repeat(2)}that are still open.`;

describe("a run's summary", () => {
  it("is 1.147, a minor the server and the codec speak, with 1000 as its bound and 160 for the minors before it", () => {
    expect(RUN_SUMMARY_MINOR).toBe(147);
    expect(MAX_RUN_SUMMARY).toBe(1000);
    expect(MAX_OLD_RUN_SUMMARY).toBe(160);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(RUN_SUMMARY_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(RUN_SUMMARY_MINOR);
    expect(SENTENCE.length).toBeGreaterThan(MAX_OLD_RUN_SUMMARY);
  });

  it("round-trips whole on a run's end and its detail for a connection of 147, up to 1000", () => {
    for (const make of [end, detail]) {
      for (const summary of [SENTENCE, "s".repeat(MAX_OLD_RUN_SUMMARY + 1), "s".repeat(MAX_RUN_SUMMARY)]) {
        const frame = make(summary);
        expect(decodeServerFrame(encodeServerFrame(frame, RUN_SUMMARY_MINOR)), `${frame.type} ${summary.length}`).toEqual({ ok: true, frame });
      }
    }
  });

  it("is refused over 1000, so the server leaves it out and never sends a cut one", () => {
    for (const make of [end, detail]) {
      expect(() => encodeServerFrame(make("s".repeat(MAX_RUN_SUMMARY + 1)), RUN_SUMMARY_MINOR)).toThrow(FrameError);
      expect(() => encodeServerFrame(make(""), RUN_SUMMARY_MINOR)).toThrow(FrameError);
    }
  });

  it("reaches a connection of 146 whole when it fits 160, and without the summary otherwise, never cut", () => {
    for (const make of [end, detail]) {
      const fits = make("s".repeat(MAX_OLD_RUN_SUMMARY));
      expect(forMinor(fits, BELOW)).toEqual(fits);
      const long = forMinor(make(SENTENCE), BELOW);
      expect(long).not.toHaveProperty("summary");
      expect(decodeServerFrame(encodeServerFrame(make(SENTENCE), BELOW))).toMatchObject({ ok: true });
      // the rest of the frame is as it was
      const { summary: _, ...rest } = make(SENTENCE) as { summary?: string };
      expect(long).toEqual(rest);
    }
  });

  it("counts for a connection below 147 as that connection counts: 160 code points are kept even over 160 UTF-16 units, 161 are left out", () => {
    // today's server cuts at 159 code points plus "…": with an emoji in it that is more than 160 UTF-16 units, and an older app took it whole
    const hotel = "\u{1F3E8}";
    expect(hotel.repeat(MAX_OLD_RUN_SUMMARY).length).toBeGreaterThan(MAX_OLD_RUN_SUMMARY);
    for (const make of [end, detail]) {
      const kept = make(hotel.repeat(MAX_OLD_RUN_SUMMARY));
      expect(forMinor(kept, BELOW), `${kept.type} 160 points`).toEqual(kept);
      expect(decodeServerFrame(encodeServerFrame(kept, BELOW)), kept.type).toEqual({ ok: true, frame: kept });
      expect(forMinor(make(hotel.repeat(MAX_OLD_RUN_SUMMARY + 1)), BELOW), `${kept.type} 161 points`).not.toHaveProperty("summary");
      const whole = make(hotel.repeat(MAX_RUN_SUMMARY));
      expect(decodeServerFrame(encodeServerFrame(whole, RUN_SUMMARY_MINOR))).toEqual({ ok: true, frame: whole });
    }
  });

  it("is left out by a producer over the bound, with the helper both builders use: never thrown by the codec, never cut", () => {
    expect(keptRunSummary(SENTENCE)).toBe(SENTENCE);
    expect(keptRunSummary("s".repeat(MAX_RUN_SUMMARY))).toBe("s".repeat(MAX_RUN_SUMMARY));
    for (const bad of ["s".repeat(MAX_RUN_SUMMARY + 1), "", "lone \uD800 surrogate", undefined]) {
      expect(keptRunSummary(bad), JSON.stringify(bad)).toBeUndefined();
    }
    for (const make of [end, detail]) {
      const over = make("s".repeat(MAX_RUN_SUMMARY + 1));
      expect(() => encodeServerFrame(over, RUN_SUMMARY_MINOR)).toThrow(FrameError);
      const left = withKeptRunSummary(over);
      expect(left).not.toHaveProperty("summary");
      expect(() => encodeServerFrame(left, RUN_SUMMARY_MINOR)).not.toThrow();
      const fine = make(SENTENCE);
      expect(withKeptRunSummary(fine)).toBe(fine);
    }
    const other: ServerFrame = { type: "pong" };
    expect(withKeptRunSummary(other)).toBe(other);
  });

  it("leaves a frame with no summary, and any other frame, as it is for a connection below 147", () => {
    const bare: ServerFrame = { type: "run_end", runId: "run-1", outcome: "stopped", at: AT };
    expect(forMinor(bare, BELOW)).toEqual(bare);
    expect(forMinor({ type: "pong" }, BELOW)).toEqual({ type: "pong" });
  });
});

describe("the clients' session and a long summary", () => {
  it("gives the end its summary as it was sent, past 160", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    const feed = (...frames: ServerFrame[]) => frames.flatMap((frame) => chat.received(encodeServerFrame(frame, SESSION_MINOR)).events);
    feed({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    feed({ type: "run_start", runId: "run-1", title: "Finding flights", at: AT });
    const [ended] = feed(end(SENTENCE));
    expect(ended).toMatchObject({ kind: "run_end", outcome: "done", summary: SENTENCE });
  });
});
