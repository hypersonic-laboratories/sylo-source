// A task's whole history of steps (client protocol 1.228, rules 322, 790 and 849): the session asks for the steps older than one it holds only on a
// connection that has them, and reads an answer that says older ones remain.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { PROTOCOL_MINOR, type ServerFrame, STEP_HISTORY_MINOR } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 3, 9, 0, 0);

function opened(minor: number): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  const feed = (frame: ServerFrame) => chat.received(encodeServerFrame(frame, minor));
  feed({ type: "welcome", minor, latestSeq: 0, serverMinor: minor });
  feed({ type: "presence", state: "idle", since: AT });
  return chat;
}

describe("the step history's minor", () => {
  it("is 228, and the codec, the session and the server speak it", () => {
    expect(STEP_HISTORY_MINOR).toBe(228);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(STEP_HISTORY_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(STEP_HISTORY_MINOR);
  });

  it("asks for the steps older than one it holds, and for the latest without it", () => {
    const chat = opened(STEP_HISTORY_MINOR);
    expect(chat.readRunDetail("op-1", "run-1").frames.map((text) => JSON.parse(text))).toMatchObject([
      { type: "run_detail_get", opId: "op-1", runId: "run-1" },
    ]);
    expect(chat.readRunDetail("op-2", "run-1", "s51").frames.map((text) => JSON.parse(text))).toMatchObject([
      { type: "run_detail_get", opId: "op-2", runId: "run-1", before: "s51" },
    ]);
  });

  it("sends no older-steps ask below the minor, and says it is unsupported", () => {
    const chat = opened(STEP_HISTORY_MINOR - 1);
    const step = chat.readRunDetail("op-2", "run-1", "s51");
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "journal_result", opId: "op-2", outcome: "unsupported" }]);
    expect(chat.readRunDetail("op-3", "run-1").frames).toHaveLength(1);
  });

  it("hands on a page that says older steps remain", () => {
    const chat = opened(STEP_HISTORY_MINOR);
    chat.readRunDetail("op-1", "run-1");
    const page: ServerFrame = {
      type: "run_detail",
      opId: "op-1",
      runId: "run-1",
      title: "Headlines",
      startedAt: AT,
      earlier: true,
      steps: [{ stepId: "m9", state: "done", label: "Clicked “Sign in”", at: AT, kind: "other", detail: "example.com/login" }],
    };
    expect(chat.received(encodeServerFrame(page, STEP_HISTORY_MINOR)).events).toMatchObject([{ kind: "run_detail", opId: "op-1", detail: { earlier: true } }]);
  });

  it("hands on a live step of words with the whole of them, and a step of the same label with other words as a new one", () => {
    const chat = opened(STEP_HISTORY_MINOR);
    const whole = "No overnight flights, and a window seat if there is one, and nothing that lands after eleven at night either";
    const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Lisbon", at: AT };
    chat.received(encodeServerFrame(start, STEP_HISTORY_MINOR));
    const told = (words: string): ServerFrame => ({
      type: "run_step",
      runId: "run-1",
      stepId: "m1",
      state: "done",
      label: "No overnight flights, and a window seat if there is one, and nothing that lands…",
      at: AT,
      kind: "told",
      words,
    });
    expect(chat.received(encodeServerFrame(told(whole), STEP_HISTORY_MINOR)).events).toMatchObject([
      { kind: "run_update", run: { steps: [{ stepId: "m1", kind: "told", words: whole }] } },
    ]);
    // the same words again change nothing; other words under the same step are heard
    expect(chat.received(encodeServerFrame(told(whole), STEP_HISTORY_MINOR)).events).toEqual([]);
    expect(chat.received(encodeServerFrame(told(`${whole}, please`), STEP_HISTORY_MINOR)).events).toHaveLength(1);
  });

  it("refuses whole words on a step that is not words that reached the run", () => {
    const step: ServerFrame = {
      type: "run_step",
      runId: "run-1",
      stepId: "m1",
      state: "done",
      label: "Only after 10am",
      at: AT,
      kind: "steer",
      words: "Only after 10am please",
    };
    expect(decodeServerFrame(encodeServerFrame(step))).toMatchObject({ ok: true, frame: { type: "run_step", words: "Only after 10am please" } });
    const { kind: _, ...plain } = JSON.parse(encodeServerFrame(step));
    expect(decodeServerFrame(JSON.stringify(plain)).ok).toBe(false);
  });

  it("sends the whole words to no connection below the minor, in a live step or a run's detail", () => {
    const step: ServerFrame = {
      type: "run_step",
      runId: "run-1",
      stepId: "m1",
      state: "done",
      label: "Window seat…",
      at: AT,
      kind: "told",
      words: "Window seat if there is one",
    };
    expect(JSON.parse(encodeServerFrame(step, STEP_HISTORY_MINOR - 1))).not.toHaveProperty("words");
    expect(JSON.parse(encodeServerFrame(step, STEP_HISTORY_MINOR))).toHaveProperty("words", "Window seat if there is one");
    const detail: ServerFrame = {
      type: "run_detail",
      opId: "op-1",
      runId: "run-1",
      title: "Lisbon",
      startedAt: AT,
      steps: [{ stepId: "m1", state: "done", label: "Window seat…", at: AT, kind: "told", words: "Window seat if there is one" }],
    };
    expect(JSON.parse(encodeServerFrame(detail, STEP_HISTORY_MINOR - 1)).steps[0]).not.toHaveProperty("words");
    expect(JSON.parse(encodeServerFrame(detail, STEP_HISTORY_MINOR)).steps[0]).toHaveProperty("words");
  });
});

// The rules this minor amends name it, and a rule that names a minor of this age by a number goes stale at the next renumbering (rules 322 and 849 once said
// "223 or less" and "to 1.223" after the minor had moved to 226). Which rules are this minor's is what its own changelog row says ("rules 322, 790 and 849
// amended in place"), so no rule number is written here: a minor such a rule names must be this one's or one whose own row names that rule too (a later change
// that amends the rule takes a minor and says so in its row), and a minor from 200 up is never named as "N or less" or "to 1.N", which is the form that goes stale.
describe("the spec's rules this minor amends", () => {
  const root = new URL("../../../../", import.meta.url);
  const spec = readFileSync(new URL("docs/specs/client-protocol/v1.md", root), "utf8");
  const rows = new Map([...spec.matchAll(/^\|\s*1\.(\d+)\s*\|.*$/gmu)].map((m) => [Number(m[1]), m[0]]));
  const mine = rows.get(STEP_HISTORY_MINOR) ?? "";
  const amended = [...(mine.match(/\(rules ([^;)]*?) amended in place/u)?.[1] ?? "").matchAll(/\d+/gu)].map((m) => Number(m[0]));
  const rule = (n: number) => {
    const start = spec.search(new RegExp(`^[ \\t]*${n}\\. \\*\\*`, "mu"));
    expect(start, `rule ${n} is in the spec`).toBeGreaterThanOrEqual(0);
    const from = spec.indexOf("**", start) + 2; // past this rule's own number
    const next = spec.slice(from).search(/^[ \t]*\d+\. \*\*/mu);
    return spec.slice(start, next < 0 ? undefined : from + next);
  };

  it("has a changelog row that names the rules it amends", () => {
    expect(amended.length, "the row says which rules it amends in place").toBeGreaterThan(0);
  });

  /** What a rule says of the minors it names, one finding for each that goes stale. */
  const stale = (n: number): string[] => {
    const found: string[] = [];
    for (const m of rule(n).matchAll(/\b(?:1\.|minor )(\d{3})\b(?: or less)?|\bto 1\.(\d{3})\b/gu)) {
      const minor = Number(m[1] ?? m[2]);
      const amends = new RegExp(`\\b${n}\\b`, "u").test(rows.get(minor) ?? "");
      if (/ or less$/u.test(m[0]) || m[0].startsWith("to ")) {
        found.push(`rule ${n}: "${m[0]}" is a number that goes stale; say "below 1.N"`);
      } else if (minor !== STEP_HISTORY_MINOR && !amends) {
        found.push(`rule ${n}: names 1.${minor}, whose row does not amend it`);
      }
    }
    return found;
  };

  it("names, in those rules, only minors that are this one's or amended the rule too, and never as 'N or less'", () => {
    expect(amended.flatMap(stale)).toEqual([]);
  });
});
