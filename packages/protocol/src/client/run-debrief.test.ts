// A helper's debrief (client protocol 1.88, rules 874 to 876): the member on `run_end` and `run_detail`, who gets it, what the session holds of it,
// and the check an answer of the model passes before it is kept.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame, FrameError } from "./codec.ts";
import { forMinor, PROTOCOL_MINOR, RUN_DEBRIEF_MINOR, type ServerFrame } from "./frames.ts";
import { checkDebrief, debriefSchema, MAX_DEBRIEF } from "./journal.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 9, 24, 9, 0, 0);
const DEBRIEF = "I compared Raven Bar and Crybaby on a map, but I couldn't find any preferences of yours, so I didn't pick one yet.";

const end: ServerFrame = { type: "run_end", runId: "run-1", outcome: "done", at: AT, summary: "Compared two bars.", sparks: 900, debrief: DEBRIEF };
const detail: ServerFrame = {
  type: "run_detail",
  opId: "op-1",
  runId: "run-1",
  title: "Picking a bar",
  summary: "Compared two bars.",
  debrief: DEBRIEF,
  steps: [{ stepId: "s1", state: "done", label: "I'm reading example.com", at: AT, kind: "read", site: "example.com" }],
  outcome: "done",
  startedAt: AT,
  endedAt: AT,
};

describe("the debrief of a helper", () => {
  it("comes with 1.88, a minor the server and the codec speak (and any later one)", () => {
    expect(RUN_DEBRIEF_MINOR).toBe(88);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(RUN_DEBRIEF_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(RUN_DEBRIEF_MINOR);
  });

  it("round-trips on a run's end and its detail for a connection of minor 88", () => {
    for (const frame of [end, detail]) {
      expect(decodeServerFrame(encodeServerFrame(frame, RUN_DEBRIEF_MINOR)), frame.type).toEqual({ ok: true, frame });
    }
  });

  it("reaches a connection of minor 87 without it, the rest of both frames as it was", () => {
    const older = RUN_DEBRIEF_MINOR - 1;
    expect(forMinor(end, older)).toEqual({ type: "run_end", runId: "run-1", outcome: "done", at: AT, summary: "Compared two bars.", sparks: 900 });
    const { debrief: _, ...plain } = detail as Extract<ServerFrame, { type: "run_detail" }>;
    expect(forMinor(detail, older)).toEqual(plain);
    expect(decodeServerFrame(encodeServerFrame(end, older))).toMatchObject({ ok: true });
    // A frame that has none is left as it is, and so is any other frame.
    const bare: ServerFrame = { type: "run_end", runId: "run-1", outcome: "stopped", at: AT };
    expect(forMinor(bare, older)).toEqual(bare);
    expect(forMinor({ type: "pong" }, older)).toEqual({ type: "pong" });
  });

  it("holds at most 400 code points, counted as people count them, on one line of plain text", () => {
    const sized = (debrief: string): ServerFrame => ({ ...end, debrief }) as ServerFrame;
    expect(() => encodeServerFrame(sized("界".repeat(MAX_DEBRIEF)), RUN_DEBRIEF_MINOR)).not.toThrow();
    // Four hundred hedgehogs are 800 UTF-16 units and 400 code points.
    expect(() => encodeServerFrame(sized("🦔".repeat(MAX_DEBRIEF)), RUN_DEBRIEF_MINOR)).not.toThrow();
    for (const bad of ["界".repeat(MAX_DEBRIEF + 1), "", " padded ", "two\nlines", "lone \uD800 surrogate"]) {
      expect(() => encodeServerFrame(sized(bad), RUN_DEBRIEF_MINOR), JSON.stringify(bad)).toThrow(FrameError);
      expect(debriefSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(() => encodeServerFrame({ ...detail, debrief: "界".repeat(MAX_DEBRIEF + 1) } as ServerFrame, RUN_DEBRIEF_MINOR)).toThrow(FrameError);
  });
});

/** A session of this minor, its sync over, and a way to feed it frames and hear its events. */
function opened(): { readonly chat: ChatSession; readonly feed: (...frames: ServerFrame[]) => { readonly kind: string; readonly debrief?: string }[] } {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  const feed = (...frames: ServerFrame[]) => frames.flatMap((frame) => chat.received(encodeServerFrame(frame, SESSION_MINOR)).events);
  feed({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return { chat, feed };
}

describe("the clients' session and a debrief", () => {
  it("gives the end its debrief, on the event and on the run the event holds, and takes the run away", () => {
    const { chat, feed } = opened();
    feed({ type: "run_start", runId: "run-1", title: "Picking a bar", at: AT });
    expect(chat.runs.get("run-1")).not.toHaveProperty("debrief");
    const [ended] = feed(end);
    expect(ended).toMatchObject({
      kind: "run_end",
      outcome: "done",
      summary: "Compared two bars.",
      debrief: DEBRIEF,
      run: { runId: "run-1", debrief: DEBRIEF },
    });
    expect(chat.runs.has("run-1")).toBe(false);
  });

  it("gives an end that has none no debrief, as it always was, in a sync as well", () => {
    const { feed } = opened();
    feed({ type: "run_start", runId: "run-1", title: "Picking a bar", at: AT });
    const [ended] = feed({ type: "run_end", runId: "run-1", outcome: "failed", at: AT });
    expect(ended).not.toHaveProperty("debrief");
    expect(ended).not.toHaveProperty("run.debrief");
  });

  it("hands the detail of an ended run on with its debrief", () => {
    const { chat, feed } = opened();
    chat.readRunDetail("op-1", "run-1");
    expect(feed(detail)).toMatchObject([{ kind: "run_detail", opId: "op-1", detail: { debrief: DEBRIEF } }]);
  });
});

describe("checkDebrief", () => {
  const allowed = ["Picking a bar", "Raven Bar and Crybaby, 12 minutes by foot", "I'm reading example.com", "Open until 23:00."];
  const check = (text: string) => checkDebrief(text, { allowed });

  it("keeps plain words, in any language, and folds white space to single spaces", () => {
    expect(check(DEBRIEF)).toEqual({ ok: true, debrief: DEBRIEF });
    // biome-ignore lint/security/noSecrets: an ordinary Korean sentence
    const spaced = "두 곳을 지도에서 비교했어요.   아직 고르지는 않았어요.";
    // biome-ignore lint/security/noSecrets: an ordinary Korean sentence
    const folded = "두 곳을 지도에서 비교했어요. 아직 고르지는 않았어요.";
    expect(check(spaced)).toEqual({ ok: true, debrief: folded });
    expect(check("I looked at the first.\n\nIt is open until 23:00.")).toEqual({ ok: true, debrief: "I looked at the first. It is open until 23:00." });
    expect(check("It took 12 minutes by foot, from example.com.")).toMatchObject({ ok: true });
  });

  it("refuses an answer that is empty, too long, or not text, each with its reason", () => {
    expect(check("  \n ")).toEqual({ ok: false, reason: "empty" });
    expect(check("x".repeat(MAX_DEBRIEF + 1))).toEqual({ ok: false, reason: "long" });
    expect(check("x".repeat(MAX_DEBRIEF)).ok).toBe(true);
    expect(check("It is \uD800 broken.")).toEqual({ ok: false, reason: "shape" });
    expect(check("It is open​ now.")).toEqual({ ok: false, reason: "shape" });
    expect(check("It is open now 🎉.")).toEqual({ ok: false, reason: "shape" });
  });

  it("refuses markup, a list and a tag", () => {
    for (const text of [
      "It is **open** now.",
      "It is `open` now.",
      "## Open",
      "- open\n- closed",
      "It is <b>open</b>.",
      "See [it](x)",
      "a | b",
      "open_now",
      "a\\b",
    ]) {
      expect(check(text), text).toEqual({ ok: false, reason: "markup" });
    }
  });

  it("refuses a link or an address the data does not hold, and keeps one it does", () => {
    for (const text of [
      "Book at https://evil.example/pay.",
      "Book at www.evil.example now.",
      "Write to someone@evil.example.",
      "It is on evil.example.",
      "It is on example.com/pay.",
      "Ring 555.0100.",
    ]) {
      expect(check(text), text).toMatchObject({ ok: false });
    }
    expect(check("It is at notexample.com.")).toMatchObject({ ok: false, reason: "link" });
    expect(check("It is at example.com.org.")).toMatchObject({ ok: false, reason: "link" });
    expect(check("It is at example.com (see Open until 23:00).")).toMatchObject({ ok: true });
    expect(check("It is at (example.com).")).toMatchObject({ ok: true });
    expect(check("It is at example.com.")).toMatchObject({ ok: true });
    expect(check("It is open late, e.g. until 23:00, in the U.S.")).toMatchObject({ ok: true });
    expect(check("It is at example.com, which says it is open until 23:00.")).toMatchObject({ ok: true });
  });

  it("refuses a number the data does not hold, however it is written, and keeps the times a person reads", () => {
    for (const text of ["It costs 85 euros.", "Ring five five five 0100.", "Ring 5-5-5-0-1-0-0.", "It is 15 minutes away."]) {
      expect(check(text), text).toEqual({ ok: false, reason: "number" });
    }
    // A number is one the data holds whole, not a piece of a longer one: 1 is not in 12, nor 2 in 23:00.
    expect(check("It is 1 minute away.")).toEqual({ ok: false, reason: "number" });
    expect(check("It is open until 2.")).toEqual({ ok: false, reason: "number" });
    expect(check("It is 12 minutes away and open until 23:00.")).toMatchObject({ ok: true });
    expect(check("It opens at 9 a.m.")).toMatchObject({ ok: false });
  });
});
