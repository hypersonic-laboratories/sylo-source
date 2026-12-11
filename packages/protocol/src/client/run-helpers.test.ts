// What a background helper is doing (client protocol 1.48, rules 633 to 636): the members on a run's frames, who gets them, and what the clients'
// session holds of them.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame, FrameError } from "./codec.ts";
import { CODEC_MINOR, forMinor, PROTOCOL_MINOR, RUN_HELPERS_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 9, 20, 9, 0, 0);

const start: ServerFrame = { type: "run_start", runId: "run-2", title: "Reading Skyscanner", at: AT, parent: "run-1" };
const asking: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", question: "Window or aisle?", sparks: 4200 };
const step: ServerFrame = {
  type: "run_step",
  runId: "run-1",
  stepId: "s1",
  state: "running",
  label: "Reading example.com",
  at: AT,
  kind: "read",
  site: "example.com",
};
const end: ServerFrame = { type: "run_end", runId: "run-1", outcome: "done", at: AT, summary: "Two direct flights.", sparks: 9000 };
const detail: ServerFrame = {
  type: "run_detail",
  opId: "op-1",
  runId: "run-1",
  title: "Finding flights",
  thread: "side-1",
  parent: "run-0",
  helpers: ["run-2", "run-3"],
  summary: "Two direct flights.",
  sparks: 9000,
  steps: [{ stepId: "s1", state: "done", label: "Reading example.com", at: AT, kind: "read", site: "example.com" }],
  startedAt: AT,
};

describe("the frames of a helper", () => {
  it("come with 1.48, a minor the server and the codec speak", () => {
    expect(RUN_HELPERS_MINOR).toBe(48);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(RUN_HELPERS_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(RUN_HELPERS_MINOR);
  });

  it("round-trip with every new member for a connection of minor 48", () => {
    for (const frame of [start, asking, step, end, detail]) {
      expect(decodeServerFrame(encodeServerFrame(frame, RUN_HELPERS_MINOR)), frame.type).toEqual({ ok: true, frame });
    }
  });

  it("reach a connection of minor 47 without any of them, the rest as it always was", () => {
    const older = RUN_HELPERS_MINOR - 1;
    expect(forMinor(start, older)).toEqual({ type: "run_start", runId: "run-2", title: "Reading Skyscanner", at: AT });
    expect(forMinor(asking, older)).toEqual({ type: "run_update", runId: "run-1", state: "waiting" });
    expect(forMinor(step, older)).toEqual({ type: "run_step", runId: "run-1", stepId: "s1", state: "running", label: "Reading example.com", at: AT });
    expect(forMinor(end, older)).toEqual({ type: "run_end", runId: "run-1", outcome: "done", at: AT });
    expect(forMinor(detail, older)).toEqual({
      type: "run_detail",
      opId: "op-1",
      runId: "run-1",
      title: "Finding flights",
      steps: [{ stepId: "s1", state: "done", label: "Reading example.com", at: AT }],
      startedAt: AT,
    });
    // A frame that holds none of them is left as it is.
    const plain: ServerFrame = { type: "run_update", runId: "run-1", state: "running", label: "Reading", progress: 40, site: "example.com", open: true };
    expect(forMinor(plain, older)).toEqual(plain);
    expect(forMinor(plain, 36)).not.toHaveProperty("open");
  });

  it("hold a question of up to 600 characters and only while the run waits, a summary of up to 160 (to this minor), and Sparks as a whole number", () => {
    const update = (more: object): ServerFrame => ({ type: "run_update", runId: "run-1", state: "waiting", ...more }) as ServerFrame;
    expect(() => encodeServerFrame(update({ question: "q".repeat(600) }), RUN_HELPERS_MINOR)).not.toThrow();
    for (const bad of [update({ question: "q".repeat(601) }), update({ question: "" }), update({ sparks: -1 }), update({ sparks: 1.5 })]) {
      expect(() => encodeServerFrame(bad, RUN_HELPERS_MINOR)).toThrow(FrameError);
    }
    expect(() => encodeServerFrame({ ...update({ question: "Window?" }), state: "running" } as ServerFrame, RUN_HELPERS_MINOR)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...end, summary: "s".repeat(160) } as ServerFrame, RUN_HELPERS_MINOR)).not.toThrow();
    // over 160 a connection of this minor is sent no summary at all (run-summary.test.ts): a summary is never cut
    expect(forMinor({ ...end, summary: "s".repeat(161) } as ServerFrame, RUN_HELPERS_MINOR)).not.toHaveProperty("summary");
    expect(() => encodeServerFrame({ ...step, kind: "walk" } as unknown as ServerFrame, RUN_HELPERS_MINOR)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...step, site: "not a site" } as ServerFrame, RUN_HELPERS_MINOR)).toThrow(FrameError);
  });

  it("name each helper of a run once, at most 8", () => {
    const named = (helpers: string[]): ServerFrame => ({ ...detail, helpers }) as ServerFrame;
    expect(() => encodeServerFrame(named(Array.from({ length: 8 }, (_, index) => `run-${index}`)), RUN_HELPERS_MINOR)).not.toThrow();
    expect(() => encodeServerFrame(named(Array.from({ length: 9 }, (_, index) => `run-${index}`)), RUN_HELPERS_MINOR)).toThrow(FrameError);
    expect(() => encodeServerFrame(named(["run-2", "run-2"]), RUN_HELPERS_MINOR)).toThrow(FrameError);
  });
});

/** A session of the helpers' minor, its sync over, and a way to feed it frames and hear its events. */
function opened(): { readonly chat: ChatSession; readonly feed: (...frames: ServerFrame[]) => { readonly kind: string }[] } {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  const feed = (...frames: ServerFrame[]) => frames.flatMap((frame) => chat.received(encodeServerFrame(frame, SESSION_MINOR)).events);
  feed({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return { chat, feed };
}

describe("the clients' session and a helper", () => {
  it("holds the helper it works for, its question while it waits, its steps' kinds and sites, and the Sparks it has used", () => {
    const { chat, feed } = opened();
    feed({ type: "run_start", runId: "run-1", title: "Finding flights", at: AT, thread: "side-1" }, start);
    expect(chat.runs.get("run-2")).toMatchObject({ parent: "run-1" });
    feed(step, asking);
    expect(chat.runs.get("run-1")).toMatchObject({ state: "waiting", question: "Window or aisle?", sparks: 4200, thread: "side-1" });
    expect(chat.runs.get("run-1")?.steps).toEqual([
      { stepId: "s1", state: "running", label: "Reading example.com", at: AT, kind: "read", site: "example.com" },
    ]);
    // Going on takes the question away; the Sparks it used stay, and never go down.
    feed({ type: "run_update", runId: "run-1", state: "running" }, { type: "run_update", runId: "run-1", state: "running", sparks: 100 });
    const held = chat.runs.get("run-1");
    expect(held).toMatchObject({ state: "running", sparks: 4200 });
    expect(held).not.toHaveProperty("question");
    feed({ type: "run_update", runId: "run-1", state: "running", sparks: 5000 });
    expect(chat.runs.get("run-1")).toMatchObject({ sparks: 5000 });
  });

  it("tells a repeated update once, and tells one that changes only the question or the Sparks", () => {
    const { feed } = opened();
    feed({ type: "run_start", runId: "run-1", title: "Finding flights", at: AT });
    expect(feed(asking).map((event) => event.kind)).toEqual(["run_update"]);
    expect(feed(asking)).toEqual([]);
    expect(feed({ ...asking, question: "Window, aisle or middle?" } as ServerFrame).map((event) => event.kind)).toEqual(["run_update"]);
    expect(feed({ ...asking, question: "Window, aisle or middle?", sparks: 4300 } as ServerFrame).map((event) => event.kind)).toEqual(["run_update"]);
  });

  it("gives the end its summary and the most Sparks it heard", () => {
    const { chat, feed } = opened();
    feed({ type: "run_start", runId: "run-1", title: "Finding flights", at: AT }, asking);
    const [ended] = feed({ ...end, sparks: 100 } as ServerFrame);
    expect(ended).toMatchObject({ kind: "run_end", outcome: "done", summary: "Two direct flights.", sparks: 4200 });
    expect(chat.runs.has("run-1")).toBe(false);
  });

  it("puts the person's words (rule 790) before the step the run began after they were sent, and last when it began before", () => {
    const { chat, feed } = opened();
    const at = (n: number) => AT + n;
    feed(
      { type: "run_start", runId: "run-1", title: "Finding flights", at: AT },
      { type: "run_step", runId: "run-1", stepId: "s1", state: "running", label: "Searching", at: at(1) },
      { type: "run_step", runId: "run-1", stepId: "s1", state: "done", label: "Searching", at: at(5) },
      { type: "run_step", runId: "run-1", stepId: "s2", state: "running", label: "Rechecking", at: at(5) },
      { type: "run_step", runId: "run-1", stepId: "s3", state: "done", label: "Only after 10am", at: at(3), kind: "steer" },
      { type: "run_step", runId: "run-1", stepId: "s4", state: "done", label: "Window seats", at: at(9), kind: "told" },
    );
    expect(chat.runs.get("run-1")?.steps?.map((each) => each.label)).toEqual(["Searching", "Only after 10am", "Rechecking", "Window seats"]);
    // The same step again, reworded, stays where it is (rule 790's forgetting).
    feed({ type: "run_step", runId: "run-1", stepId: "s3", state: "done", label: "Deleted message", at: at(3), kind: "steer" });
    expect(chat.runs.get("run-1")?.steps?.map((each) => each.label)).toEqual(["Searching", "Deleted message", "Rechecking", "Window seats"]);
  });
});
