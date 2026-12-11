// A task's step says what it was given and what came back (client protocol 1.256, rules 322 and 849): `call` and `result` on a `run_step` and on a
// `run_detail`'s steps, told to no connection below the minor, and never on words that reached the run; and a `wrote` step, a message the task wrote to your
// Sylo, whole in `words`, which a connection below the minor reads as a plain step.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { MAX_STEP_CALL, MAX_STEP_RESULT, MAX_STEP_WORDS, MAX_STEP_WROTE, PROTOCOL_MINOR, type ServerFrame, STEP_CALLS_MINOR } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 6, 9, 0, 0);

const detail = (steps: Extract<ServerFrame, { type: "run_detail" }>["steps"]): ServerFrame => ({
  type: "run_detail",
  opId: "op-1",
  runId: "run-1",
  title: "Flights",
  startedAt: AT,
  steps,
});
const searched = {
  stepId: "s1",
  state: "done" as const,
  label: "I’m searching the web",
  at: AT,
  kind: "search" as const,
  call: 'sylo web search --query "cheap flights OAK LIS"',
  result: "Kayak: OAK to LIS · Google Flights",
};

describe("the step calls' minor", () => {
  it("is above the step history, and the codec, the session and the server speak it", () => {
    expect(STEP_CALLS_MINOR).toBe(256);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(STEP_CALLS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(STEP_CALLS_MINOR);
  });

  it("carries a call and its result on a detail's step and on a live step, to a connection that has them", () => {
    const frame = detail([searched]);
    expect(decodeServerFrame(encodeServerFrame(frame, STEP_CALLS_MINOR))).toMatchObject({ ok: true, frame });
    const live: ServerFrame = { type: "run_step", runId: "run-1", ...searched };
    expect(decodeServerFrame(encodeServerFrame(live, STEP_CALLS_MINOR))).toMatchObject({ ok: true, frame: live });
  });

  it("writes them for no connection below the minor", () => {
    const below = (frame: ServerFrame) => JSON.parse(encodeServerFrame(frame, STEP_CALLS_MINOR - 1));
    expect(below(detail([searched])).steps[0]).not.toHaveProperty("call");
    expect(below(detail([searched])).steps[0]).not.toHaveProperty("result");
    expect(below(detail([searched])).steps[0]).toMatchObject({ stepId: "s1", label: "I’m searching the web" });
    const live: ServerFrame = { type: "run_step", runId: "run-1", ...searched };
    expect(below(live)).not.toHaveProperty("call");
    expect(below(live)).not.toHaveProperty("result");
  });

  it("refuses a call or a result on words that reached the run, and one longer than the limits", () => {
    const words = { stepId: "s2", state: "done" as const, label: "Only weekdays", at: AT, kind: "steer" as const };
    const write = (steps: Parameters<typeof detail>[0]) => () => encodeServerFrame(detail(steps), STEP_CALLS_MINOR);
    expect(write([{ ...words, call: "x" }])).toThrow();
    expect(write([{ ...words, result: "x" }])).toThrow();
    expect(write([{ ...searched, call: "c".repeat(MAX_STEP_CALL + 1) }])).toThrow();
    expect(write([{ ...searched, result: "r".repeat(MAX_STEP_RESULT + 1) }])).toThrow();
    expect(decodeServerFrame(write([{ ...searched, call: "c".repeat(MAX_STEP_CALL), result: "r".repeat(MAX_STEP_RESULT) }])())).toMatchObject({ ok: true });
  });

  it("hands a live step's call and result on with the step, and a step that comes again with another result as a change", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    const feed = (frame: ServerFrame) => chat.received(encodeServerFrame(frame, STEP_CALLS_MINOR));
    feed({ type: "welcome", minor: STEP_CALLS_MINOR, latestSeq: 0, serverMinor: STEP_CALLS_MINOR });
    feed({ type: "presence", state: "idle", since: AT });
    feed({ type: "run_start", runId: "run-1", title: "Flights", at: AT });
    const { call } = searched;
    const running: ServerFrame = { type: "run_step", runId: "run-1", stepId: "s1", state: "running", label: searched.label, at: AT, kind: "search", call };
    expect(feed(running).events).toMatchObject([{ kind: "run_update", run: { steps: [{ stepId: "s1", call }] } }]);
    const done: ServerFrame = { ...running, state: "done", result: searched.result };
    expect(feed(done).events).toMatchObject([{ kind: "run_update", run: { steps: [{ stepId: "s1", state: "done", call, result: searched.result }] } }]);
    expect(feed(done).events).toEqual([]);
  });

  describe("a message the task wrote to your Sylo", () => {
    const report = "Two direct flights: 07:10 and 09:45.\n\nThe 07:10 is the cheaper, at 95 euros.\n\tBook it by Friday.";
    const wrote = { stepId: "w3", state: "done" as const, label: "Two direct flights: 07:10 and 09:45.", at: AT, kind: "wrote" as const, words: report };
    const write =
      (steps: Parameters<typeof detail>[0], minor = STEP_CALLS_MINOR) =>
      () =>
        encodeServerFrame(detail(steps), minor);

    it("is a step of kind wrote, its paragraphs kept in `words`, on a detail and live", () => {
      expect(decodeServerFrame(write([wrote])())).toMatchObject({ ok: true, frame: detail([wrote]) });
      const live: ServerFrame = { type: "run_step", runId: "run-1", ...wrote };
      expect(decodeServerFrame(encodeServerFrame(live, STEP_CALLS_MINOR))).toMatchObject({ ok: true, frame: live });
    });

    it("may be as long as MAX_STEP_WROTE, where a steer's whole words are one line of at most MAX_STEP_WORDS", () => {
      expect(write([{ ...wrote, words: "w".repeat(MAX_STEP_WROTE) }])).not.toThrow();
      expect(write([{ ...wrote, words: "w".repeat(MAX_STEP_WROTE + 1) }])).toThrow();
      const steer = { stepId: "s2", state: "done" as const, label: "Only weekdays", at: AT, kind: "steer" as const };
      expect(write([{ ...steer, words: "w".repeat(MAX_STEP_WORDS) }])).not.toThrow();
      expect(write([{ ...steer, words: "w".repeat(MAX_STEP_WORDS + 1) }])).toThrow();
      expect(write([{ ...steer, words: "two\nlines" }])).toThrow();
    });

    it("holds no control character but a line break and a tab, no call or result, and no words of an ordinary step", () => {
      expect(write([{ ...wrote, words: "a\u0007b" }])).toThrow();
      expect(write([{ ...wrote, call: "x" }])).toThrow();
      expect(write([{ ...wrote, result: "x" }])).toThrow();
      expect(write([{ ...searched, words: "not words" }])).toThrow();
    });

    it("is a plain step, without its kind and its whole words, to a connection below the minor", () => {
      const below = JSON.parse(write([wrote], STEP_CALLS_MINOR - 1)());
      expect(below.steps[0]).toEqual({ stepId: "w3", state: "done", label: wrote.label, at: AT });
      const live = JSON.parse(encodeServerFrame({ type: "run_step", runId: "run-1", ...wrote }, STEP_CALLS_MINOR - 1));
      expect(live).not.toHaveProperty("kind");
      expect(live).not.toHaveProperty("words");
    });

    it("stands among the steps a session holds, in the order it came", () => {
      const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
      chat.connected();
      const feed = (frame: ServerFrame) => chat.received(encodeServerFrame(frame, STEP_CALLS_MINOR));
      feed({ type: "welcome", minor: STEP_CALLS_MINOR, latestSeq: 0, serverMinor: STEP_CALLS_MINOR });
      feed({ type: "presence", state: "idle", since: AT });
      feed({ type: "run_start", runId: "run-1", title: "Flights", at: AT });
      feed({ type: "run_step", runId: "run-1", ...searched });
      const events = feed({ type: "run_step", runId: "run-1", ...wrote }).events;
      expect(events).toMatchObject([{ kind: "run_update", run: { steps: [{ stepId: "s1" }, { stepId: "w3", kind: "wrote", words: report }] } }]);
    });
  });
});
