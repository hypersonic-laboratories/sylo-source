import { type CardFrame, presenceStates } from "@sylo/protocol/client/frames";
import { type ChatEvent, ChatSession } from "@sylo/protocol/client/session";
import { STAGING_EDGE_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { cardLines, eventLines, newsOf, plain, printable, promptText, statusLines, streamStyle, streamTail } from "./render.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const render = { paint: plain, shouldShowAcks: true };
const target = { host: STAGING_EDGE_HOST, user: "dev-test", tokenSource: "the token for dev-test in /home/someone/.sylo/dev-tokens-staging.json" };
// The words the copy lint keeps out of what people read.
const BANNED = /\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?)\b/i;
const run = { runId: "run-1", title: "Finding dentists", state: "running", startedAt: AT } as const;
const card: CardFrame = {
  type: "card",
  cardId: "card-1",
  kind: "choice",
  state: "open",
  title: "Which day suits you?",
  note: "Both have slots after 5.",
  options: [
    { id: "tue", label: "Tuesday" },
    { id: "sat", label: "Saturday" },
  ],
  multiple: false,
};

describe("what the terminal shows", () => {
  it("says what an ended run did, each step with its call and masked result, as a replay reads it", () => {
    const detail: Extract<ChatEvent, { kind: "run_detail" }>["detail"] = {
      type: "run_detail",
      opId: "op-1",
      runId: "run-1",
      title: "Word count",
      startedAt: AT,
      steps: [
        { stepId: "s1", state: "done", label: "Write a whole text file in ~/Sylo on Sylo's computer", at: AT, call: "write wc.py", result: "wrote 120 bytes" },
        {
          stepId: "s2",
          state: "failed",
          label: "Run a command or program on Sylo's computer",
          at: AT + 1,
          call: "python3 wc.py",
          result: "token [a secret, hidden]",
        },
      ],
    };
    expect(eventLines({ kind: "run_detail", opId: "op-1", detail }, render)).toEqual([
      "· steps of Word count",
      "·   done: Write a whole text file in ~/Sylo on Sylo's computer",
      "·     call: write wc.py",
      "·     result: wrote 120 bytes",
      "·   failed: Run a command or program on Sylo's computer",
      "·     call: python3 wc.py",
      "·     result: token [a secret, hidden]",
    ]);
  });

  it("names all six presence states as your Sylo's", () => {
    const lines = presenceStates.map((state) => eventLines({ kind: "presence", presence: { type: "presence", state, since: AT } }, render)[0]);
    expect(lines).toEqual([
      "· your Sylo is thinking",
      "· your Sylo needs you",
      "· your Sylo is making something",
      "· your Sylo is working on something",
      "· your Sylo is asleep",
      "· your Sylo is free",
    ]);
    const labelled = eventLines({ kind: "presence", presence: { type: "presence", state: "working", since: AT, label: "Checking flights" } }, render);
    expect(labelled).toEqual(["· your Sylo is working on something · Checking flights"]);
  });

  it("shows a step as it starts, again only if it fails, never its site's address", () => {
    const step = { type: "step", stepId: "step-1", kind: "search", label: "Searching the web for “tables”" } as const;
    const lines = (state: "running" | "done" | "failed") => eventLines({ kind: "step", step: { ...step, state } }, render);
    expect(lines("running")).toEqual(["· Searching the web for “tables”"]);
    expect(lines("done")).toEqual([]);
    expect(lines("failed")).toEqual(["· Searching the web for “tables”: that didn't work"]);
    expect(eventLines({ kind: "step", step: { ...step, state: "failed", code: "not_asked" } }, render)).toEqual([
      "· Searching the web for “tables”: that didn't work (not_asked)",
    ]);
  });

  it("shows each committed message under its seq, with who wrote it", () => {
    const lines = (message: Extract<ChatEvent, { kind: "message" }>["message"]) => eventLines({ kind: "message", message }, render);
    expect(lines({ type: "message", seq: 4, at: AT, from: "person", text: "Find a dentist", clientMessageId: "c-1" })).toEqual(["#4 you: Find a dentist"]);
    expect(lines({ type: "message", seq: 5, at: AT, from: "sylo", text: "On it.\nI'll look near work.", messageId: "m-1" })).toEqual([
      "#5 your Sylo: On it.",
      "   I'll look near work.",
    ]);
    expect(lines({ type: "message", seq: 6, at: AT, from: "person", text: "Saturdays", clientMessageId: "c-2", runId: "run-1" })).toEqual([
      "#6 you (to run run-1): Saturdays",
    ]);
  });

  it("numbers a card's options for /card and shows how it ended", () => {
    expect(cardLines(card, plain)).toEqual([
      "? Which day suits you? (card card-1)",
      "  Both have slots after 5.",
      "  1. Tuesday",
      "  2. Saturday",
      "  /card <number> picks one",
    ]);
    expect(cardLines({ ...card, state: "answered", chosen: ["sat"] }, plain)).toEqual(["· answered: Which day suits you? · Saturday"]);
    expect(cardLines({ ...card, state: "closed" }, plain)).toEqual(["· no longer asked: Which day suits you?"]);
  });

  it("shows presence in the prompt, and how many messages wait to be sent", () => {
    const session = new ChatSession({ afterSeq: 0, newId: () => "c-1" });
    expect(promptText(session, plain)).toBe("sleeping › ");
    session.send("are you there?");
    expect(promptText(session, plain)).toBe("sleeping · 1 to send › ");
    session.connected();
    session.received('{"v":1,"type":"welcome","minor":0,"latestSeq":0}');
    session.received('{"v":1,"type":"presence","state":"thinking","since":0}');
    expect(promptText(session, plain)).toBe("thinking · 1 sending › ");
  });

  it("lays out a streamed message as a committed one, with its seq at the end", () => {
    const style = streamStyle(plain);
    expect([style.head, style.continued, style.indent]).toEqual(["your Sylo: ", "your Sylo: …", "   "]);
    expect(streamTail({ type: "message", seq: 7, at: AT, from: "sylo", text: "Done.", messageId: "m-1", runId: "run-1" }, plain)).toBe(" #7 · run run-1");
  });

  it("keeps what your Sylo writes from moving the cursor or restyling the terminal", () => {
    // biome-ignore lint/security/noSecrets: text with control characters in it, and what's left of it, which only look random.
    const [written, kept] = ["one\r\ntwo\rthree\u001b[2J\u0007\u009b31m\tfour", "one\ntwo\nthree[2J31m\tfour"];
    expect(printable(written)).toBe(kept);
    const message = { type: "message", seq: 3, at: AT, from: "sylo", text: ["up", "\u001b[1A", "\r\n", "and on"].join(""), messageId: "m-1" } as const;
    expect(eventLines({ kind: "message", message }, render)).toEqual(["#3 your Sylo: up[1A", "   and on"]);
  });

  it("says quietly when your Sylo's history lags, and when it caught up", () => {
    expect(eventLines({ kind: "history", lagging: true, since: AT }, render)).toEqual([
      "· your Sylo can't reach where it keeps your history: it holds on to what you write, and history read elsewhere may lag until it can",
    ]);
    expect(eventLines({ kind: "history", lagging: false, since: AT }, render)).toEqual(["· your Sylo's history is caught up"]);
  });

  it("says what the person reacted to a message with, and when they took it back", () => {
    expect(eventLines({ kind: "reaction", reaction: { type: "reaction", seq: 4, at: AT, emoji: "👍" } }, render)).toEqual(["· you reacted 👍 to #4"]);
    expect(eventLines({ kind: "reaction", reaction: { type: "reaction", seq: 4, at: AT } }, render)).toEqual(["· your reaction on #4 was taken back"]);
  });

  it("says your Sylo's own reaction as your Sylo's, never as the person's, and none of those a sync repeats", () => {
    const reacted: ChatEvent = { kind: "sylo_reaction", reaction: { type: "reaction", seq: 4, at: AT, emoji: "❤️", from: "sylo" } };
    expect(eventLines(reacted, render)).toEqual(["· your Sylo reacted ❤️ to #4"]);
    expect(eventLines({ kind: "sylo_reaction", reaction: { type: "reaction", seq: 4, at: AT, from: "sylo" } }, render)).toEqual([
      "· your Sylo took its reaction to #4 back",
    ]);
    expect(newsOf([reacted], true)).toEqual([]);
    expect(newsOf([reacted], false)).toEqual([reacted]);
  });

  it("says a run's progress and its latest step (rules 277 and 280)", () => {
    const update: ChatEvent = {
      kind: "run_update",
      run: {
        runId: "run-1",
        title: "Adding memories",
        state: "running",
        startedAt: AT,
        progress: 40,
        steps: [{ stepId: "s-1", state: "running", label: "Filing them", at: AT }],
      },
    };
    expect(eventLines(update, render)).toEqual(["· Adding memories: going · 40% · Filing them (running)"]);
  });

  it("says the app a task is making, and how it ended (rule 172, run_app)", () => {
    const habits = { runId: "run-1", title: "Habit tracker", state: "running", startedAt: AT } as const;
    expect(eventLines({ kind: "run_update", run: { ...habits, app: { id: "a-habits", state: "building" } } }, render)).toEqual([
      "· Habit tracker: going · app a-habits: building",
    ]);
    const failed = { state: "failed", why: "No app was made" } as const;
    expect(eventLines({ kind: "run_end", run: { ...habits, app: failed }, outcome: "done", at: AT }, render)).toEqual([
      expect.stringMatching(/Habit tracker: done · app: failed \(No app was made\)$/u),
    ]);
  });

  it("says what a helper asks and the one line it found when it ends (rules 633 to 636)", () => {
    const helper = { runId: "run-1", title: "Checking flights", state: "waiting", startedAt: AT, question: "Window or aisle?" } as const;
    expect(eventLines({ kind: "run_update", run: helper }, render)).toEqual(["· Checking flights: waiting for you · asks: Window or aisle?"]);
    expect(eventLines({ kind: "run_end", run: helper, outcome: "done", at: AT, summary: "Two direct flights." }, render)).toEqual([
      expect.stringMatching(/^· Checking flights: .* · Two direct flights\.$/),
    ]);
  });

  it("says a reaction as it comes, but not the ones a sync repeats", () => {
    const reacted: ChatEvent = { kind: "reaction", reaction: { type: "reaction", seq: 4, at: AT, emoji: "👍" } };
    const message: ChatEvent = { kind: "message", message: { type: "message", seq: 5, at: AT, from: "sylo", text: "Done.", messageId: "m-5" } };
    expect(newsOf([reacted, message], true)).toEqual([message]);
    expect(newsOf([reacted, message], false)).toEqual([reacted, message]);
  });

  it("names where a refused token came from, never the token", () => {
    expect(statusLines({ kind: "refused", httpStatus: 401 }, target, plain)).toEqual([
      `! ${STAGING_EDGE_HOST} refused the token for dev-test in /home/someone/.sylo/dev-tokens-staging.json (HTTP 401)`,
    ]);
    expect(statusLines({ kind: "retrying", delayMs: 250, wasOpened: true, closeCode: 1001, httpStatus: undefined }, target, plain)).toEqual([
      "· your Sylo restarted; trying again in 0.3s",
    ]);
    expect(statusLines({ kind: "retrying", delayMs: 4000, wasOpened: false, closeCode: 1006, httpStatus: undefined }, target, plain)).toEqual([
      `· couldn't reach ${STAGING_EDGE_HOST}; trying again in 4.0s`,
    ]);
  });

  it("never calls your Sylo anything the copy lint refuses", () => {
    const events: ChatEvent[] = [
      ...presenceStates.map((state): ChatEvent => ({ kind: "presence", presence: { type: "presence", state, since: AT } })),
      { kind: "welcome", latestSeq: 3, isReset: true },
      { kind: "gap", missing: 2, before: 5 },
      { kind: "erased", thread: "side-1", seq: 6 },
      { kind: "history", lagging: true, since: AT },
      { kind: "history", lagging: false, since: AT },
      { kind: "reaction", reaction: { type: "reaction", seq: 4, at: AT, emoji: "👍" } },
      { kind: "reaction", reaction: { type: "reaction", seq: 4, at: AT } },
      { kind: "sylo_reaction", reaction: { type: "reaction", seq: 4, at: AT, emoji: "❤️", from: "sylo" } },
      { kind: "sylo_reaction", reaction: { type: "reaction", seq: 4, at: AT, from: "sylo" } },
      { kind: "acked", clientMessageId: "c-1", seq: 1 },
      { kind: "run_start", run },
      { kind: "run_update", run: { ...run, state: "waiting", label: "Needs you" } },
      { kind: "run_update", run: { ...run, progress: 40, steps: [{ stepId: "s-1", state: "running", label: "Filing them", at: AT }] } },
      { kind: "run_end", run, outcome: "failed", at: AT },
      { kind: "run_dropped", run },
      { kind: "card", card },
      { kind: "refused", code: "invalid_frame" },
      { kind: "unreadable", code: "malformed" },
      { kind: "outdated" },
      { kind: "steered_as_message" },
      { kind: "stop_sent", run },
      { kind: "stop_not_sent" },
      { kind: "host_not_sent", action: "pause" },
      ...(["empty", "too_long", "malformed", "no_run", "no_card", "bad_choice"] as const).map((problem): ChatEvent => ({ kind: "not_sent", problem })),
    ];
    const statuses = [
      { kind: "refused", httpStatus: 400 },
      { kind: "wrong_protocol" },
      ...[1000, 1001, 1002, 1006, 1008, 4000].map(
        (closeCode) => ({ kind: "retrying", delayMs: 1, wasOpened: true, closeCode, httpStatus: undefined }) as const,
      ),
    ] as const;
    const lines = [...events.flatMap((event) => eventLines(event, render)), ...statuses.flatMap((status) => statusLines(status, target, plain))];
    expect(lines.length).toBeGreaterThan(events.length);
    expect(lines.filter((line) => BANNED.test(line))).toEqual([]);
  });
});
