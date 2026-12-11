// `--import-history` at the session: the frames it sends are a deep import's as the protocol's own codec takes them from a connection that said `history_import`
// (and refuses them from one that did not), in the app's windows of parts; then the import is followed on its source to its end, carried on when it stops for
// its allowance, and summed up in one line that holds no word of the history.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeServerFrame, receiveClientFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ListedSource, ServerFrame, SourceImportFrame } from "@sylo/protocol/client/frames";
import { parseHistory } from "@sylo/protocol/client/history";
import { ChatSession, type Step } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { type HistoryFile, historyOfFile } from "./history-file.ts";
import { HISTORY_WINDOW, HISTORY_WINDOW_MS, HistoryImport, SOURCE_POLL_MS, summaryIn, summaryLine } from "./history-import.ts";

const SAID = { minor: CAPS_MINOR, caps: new Set(["history_import"]) };
const STORE = "store-a";
const SOURCE = "AAAAAAAAAAAAAAAAAAAAAA";
const AT = Date.UTC(2026, 10, 26, 9, 0, 0);

const small: HistoryFile = {
  conversations: [
    {
      day: "2023-05-20",
      messages: [
        { role: "person", text: "I adopted a beagle last week and called her Juno." },
        { role: "other", text: "Congratulations on Juno!" },
        { role: "person", text: "Any tips for crate training?" },
      ],
    },
    { day: "2023-05-22", messages: [{ role: "person", text: "I enjoy long walks by the canal." }] },
  ],
};

interface Rig {
  readonly session: ChatSession;
  readonly work: HistoryImport;
  /** Every frame the import had the connection send, decoded as a server decodes a client's. */
  readonly sent: ClientFrame[];
  readonly said: string[];
  /** What it set to run later, by its delay; `run` runs the earliest of a delay and takes it off. */
  readonly later: { ms: number; task: () => void }[];
  clock: number;
  /** A frame from your Sylo, heard by the session and then by the import. */
  hear(frame: ServerFrame): void;
  run(ms: number): void;
}

function rig(
  history: HistoryFile,
  options: { readonly shouldWait?: boolean; readonly carryOn?: number; readonly caps?: readonly string[]; readonly answered?: boolean } = {},
): Rig {
  let ids = 0;
  const idOf = (prefix: string) => (): string => {
    ids += 1;
    return `${prefix}-${ids}`;
  };
  const session = new ChatSession({ afterSeq: 0, now: () => AT, newId: idOf("id"), caps: ["history_import", "history_replies"] });
  const sent: ClientFrame[] = [];
  const said: string[] = [];
  const later: Rig["later"] = [];
  const state = { clock: AT };
  const apply = (step: Step): void => {
    for (const wire of step.frames) {
      const received = receiveClientFrame("open", wire, { role: "client", ...SAID });
      if (!received.ok) {
        throw new Error(`the codec refused a frame the import sent: ${received.code}`);
      }
      sent.push(received.frame);
    }
    work.heard(step);
  };
  const work = new HistoryImport({
    session,
    apply,
    history: historyOfFile(history),
    ...(options.answered === true ? { answered: historyOfFile(history, { answers: true }) } : {}),
    shouldWait: options.shouldWait ?? true,
    carryOn: options.carryOn ?? 0,
    say: (lines) => said.push(...lines),
    newId: idOf("w"),
    now: () => state.clock,
    later: (task, ms) => {
      const entry = { ms, task };
      later.push(entry);
      return () => {
        const at = later.indexOf(entry);
        if (at >= 0) {
          later.splice(at, 1);
        }
      };
    },
  });
  const hear = (frame: ServerFrame): void => {
    const step = session.received(encodeServerFrame(frame, SAID));
    work.heard(step);
  };
  session.connected();
  const caps = options.caps ?? ["history_import"];
  for (const frame of [
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [...caps] } as ServerFrame,
    { type: "presence", state: "idle", since: 0 } as const,
    // The store marker, as a sync names it: what a read of a source and an op must name.
    { type: "notes", store: STORE, count: 0, changed: AT } as const,
    { type: "sources", store: STORE, count: 0, changed: AT } as const,
    { type: "pong" } as const,
  ]) {
    hear(frame);
  }
  return {
    session,
    work,
    sent,
    said,
    later,
    get clock() {
      return state.clock;
    },
    set clock(value: number) {
      state.clock = value;
    },
    hear,
    run: (ms) => {
      const at = later.findIndex((each) => each.ms === ms);
      const [waiting] = at < 0 ? [] : later.splice(at, 1);
      if (waiting === undefined) {
        throw new Error(`nothing waits ${ms} ms`);
      }
      waiting.task();
    },
  };
}

const parts = (sent: readonly ClientFrame[]): SourceImportFrame[] => sent.filter((frame): frame is SourceImportFrame => frame.type === "source_import");

function source(
  over: Partial<ListedSource["extraction"] & object> & { readonly version: number; readonly phase?: string; readonly paused?: string },
): ServerFrame {
  const { version, phase, paused, ...extraction } = over;
  const state = extraction.state ?? "reading";
  const done = state === "done";
  return {
    type: "source",
    source: SOURCE,
    kind: "import",
    at: AT,
    version,
    state: "kept",
    from: "file",
    recognised: "sure",
    facts: extraction.facts ?? 0,
    hasBody: true,
    extraction: {
      state,
      chunks: 3,
      done: done ? 3 : 1,
      facts: 0,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
      ...extraction,
      history: {
        phase: (done ? "done" : (phase ?? (paused === undefined ? "reading" : "paused"))) as "reading",
        from: "2023-05-20",
        to: "2023-05-22",
        messages: 3,
        read: done ? 3 : 1,
        ...(paused === undefined || done ? {} : { paused: paused as "sparks" }),
      },
    },
  } as ServerFrame;
}

describe("the frames of --import-history", () => {
  it("are a deep import's: source_import with history, the body in parts that put together are the body the protocol reads back", () => {
    const { sent, work } = rig(small);
    const frames = parts(sent);
    expect(frames).toHaveLength(1);
    const [first] = frames;
    expect(first).toMatchObject({ type: "source_import", from: "file", recognised: "sure", part: 1, parts: 1, history: true });
    const body = frames.map((frame) => frame.text).join("");
    expect(first?.total).toBe(Array.from(body).length);
    const parsed = parseHistory(body);
    expect(parsed.ok && parsed.header).toEqual({ history: 1, from: "file", messages: 3, conversations: 2 });
    expect(parsed.ok && parsed.lines[1]).toMatchObject({ t: "Any tips for crate training?", r: "Congratulations on Juno!" });
    expect(work.problem).toBeUndefined();
  });

  it("carry the other side's answers only to a Sylo whose welcome settled history_replies", () => {
    // Break: answers sent to a server whose parse would refuse the whole body for a member it does not know.
    const bodyOf = (sent: readonly ClientFrame[]) =>
      parseHistory(
        parts(sent)
          .map((frame) => frame.text)
          .join(""),
      );
    const taking = bodyOf(rig(small, { answered: true, caps: ["history_import", "history_replies"] }).sent);
    expect(taking.ok && taking.lines.map((line) => line.a)).toEqual(["Congratulations on Juno!", undefined, undefined]);
    const older = bodyOf(rig(small, { answered: true }).sent);
    expect(older.ok && older.lines.some((line) => line.a !== undefined)).toBe(false);
  });

  it("are refused by the codec on a connection that did not say history_import, and are never sent to a Sylo whose welcome did not settle it", () => {
    const { sent } = rig(small);
    const [frame] = parts(sent);
    const wire = JSON.stringify({ v: 1, ...frame });
    expect(receiveClientFrame("open", wire, { role: "client", ...SAID })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR, caps: new Set<string>() })).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });

    const older = rig(small, { caps: [] });
    expect(parts(older.sent)).toEqual([]);
    expect(older.work.problem).toBe("your Sylo doesn't take a history import on this connection (its welcome didn't say history_import)");
    expect(older.work.summary).toMatchObject({ state: "refused", cut: "unavailable", messages: 3 });
  });

  it("go in the app's windows: 500 parts at once and the rest a minute later, every part under one import", () => {
    // About 9.6 million characters of the person's words: over 600 parts of 16,000 code points.
    const big: HistoryFile = {
      conversations: [
        {
          messages: Array.from({ length: 2400 }, (_, each) => ({ role: "person" as const, text: `${each} ${"x".repeat(3990)}`, at: AT + each * 1000 })),
        },
      ],
    };
    const { sent, later, run } = rig(big);
    const first = parts(sent);
    const total = first[0]?.parts ?? 0;
    expect(total).toBeGreaterThan(HISTORY_WINDOW);
    expect(first).toHaveLength(HISTORY_WINDOW);
    expect(first.map((frame) => frame.part)).toEqual(Array.from({ length: HISTORY_WINDOW }, (_, at) => at + 1));
    expect(later.map((entry) => entry.ms)).toEqual([HISTORY_WINDOW_MS]);
    run(HISTORY_WINDOW_MS);
    const all = parts(sent);
    expect(all).toHaveLength(total);
    expect(new Set(all.map((frame) => frame.import)).size).toBe(1);
    expect(new Set(all.map((frame) => frame.opId)).size).toBe(total);
    expect(all.at(-1)?.part).toBe(total);
  }, 60_000);
});

describe("an import followed to its end", () => {
  const taken = (test: Rig, over: Partial<ServerFrame> = {}): void => {
    const [frame] = parts(test.sent);
    test.hear({ type: "source_import_result", opId: frame?.opId ?? "", outcome: "done", received: 1, source: SOURCE, store: STORE, ...over } as ServerFrame);
  };

  it("leaves once the body is taken when it is not waited for", () => {
    const test = rig(small, { shouldWait: false });
    expect(test.work.isDone).toBe(false);
    taken(test);
    expect(test.work.isDone).toBe(true);
    expect(test.work.summary).toMatchObject({ state: "sent", source: SOURCE, messages: 3, conversations: 2, parts: 1, carriedOn: 0 });
    expect(test.sent.some((frame) => frame.type === "source_get")).toBe(false);
  });

  it("waits for your Sylo to read it, asking for the source beside the frames it is sent, and says the counts when it is done", () => {
    const test = rig(small);
    taken(test);
    expect(test.work.isDone).toBe(false);
    expect(test.sent.filter((frame) => frame.type === "source_get")).toHaveLength(1);
    expect(test.later.map((entry) => entry.ms)).toEqual([SOURCE_POLL_MS]);
    test.hear(source({ version: 2 }));
    expect(test.work.waitingFor).toBe("your Sylo to read the history");
    test.hear(source({ version: 3, paused: "sparks" }));
    expect(test.work.waitingFor).toBe("your Sylo to read the history (it waits: sparks)");
    expect(test.work.summary).toMatchObject({ state: "timeout", paused: "sparks", phase: "paused" });
    // The poll asks again, and an older telling never replaces a newer one.
    test.run(SOURCE_POLL_MS);
    expect(test.sent.filter((frame) => frame.type === "source_get")).toHaveLength(2);
    test.hear(source({ version: 2 }));
    expect(test.work.summary.paused).toBe("sparks");
    test.clock = AT + 93_400;
    test.hear(source({ version: 9, state: "done", facts: 4, same: 1, dropped: 2 }));
    expect(test.work.isDone).toBe(true);
    expect(test.work.problem).toBeUndefined();
    expect(test.work.summary).toEqual({
      state: "done",
      source: SOURCE,
      messages: 3,
      conversations: 2,
      parts: 1,
      facts: 4,
      same: 1,
      dropped: 2,
      read: 3,
      firstDay: "2023-05-20",
      lastDay: "2023-05-22",
      days: 2,
      phase: "done",
      carriedOn: 0,
      seconds: 93.4,
    });
    expect(test.later).toEqual([]);
  });

  it("ends with the code when your Sylo refuses the body, and with the cut when it stops reading", () => {
    const refused = rig(small);
    const [frame] = parts(refused.sent);
    refused.hear({ type: "source_import_result", opId: frame?.opId ?? "", outcome: "refused", code: "too_many" });
    expect(refused.work.problem).toBe("your Sylo didn't take the history (too_many)");
    expect(refused.work.summary).toMatchObject({ state: "refused", cut: "too_many" });

    const stopped = rig(small);
    taken(stopped);
    stopped.hear(source({ version: 4, state: "stopped", cut: "spend", facts: 2 }));
    expect(stopped.work.problem).toBe("your Sylo stopped reading the history (spend)");
    expect(stopped.work.summary).toMatchObject({ state: "stopped", cut: "spend", facts: 2, carriedOn: 0 });
    expect(stopped.sent.some((sent) => sent.type === "source_resume")).toBe(false);
  });

  it("carries an import stopped for its allowance on as Carry on does, once for each stop, and no more than it was told", () => {
    const test = rig(small, { carryOn: 1 });
    taken(test);
    test.hear(source({ version: 4, state: "stopped", cut: "spend", facts: 2 }));
    const resumes = (): ClientFrame[] => test.sent.filter((frame) => frame.type === "source_resume");
    expect(resumes()).toHaveLength(1);
    expect(resumes()[0]).toMatchObject({ type: "source_resume", store: STORE, source: SOURCE });
    expect(test.work.waitingFor).toBe("your Sylo to carry the import on");
    const [resume] = resumes();
    test.hear({ type: "note_result", opId: resume?.type === "source_resume" ? resume.opId : "", outcome: "done" });
    // The same stop told again (the poll's answer, before the reading moved) is no new stop.
    test.hear(source({ version: 4, state: "stopped", cut: "spend", facts: 2 }));
    expect(resumes()).toHaveLength(1);
    expect(test.work.problem).toBeUndefined();
    test.hear(source({ version: 5 }));
    // A second stop for the allowance is past what it was told to carry on.
    test.hear(source({ version: 7, state: "stopped", cut: "spend", facts: 3 }));
    expect(resumes()).toHaveLength(1);
    expect(test.work.summary).toMatchObject({ state: "stopped", cut: "spend", facts: 3, carriedOn: 1 });
  });

  it("says its end in one line the bench reads back, with counts and days and no word of the history", () => {
    const test = rig(small);
    taken(test);
    test.hear(source({ version: 9, state: "done", facts: 4 }));
    const line = summaryLine(test.work.summary);
    expect(line.startsWith('{"history_import":{"state":"done"')).toBe(true);
    for (const word of ["beagle", "Juno", "canal", "crate"]) {
      expect(line).not.toContain(word);
    }
    expect(summaryIn(`· bringing in 3 messages\n${line}\n`)).toEqual(test.work.summary);
    expect(summaryIn("· nothing\n! timed out\n")).toBeUndefined();
    expect(summaryIn('{"history_import":{"state":"finished"}}\n')).toBeUndefined();
  });
});
