// Where work came from (rules 1029 to 1032, from `WORK_SOURCE_MINOR`): the record's shape and its refinements, the words a row says of it, the keys a
// journal item is made and collapsed by, and the frames that carry it, left off for a connection below the minor.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { PROTOCOL_MINOR, type ServerFrame, serverFrameSchema } from "./frames.ts";
import {
  chatSource,
  IMPORT_SOURCE,
  isWorkSource,
  LEGACY_SOURCE,
  MEMORY_SOURCE,
  readStoredSource,
  readWorkSource,
  remoteSource,
  routineSource,
  sameWorkSource,
  sourceOrLegacy,
  UNREADABLE_SOURCE,
  WORK_SOURCE_MINOR,
  type WorkSource,
  withRun,
  workSourceLabel,
  workSourceSchema,
} from "./work-source.ts";

const remote: WorkSource = { app: "remote", by: "app", computer: "c-mac", session: "s-12" };
const hub: WorkSource = { app: "a-notes", by: "app", session: "call-3", action: "save" };
const ask: WorkSource = { app: "chat", by: "person", thread: "side-1", seq: 4 };

describe("a work source", () => {
  it("is minor 223, above every minor a client built before it speaks, and no more than the protocol's newest", () => {
    expect(WORK_SOURCE_MINOR).toBe(223);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(WORK_SOURCE_MINOR);
  });

  it("accepts each place work comes from", () => {
    for (const source of [
      ask,
      remote,
      hub,
      LEGACY_SOURCE,
      IMPORT_SOURCE,
      MEMORY_SOURCE,
      { app: "routine", by: "sylo", routine: "r-1", run: "run-1" },
      { app: "call", by: "person", thread: "side-1", run: "run-1" },
      { app: "tasks", by: "person", run: "run-1" },
    ] satisfies WorkSource[]) {
      expect(isWorkSource(source)).toBe(true);
    }
  });

  it("refuses a member that does not fit its app, an unknown app and a member it does not know", () => {
    for (const source of [
      { app: "chat", by: "app" },
      { app: "routine", by: "app", routine: "r-1" },
      { app: "chat", by: "person", computer: "c-mac" },
      { app: "chat", by: "person", routine: "r-1" },
      { app: "remote", by: "app", seq: 1 },
      { app: "remote", by: "app", action: "save" },
      { app: "chat", by: "person", action: "save" },
      { app: "chat", by: "person", session: "s-1" },
      { app: "chat", by: "person", seq: 0 },
      { app: "chat", by: "person", thread: "" },
      { app: "memory", by: "app" },
      { app: "toaster", by: "person" },
      { app: "a-", by: "app" },
      { app: "a-Notes", by: "app" },
      { app: `a-${"x".repeat(47)}`, by: "app" },
      { app: "chat", by: "person", extra: 1 },
      { app: "chat" },
    ]) {
      expect(isWorkSource(source), JSON.stringify(source)).toBe(false);
    }
  });

  it("reads nothing, or what a newer version wrote, as none", () => {
    expect(readWorkSource(undefined)).toBeUndefined();
    expect(readWorkSource({ app: "chat", by: "robot" })).toBeUndefined();
    expect(readWorkSource(remote)).toEqual(remote);
    expect(sourceOrLegacy(undefined)).toEqual({ app: "chat", by: "person" });
    expect(sameWorkSource(undefined, LEGACY_SOURCE)).toBe(true);
    expect(sameWorkSource(ask, { ...ask, seq: 5 })).toBe(false);
  });

  it("says where a row came from, and nothing for the conversation", () => {
    expect(workSourceLabel(undefined)).toBeUndefined();
    expect(workSourceLabel(ask)).toBeUndefined();
    expect(workSourceLabel(remote)).toBe("from Code");
    expect(workSourceLabel(hub)).toBe("from an app");
    expect(workSourceLabel(hub, "Notes")).toBe("from Notes");
    expect(workSourceLabel(hub, "  ")).toBe("from an app");
    expect(workSourceLabel({ app: "routine", by: "sylo", routine: "r-1" })).toBe("from a routine");
    expect(workSourceLabel(IMPORT_SOURCE)).toBe("from an import");
    expect(workSourceLabel({ app: "call", by: "person" })).toBe("from a call");
    expect(workSourceLabel(MEMORY_SOURCE)).toBe("from tidying memory");
    expect(workSourceLabel({ app: "tasks", by: "person", run: "run-1" })).toBe("from a task");
  });

  it("reads a kept record's member: none for none, the source it holds, and your Sylo's conversation for one this version cannot read", () => {
    expect(readStoredSource(undefined)).toBeUndefined();
    expect(readStoredSource(remote)).toEqual(remote);
    for (const member of [null, "person", 7, { app: "chat", by: "robot" }, { app: "chat", by: "person", future: 1 }, { app: "chat", by: "app" }]) {
      expect(readStoredSource(member), JSON.stringify(member)).toEqual(UNREADABLE_SOURCE);
    }
    // Never the person's: the record that was written before sources is the only one that reads as theirs.
    expect(UNREADABLE_SOURCE.by).toBe("sylo");
    expect(sourceOrLegacy(undefined).by).toBe("person");
  });

  it("names a task's work with the task, keeping what started it", () => {
    expect(withRun(ask, "run-9")).toEqual({ ...ask, run: "run-9" });
    expect(withRun(undefined, "run-9")).toEqual({ app: "chat", by: "person", run: "run-9" });
  });

  it("has a strict schema", () => {
    expect(workSourceSchema.safeParse({ app: "chat", by: "person", thread: "x".repeat(65) }).success).toBe(false);
  });
});

const runStart = (source?: WorkSource): ServerFrame => ({
  type: "run_start",
  runId: "run-1",
  title: "Fixing the build",
  at: 1,
  ...(source === undefined ? {} : { source }),
});
const runDetail = (source?: WorkSource): ServerFrame => ({
  type: "run_detail",
  opId: "op-1",
  runId: "run-1",
  title: "Fixing the build",
  steps: [],
  startedAt: 1,
  ...(source === undefined ? {} : { source }),
});
const todos = (source?: WorkSource): ServerFrame => ({
  type: "todos",
  items: [{ id: "t-aaaaaaaaaa", title: "Renew my passport", addedAt: 1, state: "todo", ...(source === undefined ? {} : { source }) }],
  order: ["t:t-aaaaaaaaaa"],
  offered: [],
});
const choice = (source?: WorkSource): ServerFrame => ({
  type: "card",
  cardId: "card-1",
  kind: "choice",
  state: "open",
  title: "Which day?",
  options: [
    { id: "option-1", label: "Friday" },
    { id: "option-2", label: "Saturday" },
  ],
  multiple: false,
  ...(source === undefined ? {} : { source }),
});
const approval = (source?: WorkSource): ServerFrame => ({
  type: "card",
  cardId: "card-2",
  kind: "approval",
  state: "open",
  action: "AAAA",
  expires: 9,
  ...(source === undefined ? {} : { source }),
});
const routineCard: ServerFrame = {
  type: "card",
  cardId: "card-3",
  kind: "routine",
  state: "open",
  schedule: { tz: "UTC", at: [60] },
  scopes: ["core"],
  expires: 9,
};

describe("a work source on the wire", () => {
  const frames = { run_start: runStart, run_detail: runDetail, todos, "choice card": choice, "approval card": approval };

  for (const [name, make] of Object.entries(frames)) {
    it(`goes with a ${name} to a connection of the minor, and is optional`, () => {
      expect(decodeServerFrame(encodeServerFrame(make(remote), WORK_SOURCE_MINOR))).toEqual({ ok: true, frame: make(remote) });
      expect(decodeServerFrame(encodeServerFrame(make(), WORK_SOURCE_MINOR))).toEqual({ ok: true, frame: make() });
    });

    it(`is refused on a ${name} where it is not a source`, () => {
      const bad = JSON.parse(JSON.stringify(make(remote))) as Record<string, unknown>;
      const holder = Array.isArray(bad.items) ? (bad.items[0] as Record<string, unknown>) : bad;
      holder.source = { app: "chat", by: "app" };
      expect(serverFrameSchema.safeParse(bad).success).toBe(false);
    });

    it(`is left off a ${name} for a connection below the minor, the rest as it was`, () => {
      // 210, 212 and 222 are the tops clients built from main before this minor speak: they refuse a member they do not know.
      for (const minor of [210, 212, 220, 222]) {
        const below = JSON.parse(encodeServerFrame(make(remote), minor)) as Record<string, unknown>;
        const plain = JSON.parse(encodeServerFrame(make(), minor)) as Record<string, unknown>;
        expect(below).toEqual(plain);
        expect(JSON.stringify(below)).not.toContain("source");
      }
      expect(JSON.stringify(JSON.parse(encodeServerFrame(make(remote), WORK_SOURCE_MINOR)))).toContain('"source"');
    });
  }

  it("is on no routine card, and a routine card passes below the minor untouched", () => {
    expect(serverFrameSchema.safeParse({ ...routineCard, source: remote }).success).toBe(false);
    expect(JSON.parse(encodeServerFrame(routineCard, WORK_SOURCE_MINOR - 1))).toMatchObject(routineCard);
  });
});

describe("the sources a transport says", () => {
  it("a Remote session's call names its computer and session, by an app, and is a source the wire reads", () => {
    const made = remoteSource("c-mac", "s-12");
    expect(made).toEqual({ app: "remote", by: "app", computer: "c-mac", session: "s-12" });
    expect(isWorkSource(made)).toBe(true);
    expect(workSourceLabel(made)).toBe("from Code");
  });

  it("a routine's firing is your Sylo's, with the run once there is one", () => {
    expect(routineSource("rt1")).toEqual({ app: "routine", by: "sylo", routine: "rt1" });
    expect(routineSource("rt1", "run9")).toEqual({ app: "routine", by: "sylo", routine: "rt1", run: "run9" });
    expect(isWorkSource(routineSource("rt1", "run9"))).toBe(true);
    expect(workSourceLabel(routineSource("rt1"))).toBe("from a routine");
  });
});

describe("the one builder of a conversation's source", () => {
  it("says who started it, the thread and the ask: the same words for a turn, its tasks and the Journal's items of the conversation", () => {
    expect(chatSource("person")).toEqual({ app: "chat", by: "person" });
    expect(chatSource("sylo", { thread: "side-1" })).toEqual({ app: "chat", by: "sylo", thread: "side-1" });
    expect(chatSource("person", { thread: "side-1", seq: 4 })).toEqual(ask);
    // An ask that is no message yet (seq 0), or an absent thread, is left out, never written as a member the schema refuses.
    expect(chatSource("person", { thread: undefined, seq: 0 })).toEqual({ app: "chat", by: "person" });
    for (const made of [chatSource("person", { seq: 9 }), chatSource("sylo", { thread: "t" })]) {
      expect(isWorkSource(made)).toBe(true);
    }
  });
});

describe("a Remote source refuses an id the wire would not read", () => {
  it("throws rather than make a source that reads back as the conversation, by the person", () => {
    expect(() => remoteSource("host 1", "r0000000000000001")).toThrow(RangeError);
    expect(() => remoteSource("host-1", "")).toThrow(RangeError);
    expect(() => remoteSource("h".repeat(65), "r1")).toThrow(RangeError);
    expect(isWorkSource(remoteSource("host-1", "r0000000000000001"))).toBe(true);
  });
});
