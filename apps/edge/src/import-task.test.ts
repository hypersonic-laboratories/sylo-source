// An import that is a task, in workerd (client protocol, rules 297 to 303): its run opens with the first op and moves with the lines and the
// filing, the server files on its own once the lines reach the total, a device that stops sending leaves the run waiting and then has what
// came filed, and a run the person stopped is left alone. The model and the runs are scripted; the notes are the real store.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { LABEL_CHUNK_LINES } from "@sylo/loop/import-labels";
import type { ExternalRuns, NewExternalRun } from "@sylo/loop/runs";
import type { KeepingRead, NoteStore } from "@sylo/loop/store";
import type { NoteOpFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { STALL_END_MS, STALL_LABEL_MS, titleOf } from "./import-task.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

const START = Date.UTC(2026, 9, 14, 12, 0, 0);

/** The runs as a host sees them: each call kept as a short line, with the progress each step reached. */
function scriptedRuns(): ExternalRuns & { readonly calls: string[]; readonly opened: NewExternalRun[] } {
  const going = new Set<string>();
  const gone = new Set<string>();
  const calls: string[] = [];
  const opened: NewExternalRun[] = [];
  return {
    calls,
    opened,
    open: async (request) => {
      if (going.has(request.runId) || gone.has(request.runId)) {
        return false;
      }
      going.add(request.runId);
      opened.push(request);
      calls.push(`open ${request.runId}`);
      return true;
    },
    step: async (_runId, label, percent) => {
      calls.push(`step ${label}${percent === undefined ? "" : ` ${percent}`}`);
    },
    hold: async (_runId, label) => {
      calls.push(`hold ${label ?? "none"}`);
    },
    end: async (runId, outcome) => {
      going.delete(runId);
      gone.add(runId);
      calls.push(`end ${outcome}`);
    },
    has: (runId) => going.has(runId),
    stop: async (runId) => {
      going.delete(runId);
      gone.add(runId);
    },
  };
}

interface Seen {
  readonly runs: ReturnType<typeof scriptedRuns>;
  readonly logs: string[];
  readonly failed: unknown[];
  readonly work: Promise<unknown>[];
  readonly woken: number[];
  readonly started: string[];
  readonly ended: { runId: string; kept: number; names: readonly string[] }[];
  readonly sent: ServerFrame[];
  readonly clock: { now: number };
}

async function settled(seen: Seen): Promise<void> {
  let count = -1;
  while (count !== seen.work.length) {
    count = seen.work.length;
    await Promise.all(seen.work);
  }
}

function answerNaming(...names: string[]): LabelModel {
  return async ({ user }): Promise<LabelAnswer> => {
    const lines = JSON.parse(user.match(/<lines>\n(.*)\n<\/lines>$/su)?.[1] ?? "[]") as string[];
    const proposals = lines.flatMap((line, at) => {
      const named = names.filter((name) => line.includes(name));
      return named.length === 0 ? [] : [{ n: at + 1, about: named.map((name) => ({ name, kind: "person" })) }];
    });
    return { text: JSON.stringify({ lines: proposals }), costUsd: 0.0004 };
  };
}

async function withDesk<T>(
  name: string,
  model: LabelModel | undefined,
  run: (desk: NotesDesk, seen: Seen, notes: NoteStore) => Promise<T>,
  options: { ready?: () => boolean; setting?: KeepingRead } = {},
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const seen: Seen = { runs: scriptedRuns(), logs: [], failed: [], work: [], woken: [], started: [], ended: [], sent: [], clock: { now: START } };
    const setting: KeepingRead = options.setting ?? { state: "default" };
    const notes = new PlainStore(state.storage, "local").notes;
    const host: NotesHost = {
      log: (event: LogEvent, fields: LogFields) => seen.logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      notes,
      keeping: async () => setting,
      now: () => seen.clock.now,
      ready: options.ready ?? (() => true),
      broadcast: (frame) => seen.sent.push(frame),
      sendTo: (_socket, frame) => seen.sent.push(frame),
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => seen.failed.push(error),
      labeller: () => model,
      keepAlive: (work) => seen.work.push(work),
      imports: {
        runs: () => seen.runs,
        wakeAt: (at) => seen.woken.push(at),
        started: (runId) => seen.started.push(runId),
        ended: (runId, kept, names) => seen.ended.push({ runId, kept, names }),
      },
    };
    return run(new NotesDesk(host), seen, notes);
  });
}

function socket(): WebSocket {
  return {} as WebSocket;
}

function importOp(opId: string, batch: string, lines: string[], total: number | undefined, from = "chatgpt"): NoteOpFrame {
  return { type: "notes_import", opId, batch, from, lines, ...(total === undefined ? {} : { task: true as const, total }) };
}

describe("an import that is a task", () => {
  it("opens a run with the first op, moves it with the lines, files on its own at the total and ends done", async () => {
    await withDesk("import-task-whole", answerNaming("Sara", "Hamed"), async (desk, seen, notes) => {
      await desk.op(socket(), importOp("op-1", "b-1", ["Their wife is Sara", "Their name is Hamed"], 4));
      await settled(seen);
      // An import says where its task came from: a paste or a file the person brought in (client protocol, rule 1029).
      expect(seen.runs.opened).toEqual([
        { runId: "import-b-1", kind: "import", title: "Adding memories from ChatGPT", source: { app: "import", by: "person" } },
      ]);
      expect(seen.started).toEqual(["import-b-1"]);
      expect(seen.runs.calls).toEqual(["open import-b-1", "step Bringing them in 0", "hold none", "step Bringing them in 25"]);
      // Nothing is filed while lines are still to come.
      expect((await notes.list({ limit: 10 })).every((note) => note.about === undefined)).toBe(true);

      await desk.op(socket(), importOp("op-2", "b-1", ["They skate", "They like tea"], 4));
      await settled(seen);
      await settled(seen);

      expect(seen.runs.calls.slice(4)).toEqual([
        "hold none",
        "step Bringing them in 50",
        "hold none",
        "step Brought in 4 memories 50",
        "step Filing them 50",
        "step Filing them 99",
        "step Filed under 2 subjects 100",
        "end done",
      ]);
      expect(seen.ended).toEqual([{ runId: "import-b-1", kept: 4, names: ["Sara", "Hamed"] }]);
      const filed = (await notes.list({ limit: 10 })).filter((note) => note.about !== undefined).map((note) => note.about?.[0]?.name);
      expect(filed.toSorted()).toEqual(["Hamed", "Sara"]);
      // Counts and ids alone are logged.
      expect(seen.logs.join("\n")).not.toMatch(/Sara|Hamed|skate|tea/u);
      expect(seen.failed).toEqual([]);
      // Nothing is left to carry on.
      expect(desk.importsPending()).toBe(false);
    });
  });

  it("is the same import told twice: an op sent again moves nothing", async () => {
    await withDesk("import-task-repeat", answerNaming(), async (desk, seen) => {
      await desk.op(socket(), importOp("op-1", "b-1", ["a note", "another note"], 4));
      await settled(seen);
      const before = seen.runs.calls.length;
      await desk.op(socket(), importOp("op-1", "b-1", ["a note", "another note"], 4));
      await settled(seen);
      expect(seen.runs.calls).toHaveLength(before);
      expect(seen.started).toHaveLength(1);
    });
  });

  it("leaves a plain import as it was, and takes no more than three at once", async () => {
    await withDesk("import-task-plain", answerNaming(), async (desk, seen) => {
      await desk.op(socket(), importOp("op-1", "plain", ["one note"], undefined));
      await settled(seen);
      expect(seen.runs.calls).toEqual([]);
      for (const batch of ["b-1", "b-2", "b-3", "b-4"]) {
        await desk.op(socket(), importOp(`op-${batch}`, batch, [`note of ${batch}`], 5));
        await settled(seen);
      }
      expect(seen.runs.opened.map((each) => each.runId)).toEqual(["import-b-1", "import-b-2", "import-b-3"]);
    });
  });

  it("names the assistant only for the few it knows, and echoes nothing else", () => {
    expect(titleOf("claude")).toBe("Adding memories from Claude");
    expect(titleOf("meta-ai")).toBe("Adding memories from Meta AI");
    expect(titleOf("muse")).toBe("Adding memories from Muse");
    expect(titleOf("paste")).toBe("Adding memories");
    expect(titleOf("constructor")).toBe("Adding memories");
    expect(titleOf("")).toBe("Adding memories");
  });

  it("waits with a label when the device stops sending, and after an hour files what came and ends done", async () => {
    await withDesk("import-task-stall", answerNaming("Sara"), async (desk, seen, notes) => {
      await desk.op(socket(), importOp("op-1", "b-1", ["Their wife is Sara", "They skate"], 5));
      await settled(seen);
      expect(seen.woken.at(-1)).toBe(START + STALL_LABEL_MS);

      // Before the wait is out, nothing changes.
      seen.clock.now = START + STALL_LABEL_MS - 1;
      await desk.importsDue();
      expect(seen.runs.calls.at(-1)).toBe("step Bringing them in 20");

      seen.clock.now = START + STALL_LABEL_MS;
      await desk.importsDue();
      expect(seen.runs.calls.at(-1)).toBe("hold Open Sylo to finish bringing these in");
      expect(seen.woken.at(-1)).toBe(START + STALL_END_MS);

      seen.clock.now = START + STALL_END_MS;
      await desk.importsDue();
      await settled(seen);
      expect(seen.runs.calls.slice(-6)).toEqual([
        "hold none",
        "step Brought in 2 of 5 50",
        "step Filing them 50",
        "step Filing them 99",
        "step Filed under 1 subject 100",
        "end done",
      ]);
      expect(seen.runs.calls.at(-1)).toBe("end done");
      expect(seen.ended).toEqual([{ runId: "import-b-1", kept: 2, names: ["Sara"] }]);
      expect((await notes.list({ limit: 10 })).some((note) => note.about?.[0]?.name === "Sara")).toBe(true);
    });
  });

  it("an op that comes after the wait takes it away", async () => {
    await withDesk("import-task-resume", answerNaming(), async (desk, seen) => {
      await desk.op(socket(), importOp("op-1", "b-1", ["one", "two"], 5));
      await settled(seen);
      seen.clock.now = START + STALL_LABEL_MS;
      await desk.importsDue();
      await desk.op(socket(), importOp("op-2", "b-1", ["three"], 5));
      await settled(seen);
      const calls = seen.runs.calls;
      expect(calls.slice(-3)).toEqual(["hold Open Sylo to finish bringing these in", "hold none", "step Bringing them in 30"]);
    });
  });

  it("leaves a run the person stopped alone: nothing more is filed or told for it", async () => {
    await withDesk("import-task-stopped", answerNaming("Sara"), async (desk, seen) => {
      await desk.op(socket(), importOp("op-1", "b-1", ["Their wife is Sara"], 3));
      await settled(seen);
      await seen.runs.stop("import-b-1");
      const before = seen.runs.calls.length;
      await desk.op(socket(), importOp("op-2", "b-1", ["a", "b"], 3));
      await settled(seen);
      await settled(seen);
      expect(seen.runs.calls).toHaveLength(before);
      expect(seen.ended).toEqual([]);
      expect(desk.importsPending()).toBe(false);
    });
  });

  it("holds its filing while the keys are away and carries on when they come", async () => {
    const keys = { on: true };
    await withDesk(
      "import-task-keys",
      answerNaming("Sara"),
      async (desk, seen) => {
        await desk.op(socket(), importOp("op-1", "b-1", ["Their wife is Sara"], 2));
        await settled(seen);
        seen.clock.now = START + STALL_END_MS;
        keys.on = false;
        await desk.importsDue();
        await settled(seen);
        expect(seen.runs.calls.at(-1)).not.toBe("end done");
        expect(desk.importsPending()).toBe(true);
        keys.on = true;
        await desk.importsDue();
        await settled(seen);
        expect(seen.runs.calls.at(-1)).toBe("end done");
        expect(desk.importsPending()).toBe(false);
      },
      { ready: () => keys.on },
    );
  });

  it("asks for the alarm again when a filing that must wait is not yet due", async () => {
    const gate = deferred();
    const slow: LabelModel = async (request) => {
      await gate.promise;
      return answerNaming("Sara")(request);
    };
    await withDesk("import-task-retry", slow, async (desk, seen) => {
      await desk.op(socket(), importOp("plain", "other", ["Their wife is Sara"], undefined));
      // A device's own filing goes, so the import's is refused as labelling and waits a minute.
      await desk.op(socket(), { type: "notes_label", opId: "l-1", store: desk.marker(), batch: "other" });
      await desk.op(socket(), importOp("op-1", "b-1", ["Their wife is Sara"], 1));
      await Promise.resolve();
      await settledQuietly(seen);
      expect(seen.woken.at(-1)).toBe(START + 60_000);
      const asked = seen.woken.length;

      // The alarm that was already set comes first: the retry is asked for again, not forgotten.
      seen.clock.now = START + 1_000;
      await desk.importsDue();
      expect(seen.woken.length).toBe(asked + 1);
      expect(seen.woken.at(-1)).toBe(START + 60_000);

      gate.open();
      await settled(seen);
      seen.clock.now = START + 60_000;
      await desk.importsDue();
      await settled(seen);
      expect(seen.runs.calls.at(-1)).toBe("end done");
    });
  });

  it("stops filing when the person stops the run, and says nothing of it after", async () => {
    const gate = deferred();
    const calls = { made: 0 };
    const slow: LabelModel = async (request) => {
      calls.made += 1;
      await gate.promise;
      return answerNaming("Sara")(request);
    };
    await withDesk("import-task-stop-filing", slow, async (desk, seen, notes) => {
      const lines = Array.from({ length: 120 }, (_, at) => `Their wife is Sara number ${at}`);
      for (const part of [0, 1, 2]) {
        await desk.op(socket(), importOp(`op-${part}`, "b-1", lines.slice(part * 40, part * 40 + 40), 120));
      }
      await firstCall(calls);
      const before = calls.made;
      expect(before).toBe(1);
      await seen.runs.stop("import-b-1");
      gate.open();
      await settled(seen);
      await settled(seen);
      // The call that was under way ended; none after it was made.
      expect(calls.made).toBe(before);
      expect(seen.runs.calls.some((call) => call.startsWith("end"))).toBe(false);
      expect(seen.ended).toEqual([]);
      expect(desk.importsPending()).toBe(false);
      // What that call filed stands; the notes its stop kept from the model name no subject.
      const kept = await notes.list({ limit: 200 });
      expect(kept).toHaveLength(120);
      expect(kept.filter((note) => note.about !== undefined)).toHaveLength(LABEL_CHUNK_LINES);
      expect(kept.filter((note) => note.about === undefined)).toHaveLength(120 - LABEL_CHUNK_LINES);
      expect(labelLog(seen)).toMatchObject({ outcome: "done", calls: 1, filed: LABEL_CHUNK_LINES, missed: 120 - LABEL_CHUNK_LINES });
    });
  });

  it("ends a stopped filing that filed nothing label_failed, with no call after the stop", async () => {
    const gate = deferred();
    const calls = { made: 0 };
    // The call under way when the person stops answers with nothing readable, so the stop leaves nothing filed.
    const slow: LabelModel = async (request) => {
      calls.made += 1;
      await gate.promise;
      return calls.made === 1 ? { text: "not an answer", costUsd: 0.0004 } : answerNaming("Sara")(request);
    };
    await withDesk("import-task-stop-nothing", slow, async (desk, seen, notes) => {
      const lines = Array.from({ length: 120 }, (_, at) => `Their wife is Sara number ${at}`);
      for (const part of [0, 1, 2]) {
        await desk.op(socket(), importOp(`op-${part}`, "b-1", lines.slice(part * 40, part * 40 + 40), 120));
      }
      await firstCall(calls);
      await seen.runs.stop("import-b-1");
      gate.open();
      await settled(seen);
      await settled(seen);
      expect(calls.made).toBe(1);
      expect((await notes.list({ limit: 200 })).filter((note) => note.about !== undefined)).toEqual([]);
      expect(labelLog(seen)).toMatchObject({ outcome: "refused", code: "label_failed", calls: 1, filed: 0 });
      expect(seen.runs.calls.some((call) => call.startsWith("end"))).toBe(false);
      expect(seen.ended).toEqual([]);
    });
  });

  it("makes a run that was waiting wait again when it is read again", async () => {
    await withDesk("import-task-rewait", answerNaming(), async (desk, seen) => {
      await desk.op(socket(), importOp("op-1", "b-1", ["one"], 5));
      await settled(seen);
      seen.clock.now = START + STALL_LABEL_MS;
      await desk.importsDue();
      seen.clock.now += 1_000;
      await desk.importsDue();
      expect(seen.runs.calls.filter((call) => call === "hold Open Sylo to finish bringing these in")).toHaveLength(2);
    });
  });

  it("counts an op whose lines were all left out toward the total", async () => {
    const setting: KeepingRead = { state: "set", keeping: { remember: true, say: true, leaveOut: ["health"], at: 1, version: 1 } };
    await withDesk(
      "import-task-left-out",
      answerNaming(),
      async (desk, seen) => {
        await desk.op(socket(), importOp("op-1", "b-1", ["Their health is poor", "A health scare"], 2));
        await settled(seen);
        await settled(seen);
        expect(seen.runs.calls.at(-1)).toBe("end done");
      },
      { setting },
    );
  });
});

function deferred(): { readonly promise: Promise<void>; open(): void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** Waits until the filing's first model call is under way. */
async function firstCall(calls: { readonly made: number }): Promise<void> {
  for (let spins = 0; spins < 50 && calls.made === 0; spins += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The fields of the one content-free `notes.label` log line the filing wrote. */
function labelLog(seen: Seen): Record<string, unknown> {
  const lines = seen.logs.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === "notes.label");
  expect(lines).toHaveLength(1);
  return lines[0] ?? {};
}

async function settledQuietly(seen: Seen): Promise<void> {
  for (let spins = 0; spins < 10; spins += 1) {
    await Promise.resolve();
  }
  await Promise.race([settled(seen), new Promise((resolve) => setTimeout(resolve, 50))]);
}
