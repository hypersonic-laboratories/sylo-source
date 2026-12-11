// Remote's frames (client protocol, rules 843 to 849), past what the vectors say: each limit and each pairing the tables set, who may send what, and what
// an older connection is told.
import { describe, expect, it } from "vitest";
import { APPS_MINOR } from "./apps.ts";
import { encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  CAP_LOWERINGS,
  clientFrameSchema,
  DEVICE_ONLY_TYPES,
  forCaps,
  forMinor,
  frameMinor,
  hostCodeFrameSchema,
  MAX_FRAME_BYTES,
  MAX_REMOTE_MARKS_BYTES,
  PROTOCOL_MINOR,
  REMOTE_ANY_CLIENT_TYPES,
  REMOTE_MODE_MINOR,
  REMOTE_READABLE_MINOR,
  REMOTE_RESUMES_MINOR,
  REMOTE_TAIL_MINOR,
  REMOTE_TASKS_MINOR,
  remoteMarkBytes,
  type ServerFrame,
  STEP_HISTORY_MINOR,
  serverFrameSchema,
  TASK_KEY_MINOR,
  typeMinors,
} from "./frames.ts";

// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const HASH = "a".repeat(64);
// biome-ignore lint/security/noSecrets: a run id in the wrong case.
const UPPER_RUN = "r0123456789ABCDEF";
const REQUEST = "AAAAAAAAAAAAAAAAAAAAAA";
const AT = Date.UTC(2026, 9, 23, 12, 0, 0);

const codeRequest = { type: "host_code", run: RUN, event: "request", request: REQUEST, tool: "Bash", input: "npm test", hash: HASH, waitMs: 60_000 } as const;
const accepts = (frame: unknown) => clientFrameSchema.safeParse(frame).success;
const hostAccepts = (frame: unknown) => hostCodeFrameSchema.safeParse(frame).success;

describe("what the person sends from Remote", () => {
  it("names a run or a session, never both and never neither", () => {
    const read = { type: "remote_read", requestId: "rq-1", hostId: "host-1" };
    expect(accepts({ ...read, run: RUN })).toBe(true);
    expect(accepts({ ...read, session: SESSION })).toBe(true);
    expect(accepts(read)).toBe(false);
    expect(accepts({ ...read, run: RUN, session: SESSION })).toBe(false);
    expect(accepts({ ...read, run: UPPER_RUN })).toBe(false);
    expect(accepts({ ...read, session: SESSION.toUpperCase() })).toBe(false);
    expect(accepts({ ...read, run: RUN, after: 1_000_001 })).toBe(false);
  });

  it("reads a session from its end or above a line, each alone and never a run's", () => {
    const read = { type: "remote_read", requestId: "rq-1", hostId: "host-1", session: SESSION };
    expect(accepts({ ...read, last: true })).toBe(true);
    expect(accepts({ ...read, before: 4001 })).toBe(true);
    expect(accepts({ ...read, before: 1_000_000 })).toBe(true);
    expect(accepts({ ...read, before: 1_000_001 })).toBe(false);
    expect(accepts({ ...read, before: 0 })).toBe(false);
    expect(accepts({ ...read, last: false })).toBe(false);
    expect(accepts({ ...read, last: true, after: 0 })).toBe(false);
    expect(accepts({ ...read, last: true, before: 9 })).toBe(false);
    expect(accepts({ ...read, after: 3, before: 9 })).toBe(false);
    expect(accepts({ type: "remote_read", requestId: "rq-1", hostId: "host-1", run: RUN, last: true })).toBe(false);
    expect(accepts({ type: "remote_read", requestId: "rq-1", hostId: "host-1", run: RUN, before: 9 })).toBe(false);
  });

  it("is told to no connection below minor 229, which can send neither", () => {
    expect(REMOTE_TAIL_MINOR).toBe(229);
    const read = { type: "remote_read", requestId: "rq-1", hostId: "host-1", session: SESSION };
    const take = (frame: unknown, minor: number) => receiveClientFrame("open", JSON.stringify({ v: 1, ...(frame as object) }), { role: "client", minor });
    expect(take({ ...read, last: true }, REMOTE_TAIL_MINOR)).toMatchObject({ ok: true });
    expect(take({ ...read, before: 9 }, REMOTE_TAIL_MINOR)).toMatchObject({ ok: true });
    expect(take({ ...read, last: true }, REMOTE_TAIL_MINOR - 1)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(take({ ...read, before: 9 }, REMOTE_TAIL_MINOR - 1)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(take({ ...read, after: 9 }, APPS_MINOR)).toMatchObject({ ok: true });
    const lines = { type: "remote_lines", requestId: "rq-1", lines: ["a"], cursor: 4003, state: "working", more: false } as const;
    const tail: ServerFrame = {
      type: "remote_lines",
      requestId: "rq-1",
      lines: ["a"],
      cursor: 4003,
      state: "working",
      more: false,
      first: 4002,
      earlier: true,
    };
    expect(frameMinor(tail)).toBe(REMOTE_TAIL_MINOR);
    expect(frameMinor(lines)).toBeLessThan(REMOTE_TAIL_MINOR);
    expect(JSON.parse(encodeServerFrame(tail, REMOTE_TAIL_MINOR))).toMatchObject({ first: 4002, earlier: true });
    const old = JSON.parse(encodeServerFrame(forMinor(tail, REMOTE_TAIL_MINOR - 1), REMOTE_TAIL_MINOR - 1));
    expect(old).toMatchObject({ type: "remote_lines", cursor: 4003 });
    expect(old).not.toHaveProperty("first");
    expect(old).not.toHaveProperty("earlier");
  });

  it("reads one background task of a run or a session by the id the program gave it, alone in its place and from the minor that brought them", () => {
    const task = "bn62g2bmx";
    const read = { type: "remote_read", requestId: "rq-1", hostId: "host-1" };
    for (const target of [{ run: RUN }, { session: SESSION }]) {
      expect(accepts({ ...read, ...target, task }), JSON.stringify(target)).toBe(true);
      expect(accepts({ ...read, ...target, task, last: true })).toBe(true);
      expect(accepts({ ...read, ...target, task, before: 9 })).toBe(true);
      expect(accepts({ ...read, ...target, task, after: 3 })).toBe(true);
    }
    // an id is a letter or a digit, then up to 63 of those, `_` and `-`: nothing that names a path
    for (const bad of ["", "-a", "_a", "a/b", "a..b", "../x", "a b", "a".repeat(65), "a\n"]) {
      expect(accepts({ ...read, run: RUN, task: bad }), JSON.stringify(bad)).toBe(false);
    }
    expect(accepts({ ...read, run: RUN, task, after: 1, before: 2 })).toBe(false);
    // a run is still read from its end only when a task is named
    expect(accepts({ ...read, run: RUN, last: true })).toBe(false);
    const take = (frame: unknown, minor: number) => receiveClientFrame("open", JSON.stringify({ v: 1, ...(frame as object) }), { role: "client", minor });
    expect(take({ ...read, session: SESSION, task }, REMOTE_TASKS_MINOR)).toMatchObject({ ok: true });
    expect(take({ ...read, session: SESSION, task }, REMOTE_TASKS_MINOR - 1)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(take({ ...read, run: RUN, task, last: true }, REMOTE_TASKS_MINOR - 1)).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("answers a read with the background tasks only to a connection of the minor that brought them, each task once, at most 24", () => {
    const lines: Extract<ServerFrame, { type: "remote_lines" }> = {
      type: "remote_lines",
      requestId: "rq-1",
      lines: ["a"],
      cursor: 2,
      state: "working",
      more: false,
    };
    const tasks = [
      { id: "a7f3c91e2b", kind: "agent", state: "running", text: "Audit the spec" },
      { id: "bn62g2bmx", kind: "shell", state: "finished", text: "pnpm dev" },
    ] as const;
    const withTasks: ServerFrame = { ...lines, tasks: [...tasks] };
    expect(serverFrameSchema.safeParse(withTasks).success).toBe(true);
    expect(JSON.parse(encodeServerFrame(withTasks, REMOTE_TASKS_MINOR))).toMatchObject({ tasks: [{ id: "a7f3c91e2b" }, { id: "bn62g2bmx" }] });
    // a connection below it is sent the same answer without them, by the encoding itself (the edge names them whenever the host does)
    const old = JSON.parse(encodeServerFrame(withTasks, REMOTE_TASKS_MINOR - 1));
    expect(old).toMatchObject({ type: "remote_lines", cursor: 2 });
    expect(old).not.toHaveProperty("tasks");
    // a task is named once, with one of the kinds and states, and its words are one line
    expect(serverFrameSchema.safeParse({ ...lines, tasks: [tasks[0], tasks[0]] }).success).toBe(false);
    expect(serverFrameSchema.safeParse({ ...lines, tasks: [{ ...tasks[0], kind: "other" }] }).success).toBe(false);
    expect(serverFrameSchema.safeParse({ ...lines, tasks: [{ ...tasks[0], state: "paused" }] }).success).toBe(false);
    expect(serverFrameSchema.safeParse({ ...lines, tasks: [{ ...tasks[0], text: "two\nlines" }] }).success).toBe(false);
    const many = Array.from({ length: 25 }, (_, i) => ({ ...tasks[0], id: `t${i}` }));
    expect(serverFrameSchema.safeParse({ ...lines, tasks: many.slice(0, 24) }).success).toBe(true);
    expect(serverFrameSchema.safeParse({ ...lines, tasks: many }).success).toBe(false);
  });

  it("starts in a folder in ~/ form", () => {
    const start = { type: "remote_start", requestId: "rq-1", hostId: "host-1", text: "Fix it." };
    for (const folder of ["~", "~/Developer/app", "~/.config/x"]) {
      expect(accepts({ ...start, folder }), folder).toBe(true);
    }
    for (const folder of ["", "/etc", "~/..", "~/a/../b", "~/a//b", "~/a/", "~/a\nb", "~/.", "app"]) {
      expect(accepts({ ...start, folder }), JSON.stringify(folder)).toBe(false);
    }
    expect(accepts({ ...start, folder: "~/a", mode: "dontAsk" })).toBe(false);
    expect(accepts({ ...start, folder: "~/a", model: "opus", mode: "default" })).toBe(true);
    // Any name a computer lists (rule 1044), in a model name's form: letters and digits, then . _ - / : [ ], at most 64.
    for (const model of ["opus[1m]", "claude-opus-5-5", "anthropic/claude-sonnet-4", "default", "9x"]) {
      expect(accepts({ ...start, folder: "~/a", model }), model).toBe(true);
    }
    for (const model of ["", "-opus", "opus 1m", "opus;rm", "a".repeat(65), "opus\n"]) {
      expect(accepts({ ...start, folder: "~/a", model }), JSON.stringify(model)).toBe(false);
    }
  });

  it("sends words of 1 to 12000 characters, line feeds included and other control characters not", () => {
    const send = { type: "remote_send", requestId: "rq-1", hostId: "host-1", run: RUN };
    expect(accepts({ ...send, text: "a\n\tb" })).toBe(true);
    expect(accepts({ ...send, text: "a".repeat(12_000) })).toBe(true);
    expect(accepts({ ...send, text: "a".repeat(12_001) })).toBe(false);
    expect(accepts({ ...send, text: "" })).toBe(false);
    expect(accepts({ ...send, text: "a\u0007" })).toBe(false);
    expect(accepts({ ...send, text: "a\r" })).toBe(false);
  });

  it("is a companion's too where its connection said remote_any_client, and is device_required without it; the list and the read are always its own", () => {
    for (const type of ["remote_send", "remote_start", "remote_interrupt"]) {
      expect(DEVICE_ONLY_TYPES.has(type), type).toBe(false);
      expect(REMOTE_ANY_CLIENT_TYPES.has(type), type).toBe(true);
    }
    for (const type of ["remote_list", "remote_read"]) {
      expect(DEVICE_ONLY_TYPES.has(type), type).toBe(false);
      expect(REMOTE_ANY_CLIENT_TYPES.has(type), type).toBe(false);
    }
  });

  it("is minor 85 and no earlier", () => {
    for (const type of [
      "remote_list",
      "remote_read",
      "remote_send",
      "remote_start",
      "remote_interrupt",
      "remote_sessions",
      "remote_lines",
      "remote_result",
      "host_code",
    ]) {
      expect(typeMinors.get(type), type).toBe(APPS_MINOR);
    }
  });
});

describe("what the server answers", () => {
  const accepted = (frame: unknown) => serverFrameSchema.safeParse(frame).success;

  it("says where a page from the end begins, and that lines lie above it, together or not at all", () => {
    const lines = { type: "remote_lines", requestId: "rq-1", lines: ["a"], cursor: 4003, state: "working", more: false };
    expect(accepted({ ...lines, first: 4002, earlier: true })).toBe(true);
    expect(accepted({ ...lines, first: 1, earlier: false })).toBe(true);
    expect(accepted({ ...lines, first: 1_000_001, earlier: true })).toBe(true);
    expect(accepted({ ...lines, first: 1_000_002, earlier: true })).toBe(false);
    expect(accepted({ ...lines, first: 0, earlier: true })).toBe(false);
    expect(accepted({ ...lines, first: 4002 })).toBe(false);
    expect(accepted({ ...lines, earlier: true })).toBe(false);
  });

  it("lists sessions, each a run or a session", () => {
    const listed = { hostId: "host-1", folder: "~/a", title: "Fix", state: "offline", at: AT };
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...listed, run: RUN, runId: "run-1" }] })).toBe(true);
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...listed, session: SESSION }] })).toBe(true);
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [listed] })).toBe(false);
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...listed, session: SESSION, runId: "run-1" }] })).toBe(false);
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...listed, session: SESSION, title: "a".repeat(81) }] })).toBe(false);
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...listed, session: SESSION, state: "paused" }] })).toBe(false);
    const many = Array.from({ length: 51 }, () => ({ ...listed, session: SESSION }));
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: many })).toBe(false);
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: many.slice(1) })).toBe(true);
  });

  it("counts a listed folder in code points, so one cut at 256 of them outside the Basic Multilingual Plane is taken", () => {
    const listed = { hostId: "host-1", title: "Fix", state: "working", at: AT, session: SESSION };
    const astral = `…/${"😀".repeat(254)}`;
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...listed, folder: astral }] })).toBe(true);
    expect(accepted({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...listed, folder: `${astral}😀` }] })).toBe(false);
  });

  it("holds at most 60 lines and 12000 characters in all", () => {
    const lines = (n: number, size: number) => ({
      type: "remote_lines",
      requestId: "rq-1",
      lines: Array.from({ length: n }, () => "a".repeat(size)),
      cursor: 1,
      state: "working",
      more: false,
    });
    expect(accepted(lines(60, 200))).toBe(true);
    expect(accepted(lines(61, 1))).toBe(false);
    expect(accepted(lines(7, 2000))).toBe(false);
    expect(accepted(lines(6, 2000))).toBe(true);
    expect(accepted(lines(1, 12_000))).toBe(true);
    expect(accepted(lines(1, 12_001))).toBe(false);
    expect(accepted({ ...lines(0, 1), state: "paused" })).toBe(false);
  });

  it("holds no control character in a line but a tab, nor in a step's detail", () => {
    const lines = (text: string) => ({ type: "remote_lines", requestId: "rq-1", lines: [text], cursor: 1, state: "working", more: false });
    expect(accepted(lines("\tindented output"))).toBe(true);
    expect(accepted(lines("\u001b[2J cleared"))).toBe(false);
    expect(accepted(lines("two\nlines"))).toBe(false);
    const step = { type: "run_step", runId: "run-1", stepId: "s1", state: "done", label: "Read", at: 1, kind: "read" };
    expect(accepted({ ...step, detail: "src/a.ts" })).toBe(true);
    expect(accepted({ ...step, detail: "src/a.ts\nsecond" })).toBe(false);
  });

  it("answers ok with a run only, and refused or failed with a code", () => {
    const result = { type: "remote_result", requestId: "rq-1" };
    expect(accepted({ ...result, outcome: "ok", runId: "run-1" })).toBe(true);
    expect(accepted({ ...result, outcome: "ok", code: "offline" })).toBe(false);
    expect(accepted({ ...result, outcome: "refused", runId: "run-1" })).toBe(false);
    expect(accepted({ ...result, outcome: "refused", code: "offline", detail: "x" })).toBe(true);
    expect(accepted({ ...result, outcome: "ok", detail: "x" })).toBe(false);
  });
});

describe("what a host reports", () => {
  it("opens a question with everything it asks, and a run alone", () => {
    expect(hostAccepts(codeRequest)).toBe(true);
    for (const missing of ["request", "tool", "input", "hash", "waitMs"]) {
      const { [missing]: _, ...rest } = codeRequest as Record<string, unknown>;
      expect(hostAccepts(rest), missing).toBe(false);
    }
    expect(hostAccepts({ ...codeRequest, hash: "A".repeat(64) })).toBe(false);
    expect(hostAccepts({ ...codeRequest, hash: "a".repeat(63) })).toBe(false);
    expect(hostAccepts({ ...codeRequest, waitMs: 59_999 })).toBe(false);
    expect(hostAccepts({ ...codeRequest, waitMs: 600_001 })).toBe(false);
    expect(hostAccepts({ ...codeRequest, request: "short" })).toBe(false);
    expect(hostAccepts({ ...codeRequest, input: "a".repeat(8001) })).toBe(false);
    expect(hostAccepts({ ...codeRequest, run: undefined, session: SESSION })).toBe(false);
    expect(hostAccepts({ ...codeRequest, answer: "allow" })).toBe(false);
  });

  it("settles a question with how", () => {
    const settled = { type: "host_code", run: RUN, event: "settled", request: REQUEST, answer: "deny" };
    expect(hostAccepts(settled)).toBe(true);
    expect(hostAccepts({ ...settled, answer: undefined })).toBe(false);
    expect(hostAccepts({ ...settled, answer: "maybe" })).toBe(false);
    expect(hostAccepts({ ...settled, tool: "Bash" })).toBe(false);
  });

  it("reports a state, asking for a run and needs_computer for a session alone", () => {
    expect(hostAccepts({ type: "host_code", run: RUN, event: "state", state: "asking" })).toBe(true);
    expect(hostAccepts({ type: "host_code", session: SESSION, event: "state", state: "asking" })).toBe(false);
    expect(hostAccepts({ type: "host_code", run: RUN, event: "state", state: "needs_computer" })).toBe(false);
    expect(hostAccepts({ type: "host_code", session: SESSION, event: "state", state: "needs_computer" })).toBe(true);
    expect(hostAccepts({ type: "host_code", run: RUN, event: "state", state: "ended", exit: -255 })).toBe(true);
    expect(hostAccepts({ type: "host_code", run: RUN, event: "state", state: "ended", exit: 256 })).toBe(false);
    expect(hostAccepts({ type: "host_code", run: RUN, event: "state", state: "working", exit: 0 })).toBe(false);
    expect(hostAccepts({ type: "host_code", session: SESSION, event: "state", state: "ended", exit: 0 })).toBe(false);
    expect(hostAccepts({ type: "host_code", run: RUN, event: "state" })).toBe(false);
    expect(hostAccepts({ type: "host_code", run: RUN, event: "state", state: "offline" })).toBe(false);
  });
});

describe("a connection below minor 85", () => {
  const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Fix", at: AT, brief: "Fix", kind: "coding" };
  const step: ServerFrame = { type: "run_step", runId: "run-1", stepId: "s1", state: "done", label: "Read", at: AT, kind: "read", detail: "src/a.ts" };

  it("reads a coding run as a task, and a step without its second line", () => {
    expect(forMinor(start, APPS_MINOR - 1)).toEqual({ ...start, kind: "task" });
    expect(forMinor(start, APPS_MINOR)).toEqual(start);
    const { detail: _, ...plain } = { ...step } as Record<string, unknown>;
    expect(forMinor(step, APPS_MINOR - 1)).toEqual(plain);
    expect(forMinor(step, APPS_MINOR)).toEqual(step);
  });

  it("keeps a run's detail whole to a connection of the step history's minor, and below it without the second lines and the older-steps mark", () => {
    const run: ServerFrame = {
      type: "run_detail",
      opId: "op-1",
      runId: "run-1",
      title: "Headlines",
      startedAt: AT,
      earlier: true,
      steps: [
        { stepId: "s1", state: "done", label: "Open a page in the browser", at: AT, kind: "other", detail: "example.com/news" },
        { stepId: "s2", state: "done", label: "Look at the page as it is now", at: AT, kind: "other" },
      ],
    };
    expect(serverFrameSchema.safeParse(run).success).toBe(true);
    expect(forMinor(run, STEP_HISTORY_MINOR)).toEqual(run);
    const { earlier: _, ...older } = run as Record<string, unknown>;
    expect(forMinor(run, STEP_HISTORY_MINOR - 1)).toEqual({
      ...older,
      steps: [
        { stepId: "s1", state: "done", label: "Open a page in the browser", at: AT, kind: "other" },
        { stepId: "s2", state: "done", label: "Look at the page as it is now", at: AT, kind: "other" },
      ],
    });
  });

  it("asks for the steps older than one, by its id", () => {
    expect(clientFrameSchema.safeParse({ type: "run_detail_get", opId: "op-1", runId: "run-1", before: "s40" }).success).toBe(true);
    expect(clientFrameSchema.safeParse({ type: "run_detail_get", opId: "op-1", runId: "run-1", before: "" }).success).toBe(false);
  });

  it("keeps a step's detail to 120 characters", () => {
    expect(serverFrameSchema.safeParse({ ...step, detail: "a".repeat(120) }).success).toBe(true);
    expect(serverFrameSchema.safeParse({ ...step, detail: "a".repeat(121) }).success).toBe(false);
  });
});

describe("the session a run carries on", () => {
  const entry = { hostId: "host-1", folder: "~/Developer/site", title: "Tidy the header", state: "working", at: AT } as const;
  const list = (...sessions: object[]) => ({ type: "remote_sessions", requestId: "rq-1", sessions }) as ServerFrame;
  const carried = list({ ...entry, run: RUN, runId: RUN, resumes: SESSION });

  it("is minor 239, and is a lowercase session id on a run's entry alone", () => {
    expect(REMOTE_RESUMES_MINOR).toBe(239);
    // above main's top when this was written (TASK_KEY_MINOR, 222): a client built from main decodes strictly, so a gate below a minor it speaks sends it frames it drops
    expect(REMOTE_RESUMES_MINOR).toBeGreaterThan(TASK_KEY_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_RESUMES_MINOR);
    expect(serverFrameSchema.safeParse(carried).success).toBe(true);
    expect(serverFrameSchema.safeParse(list({ ...entry, session: SESSION, resumes: SESSION })).success).toBe(false);
    expect(serverFrameSchema.safeParse(list({ ...entry, run: RUN, resumes: SESSION.toUpperCase() })).success).toBe(false);
    expect(serverFrameSchema.safeParse(list({ ...entry, run: RUN, resumes: RUN })).success).toBe(false);
  });

  it("is sent to a connection of minor 239 and the entry without it to one below", () => {
    expect(forMinor(carried, REMOTE_RESUMES_MINOR)).toEqual(carried);
    expect(forMinor(carried, REMOTE_RESUMES_MINOR - 1)).toEqual(list({ ...entry, run: RUN, runId: RUN }));
    const plain = list({ ...entry, run: RUN });
    expect(forMinor(plain, REMOTE_RESUMES_MINOR - 1)).toBe(plain);
  });
});

describe("a session whose folder is not turned on", () => {
  const entry = { hostId: "host-1", folder: "~/Developer/site", title: "Tidy the header", state: "ended", at: AT } as const;
  const list = (...sessions: object[]) => ({ type: "remote_sessions", requestId: "rq-1", sessions }) as ServerFrame;
  const off = list({ ...entry, session: SESSION, readable: false });
  const open = list({ ...entry, session: SESSION });

  it("is minor 262, `readable` false on a session's entry alone", () => {
    expect(REMOTE_READABLE_MINOR).toBe(262);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_READABLE_MINOR);
    expect(serverFrameSchema.safeParse(off).success).toBe(true);
    expect(serverFrameSchema.safeParse(list({ ...entry, session: SESSION, readable: true })).success).toBe(false);
    expect(serverFrameSchema.safeParse(list({ ...entry, run: RUN, readable: false })).success).toBe(false);
  });

  it("is sent to a connection of minor 262 and left out of the list for one below, which could only show it as a session that cannot be opened", () => {
    expect(forMinor(off, REMOTE_READABLE_MINOR)).toEqual(off);
    expect(forMinor(off, REMOTE_READABLE_MINOR - 1)).toEqual(list());
    const both = list({ ...entry, session: SESSION, readable: false }, { ...entry, run: RUN, runId: RUN });
    expect(forMinor(both, REMOTE_READABLE_MINOR - 1)).toEqual(list({ ...entry, run: RUN, runId: RUN }));
    expect(forMinor(open, REMOTE_READABLE_MINOR - 1)).toBe(open);
  });
});

describe("the mode that asks nothing before a tool", () => {
  const start = (mode: string) => ({ type: "remote_start", requestId: "rq-1", hostId: "host-1", folder: "~/Developer/site", text: "Tidy the header", mode });
  const received = (minor: number, role: "client" | "companion", frame: object) =>
    receiveClientFrame("open", JSON.stringify({ v: 1, ...frame }), { role, minor, isCompanion: role === "companion" } as never);

  it("is a mode of remote_start, with the two it had, and no other word", () => {
    expect(REMOTE_MODE_MINOR).toBe(230);
    for (const mode of ["default", "acceptEdits", "bypassPermissions"]) {
      expect(accepts(start(mode)), mode).toBe(true);
    }
    for (const mode of ["dontAsk", "auto", "plan", "bypass", "BypassPermissions", ""]) {
      expect(accepts(start(mode)), mode).toBe(false);
    }
  });

  it("is taken from a connection of minor 230 and refused as an invalid frame from one below, while the other modes are taken from both", () => {
    expect(received(REMOTE_MODE_MINOR, "client", start("bypassPermissions"))).toMatchObject({ ok: true });
    expect(received(REMOTE_MODE_MINOR - 1, "client", start("bypassPermissions"))).toMatchObject({ ok: false, code: "invalid_frame" });
    for (const mode of ["default", "acceptEdits"]) {
      expect(received(REMOTE_MODE_MINOR - 1, "client", start(mode)), mode).toMatchObject({ ok: true });
    }
  });

  it("is never taken from a companion, whatever its minor, as no remote_start is (rule 253)", () => {
    expect(received(REMOTE_MODE_MINOR, "companion", start("bypassPermissions"))).toMatchObject({ ok: false, code: "device_required" });
  });
});

describe("remote_task_facts: what a background task cost, only to a connection that speaks it", () => {
  const facts = { model: "claude-sonnet-5-5", startedMs: 1_794_013_200_000, endedMs: 1_794_013_510_500, tokens: 477_600, uses: 192 };
  const frame = (task: object): ServerFrame => ({
    type: "remote_lines",
    requestId: "rq-1",
    lines: ["a"],
    cursor: 1,
    state: "working",
    more: false,
    tasks: [{ id: "a7f3c91e2b", kind: "agent", state: "running", text: "Audit", ...task }],
  });
  const sent = (task: object, caps: readonly string[]) =>
    JSON.parse(encodeServerFrame(frame(task), { minor: PROTOCOL_MINOR, caps: new Set(caps) })) as { tasks: { facts?: unknown }[] };

  it("carries the facts to a connection that says the capability, and lowers them away from one that does not", () => {
    expect(sent({ facts }, ["remote_task_facts"]).tasks[0]?.facts).toEqual(facts);
    expect(sent({ facts }, []).tasks[0]).not.toHaveProperty("facts");
    expect(sent({}, []).tasks[0]).not.toHaveProperty("facts");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_task_facts")).toBe(true);
  });

  it("holds the facts to numbers and a plain model word", () => {
    for (const bad of [
      { ...facts, model: "two words" },
      { ...facts, tokens: -1 },
      { ...facts, uses: 1.5 },
      { ...facts, startedMs: 4_102_444_800_001 },
      { ...facts, extra: 1 },
      { model: "x" },
    ]) {
      expect(serverFrameSchema.safeParse(frame({ facts: bad })).success).toBe(false);
    }
    expect(serverFrameSchema.safeParse(frame({ facts: { tokens: 0, uses: 0 } })).success).toBe(true);
  });
});

describe("remote_prose: the program's lines, and long ones, only to a connection that speaks it", () => {
  const long = `says: \u0060\u0060\u0060\u2028${"code line\u2028".repeat(800)}\u0060\u0060\u0060`;
  const frame = (lines: string[]): ServerFrame => ({ type: "remote_lines", requestId: "rq-1", lines, cursor: 7, state: "working", more: true });
  const sent = (lines: string[], caps: readonly string[]) =>
    JSON.parse(encodeServerFrame(frame(lines), { minor: PROTOCOL_MINOR, caps: new Set(caps) })) as { lines: string[]; cursor: number; more: boolean };

  it("sends a line of up to 12000 code points, U+2028 and all, to a connection that speaks it, and refuses more", () => {
    expect([...long].length).toBeGreaterThan(8000);
    expect(sent([long, "uses Bash: ls"], ["remote_prose"]).lines).toEqual([long, "uses Bash: ls"]);
    const edge = "é".repeat(12_000);
    expect(sent([edge], ["remote_prose"]).lines).toEqual([edge]);
    expect(() => encodeServerFrame(frame(["é".repeat(12_001)]), { minor: PROTOCOL_MINOR, caps: new Set(["remote_prose"]) })).toThrow();
    expect(serverFrameSchema.safeParse(frame(["x".repeat(2000), "y".repeat(10_001)])).success).toBe(false);
  });

  it("lowers each line for one that does not: U+2028 a space and no line past 2000 code points, cut at a space, none dropped, cursor and more as they were", () => {
    const old = sent([long, "uses Bash: ls", "é".repeat(3000), "a\u2028\u2028b"], []);
    expect(old.lines).toHaveLength(4);
    expect(old.lines.every((line) => !line.includes("\u2028") && [...line].length <= 2000)).toBe(true);
    expect(old.lines[0]?.startsWith("says: ``` code line code line")).toBe(true);
    expect(old.lines[0]?.endsWith("code line…")).toBe(true);
    expect(old.lines[1]).toBe("uses Bash: ls");
    expect(old.lines[2]).toBe(`${"é".repeat(1999)}…`);
    expect(old.lines[3]).toBe("a b");
    expect(old).toMatchObject({ cursor: 7, more: true });
    expect(sent(["plain"], [])).toMatchObject({ lines: ["plain"] });
  });

  it("is registered as a capability with a change file, and no minor", () => {
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_prose")).toBe(true);
    expect(forCaps(frame([long]), new Set(["remote_prose"])).type).toBe("remote_lines");
  });
});

describe("remote_line_times: when each line was said, only to a connection that speaks it", () => {
  const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_line_times"]) };
  const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
  const timed = (extra: object): ServerFrame =>
    ({
      type: "remote_lines",
      requestId: "rq-1",
      lines: ["you said: run the tests", "says: done", "you said: and again"],
      cursor: 3,
      state: "waiting",
      more: false,
      ...extra,
    }) as ServerFrame;
  const times = [1_794_013_200_000, 1_794_016_800_000, 0];

  it("carries the times to a connection that says the capability, and lowers them away from one that does not", () => {
    const frame = timed({ times });
    expect(JSON.parse(encodeServerFrame(frame, Speaks))).toMatchObject({ times });
    const old = encodeServerFrame(frame, Not);
    expect(JSON.parse(old)).not.toHaveProperty("times");
    // the lowered frame is a frame an old strict schema takes, and the words are the same
    const { v: _v, ...lowered } = JSON.parse(old) as { v: number };
    expect(lowered).toMatchObject({ lines: (frame as { lines: string[] }).lines });
    expect(serverFrameSchema.safeParse(lowered).success).toBe(true);
    expect(forCaps(timed({}), new Set())).toEqual(timed({}));
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_line_times")).toBe(true);
  });

  it("holds the times to the lines: one number for each, from 0 up to the year 2100", () => {
    expect(serverFrameSchema.safeParse(timed({ times })).success).toBe(true);
    expect(serverFrameSchema.safeParse(timed({})).success).toBe(true);
    for (const bad of [[1], [1, 2, 3, 4], [-1, 2, 3], [1.5, 2, 3], [4_102_444_800_001, 2, 3], ["1", 2, 3]]) {
      expect(serverFrameSchema.safeParse(timed({ times: bad })).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("remote_list_away: the computers a list leaves out, only to a connection that speaks it", () => {
  const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_list_away"]) };
  const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
  const away = [
    { hostId: "host-1", why: "offline" },
    { hostId: "host-2", why: "no_answer" },
  ];
  const listed = (extra: object): ServerFrame => ({ type: "remote_sessions", requestId: "rq-1", sessions: [], ...extra }) as ServerFrame;

  it("carries away to a connection that says the capability, and lowers it away from one that does not", () => {
    expect(JSON.parse(encodeServerFrame(listed({ away }), Speaks))).toMatchObject({ away });
    const old = encodeServerFrame(listed({ away }), Not);
    expect(JSON.parse(old)).not.toHaveProperty("away");
    const { v: _v, ...lowered } = JSON.parse(old) as { v: number };
    expect(serverFrameSchema.safeParse(lowered).success).toBe(true);
    expect(forCaps(listed({}), new Set())).toEqual(listed({}));
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_list_away")).toBe(true);
  });

  it("names each computer once, with a reason from the closed list, and never an empty or long list", () => {
    expect(serverFrameSchema.safeParse(listed({ away })).success).toBe(true);
    expect(serverFrameSchema.safeParse(listed({})).success).toBe(true);
    for (const bad of [
      [],
      [{ hostId: "host-1", why: "gone" }],
      [{ hostId: "host-1" }],
      [{ hostId: "host-1", why: "offline", extra: 1 }],
      [
        { hostId: "host-1", why: "offline" },
        { hostId: "host-1", why: "no_answer" },
      ],
      Array.from({ length: 9 }, (_, index) => ({ hostId: `host-${index}`, why: "offline" })),
    ]) {
      expect(serverFrameSchema.safeParse(listed({ away: bad })).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("remote_by_sylo: the lines your Sylo sent a session are marked, only to a connection that speaks it", () => {
  const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_by_sylo"]) };
  const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
  const marked = (extra: object): ServerFrame =>
    ({
      type: "remote_lines",
      requestId: "rq-1",
      lines: ["you said: before", "says: ok", "you said: run the tests again"],
      cursor: 3,
      state: "waiting",
      more: false,
      ...extra,
    }) as ServerFrame;
  const bySylo = [{ at: 2, from: { app: "chat", by: "sylo", seq: 4 } }];

  it("carries the marks to a connection that says the capability, and lowers them away from one that does not", () => {
    const frame = marked({ bySylo });
    expect(JSON.parse(encodeServerFrame(frame, Speaks))).toMatchObject({ bySylo });
    const old = encodeServerFrame(frame, Not);
    expect(JSON.parse(old)).not.toHaveProperty("bySylo");
    // the lowered frame is a frame an old strict schema takes, and the words are the same
    const { v: _v, ...lowered } = JSON.parse(old) as { v: number };
    expect(lowered).toMatchObject({ lines: (frame as { lines: string[] }).lines });
    expect(serverFrameSchema.safeParse(lowered).success).toBe(true);
    expect(forCaps(marked({}), new Set())).toEqual(marked({}));
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_by_sylo")).toBe(true);
  });

  it("takes a mark with or without its source, and holds the marks to the lines, once each, in order", () => {
    expect(serverFrameSchema.safeParse(marked({ bySylo: [{ at: 0 }, { at: 2, from: { app: "tasks", by: "sylo", run: "t-1" } }] })).success).toBe(true);
    expect(serverFrameSchema.safeParse(marked({ bySylo: [] })).success).toBe(true);
    for (const bad of [
      [{ at: 3 }],
      [{ at: -1 }],
      [{ at: 2 }, { at: 2 }],
      [{ at: 2 }, { at: 0 }],
      [{ at: 1, extra: true }],
      [{ at: 1, from: { app: "nope", by: "sylo" } }],
      [{ at: 1.5 }],
    ]) {
      expect(serverFrameSchema.safeParse(marked({ bySylo: bad })).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("remote_follow: a session read that asks to be told when the session grows, only on a connection that speaks it", () => {
  const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_follow"]) };
  const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
  const read = { type: "remote_read", requestId: "rq-1", hostId: "mac-a", session: SESSION };
  const taken = (frame: unknown, caps: ReadonlySet<string>) =>
    receiveClientFrame("open", JSON.stringify({ v: 1, ...(frame as object) }), { role: "client", minor: PROTOCOL_MINOR, caps });
  const lines = (extra: object): ServerFrame =>
    ({ type: "remote_lines", requestId: "rq-1", lines: ["a"], cursor: 1, state: "working", more: false, ...extra }) as ServerFrame;
  const moved = { type: "remote_moved", hostId: "mac-a", session: SESSION } as ServerFrame;

  it("takes follow on a read of a session, and on no other read", () => {
    expect(accepts({ ...read, follow: true })).toBe(true);
    expect(accepts({ ...read, last: true, follow: true })).toBe(true);
    expect(accepts({ ...read, after: 3, follow: true })).toBe(true);
    for (const bad of [
      { ...read, follow: false },
      { ...read, follow: 1 },
      { ...read, follow: "true" },
      { ...read, task: "a7f3c91e2b", follow: true },
      { type: "remote_read", requestId: "rq-1", hostId: "mac-a", run: RUN, follow: true },
    ]) {
      expect(accepts(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("refuses follow from a connection that did not say remote_follow, and takes it from one that did", () => {
    expect(taken({ ...read, follow: true }, Speaks.caps).ok).toBe(true);
    expect(taken({ ...read, follow: true }, Not.caps)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(taken(read, Not.caps).ok).toBe(true);
  });

  it("says follows on a remote_lines to a connection that speaks it, and lowers it away from one that does not", () => {
    const followed = lines({ follows: true });
    expect(JSON.parse(encodeServerFrame(followed, Speaks))).toMatchObject({ follows: true });
    expect(JSON.parse(encodeServerFrame(followed, Not))).not.toHaveProperty("follows");
    expect(forCaps(lines({}), new Set())).toEqual(lines({}));
    expect(serverFrameSchema.safeParse(followed).success).toBe(true);
    expect(serverFrameSchema.safeParse(lines({ follows: false })).success).toBe(false);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_follow")).toBe(true);
  });

  it("has a remote_moved of exactly type, hostId and session: nothing else is carried, and nothing is optional", () => {
    expect(serverFrameSchema.safeParse(moved).success).toBe(true);
    expect(Object.keys(JSON.parse(encodeServerFrame(moved, Speaks))).sort()).toEqual(["hostId", "session", "type", "v"]);
    for (const bad of [
      { ...moved, lines: ["a"] },
      { ...moved, cursor: 3 },
      { ...moved, requestId: "rq-1" },
      { ...moved, state: "working" },
      { type: "remote_moved", hostId: "mac-a" },
      { type: "remote_moved", session: SESSION },
      { type: "remote_moved", hostId: "mac-a", session: "not-a-session" },
      { type: "remote_moved", hostId: "mac-a", run: RUN },
    ]) {
      expect(serverFrameSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("sends remote_moved only to a connection that speaks remote_follow, as a type its minor does not define is never sent", () => {
    expect(() => encodeServerFrame(moved, Not)).toThrow();
    expect(() => encodeServerFrame(moved, PROTOCOL_MINOR)).toThrow();
    expect(typeMinors.get("remote_moved")).toBe(APPS_MINOR);
  });

  it("takes a host's grew report of a session with the session and nothing else", () => {
    expect(hostAccepts({ type: "host_code", session: SESSION, event: "grew" })).toBe(true);
    for (const bad of [
      { type: "host_code", run: RUN, event: "grew" },
      { type: "host_code", event: "grew" },
      { type: "host_code", session: SESSION, event: "grew", seq: 3 },
      { type: "host_code", session: SESSION, event: "grew", cursor: 3 },
      { type: "host_code", session: SESSION, event: "grew", state: "working" },
      { type: "host_code", session: SESSION, event: "grew", text: "words" },
      { type: "host_code", session: SESSION, event: "grew", tool: "Bash" },
      { type: "host_code", session: SESSION, event: "grew", lines: ["a"] },
    ]) {
      expect(hostAccepts(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("is a client frame no connection may send", () => {
    expect(accepts(moved)).toBe(false);
    expect(taken(moved, Speaks.caps).ok).toBe(false);
  });
});

describe("remote_marks: a session's name, archive and delete kept for every device, only on a connection that speaks it", () => {
  const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_marks"]) };
  const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
  // As it goes over the wire: a member set to undefined is not there.
  const wire = (frame: object): unknown => JSON.parse(JSON.stringify(frame));
  const mark = { type: "remote_mark", hostId: "mac-a", key: SESSION, archived: true };
  const taken = (frame: unknown, caps: ReadonlySet<string>, role: "client" | "companion" = "client") =>
    receiveClientFrame("open", JSON.stringify({ v: 1, ...(frame as object) }), { role, minor: PROTOCOL_MINOR, caps });
  const marks = (list: readonly object[]): ServerFrame => ({ type: "remote_marks", marks: list }) as ServerFrame;
  const kept = { hostId: "mac-a", key: SESSION, name: "Billing fix", archived: AT, at: AT };

  it("takes a name, null, an archive either way and a delete, alone or together, and a run's id or a session's UUID for the key", () => {
    for (const good of [
      { ...mark },
      { ...mark, archived: false },
      { ...mark, archived: undefined, name: "Billing fix" },
      { ...mark, archived: undefined, name: null },
      { ...mark, archived: undefined, deleted: true },
      { ...mark, name: "x", deleted: true },
      { ...mark, key: RUN },
      { ...mark, archived: undefined, name: "a".repeat(80) },
      { ...mark, archived: undefined, name: "😀".repeat(80) },
    ]) {
      expect(accepts(wire(good)), JSON.stringify(good)).toBe(true);
    }
  });

  it("refuses a mark that changes nothing, a delete taken back, a name with a line break, a padded or empty one, 81 code points, and a key that is neither id", () => {
    for (const bad of [
      { type: "remote_mark", hostId: "mac-a", key: SESSION },
      { ...mark, deleted: false },
      { ...mark, archived: undefined, name: "two\nlines" },
      // one line: no line or paragraph separator, no bidirectional override or isolate
      ...["\u2028", "\u2029", "\u202A", "\u202B", "\u202C", "\u202D", "\u202E", "\u2066", "\u2067", "\u2068", "\u2069"].map((each) => ({
        ...mark,
        archived: undefined,
        name: `a${each}b`,
      })),
      { ...mark, archived: undefined, name: " padded" },
      { ...mark, archived: undefined, name: "padded " },
      { ...mark, archived: undefined, name: "" },
      { ...mark, archived: undefined, name: "a".repeat(81) },
      { ...mark, archived: undefined, name: "😀".repeat(81) },
      { ...mark, key: "../etc" },
      { ...mark, key: UPPER_RUN },
      { ...mark, hostId: undefined },
      { ...mark, at: AT },
    ]) {
      expect(accepts(wire(bad)), JSON.stringify(bad)).toBe(false);
    }
  });

  it("leaves a set of marks at their longest the room of a frame: the byte bound plus the frame's own words fits MAX_FRAME_BYTES", () => {
    const longest = {
      hostId: "h".repeat(64),
      key: RUN,
      name: "😀".repeat(80),
      archived: Number.MAX_SAFE_INTEGER,
      deleted: Number.MAX_SAFE_INTEGER,
      at: Number.MAX_SAFE_INTEGER,
    };
    expect(() => encodeServerFrame(marks([longest]), Speaks)).not.toThrow();
    expect(remoteMarkBytes(longest)).toBeLessThan(540);
    expect(MAX_REMOTE_MARKS_BYTES + 4096).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(Math.floor(MAX_REMOTE_MARKS_BYTES / remoteMarkBytes(longest))).toBeGreaterThan(200);
  });

  it("refuses a mark from a connection that did not say remote_marks as an unknown type, and takes it from one that did, a companion's included", () => {
    expect(taken(mark, Speaks.caps).ok).toBe(true);
    expect(taken(mark, Speaks.caps, "companion").ok).toBe(true);
    expect(taken(mark, Not.caps)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(taken(mark, Not.caps, "companion")).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(taken(wire({ ...mark, archived: undefined }), Speaks.caps)).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("tells the set whole to a connection that speaks it, each session once, at most 1000", () => {
    expect(serverFrameSchema.safeParse(marks([kept, { hostId: "mac-a", key: RUN, deleted: AT, at: AT }])).success).toBe(true);
    expect(serverFrameSchema.safeParse(marks([])).success).toBe(true);
    expect(serverFrameSchema.safeParse(marks([{ hostId: "mac-a", key: SESSION, at: 1 }])).success).toBe(true);
    expect(JSON.parse(encodeServerFrame(marks([kept]), Speaks))).toMatchObject({ type: "remote_marks", marks: [kept] });
    expect(serverFrameSchema.safeParse(marks([kept, { ...kept, at: AT + 1 }])).success).toBe(false);
    expect(serverFrameSchema.safeParse(marks([{ ...kept, hostId: "mac-b" }, kept])).success).toBe(true);
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ hostId: "mac-a", key: `r${index.toString(16).padStart(16, "0")}`, at: index }));
    expect(serverFrameSchema.safeParse(marks(many(1000))).success).toBe(true);
    expect(serverFrameSchema.safeParse(marks(many(1001))).success).toBe(false);
    for (const bad of [
      { ...kept, name: "" },
      { ...kept, archived: -1 },
      { ...kept, deleted: true },
      { ...kept, extra: 1 },
      { hostId: "mac-a", key: SESSION },
    ]) {
      expect(serverFrameSchema.safeParse(marks([bad])).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("never sends the set to a connection that does not speak it: the encoder lowers it away, and its minor is Remote's", () => {
    expect(() => encodeServerFrame(marks([kept]), Not)).toThrow();
    expect(() => encodeServerFrame(marks([kept]), PROTOCOL_MINOR)).toThrow();
    expect(typeMinors.get("remote_marks")).toBe(APPS_MINOR);
    expect(typeMinors.get("remote_mark")).toBe(APPS_MINOR);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_marks")).toBe(true);
  });

  it("is a client frame the server never sends, and a server frame no client sends", () => {
    expect(serverFrameSchema.safeParse(mark).success).toBe(false);
    expect(accepts(marks([kept]))).toBe(false);
    expect(taken(marks([kept]), Speaks.caps).ok).toBe(false);
  });
});

describe("remote_model: the model a session last answered with, only to a connection that speaks it", () => {
  const frame = (model: string): ServerFrame => ({ type: "remote_lines", requestId: "rq-1", lines: ["a"], cursor: 1, state: "working", more: false, model });
  const sent = (model: string, caps: readonly string[]) =>
    JSON.parse(encodeServerFrame(frame(model), { minor: PROTOCOL_MINOR, caps: new Set(caps) })) as { model?: string };

  it("carries the model to a connection that says the capability, and lowers it away from one that does not", () => {
    expect(sent("claude-opus-5-5", ["remote_model"]).model).toBe("claude-opus-5-5");
    expect(sent("claude-opus-5-5", [])).not.toHaveProperty("model");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_model")).toBe(true);
  });

  it("holds the model to a plain word of the program's own naming", () => {
    for (const bad of ["two words", "", "x".repeat(65), "<synthetic>"]) {
      expect(() => encodeServerFrame(frame(bad), { minor: PROTOCOL_MINOR, caps: new Set(["remote_model"]) })).toThrow();
    }
  });
});
