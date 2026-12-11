// Remote end to end in a dev user's Sylo: a device's `remote_*` frames, a scripted code host on a host connection, and what the device hears. The
// approval cards of a question before a tool need the account's keys and are tested with the desk (remote.test.ts, approvals-code.test.ts).
import { env } from "cloudflare:workers";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import {
  type ClientFrame,
  type HostCallFrame,
  type HostFrame,
  REMOTE_FOLDERS_MINOR,
  REMOTE_MODE_MINOR,
  REMOTE_READABLE_MINOR,
  REMOTE_RESUMES_MINOR,
  REMOTE_TAIL_MINOR,
  REMOTE_TASKS_MINOR,
  type ServerFrame,
  type ToHostFrame,
} from "@sylo/protocol/client/frames";
import { REMOTE_FILES_MINOR } from "@sylo/protocol/client/remote-files";
import { REMOTE_MODELS_MINOR } from "@sylo/protocol/client/remote-models";
import { describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { CODE_FOLLOW_OP, CODE_MODELS_OP, CODE_OPS, FakeCodeHost, type FakeHostOptions, pictureKey } from "./remote-fake-host.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const WAIT_MS = 20_000;
const SECRET = "s".repeat(43);
const FOLDER = "~/Developer/app";

/** The scripted host on a real host connection: it answers each call the Sylo sends and tells what its runs do. */
class Mac {
  readonly fake: FakeCodeHost;
  readonly frames: ToHostFrame[] = [];
  readonly #socket: WebSocket;
  #answering = Promise.resolve();

  constructor(socket: WebSocket, fake: FakeCodeHost) {
    this.#socket = socket;
    this.fake = fake;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        throw new Error(`the host refused a server frame: ${decoded.code}`);
      }
      this.frames.push(decoded.frame);
      if (decoded.frame.type === "host_call") {
        const call: HostCallFrame = decoded.frame;
        this.#answering = this.#answering.then(async () => {
          const { result, reports } = await fake.receive(call);
          this.send(result, ...reports);
        });
      }
    });
    socket.accept();
  }

  send(...frames: HostFrame[]): void {
    for (const frame of frames) {
      this.#socket.send(encodeHostFrame(frame));
    }
  }

  async tick(): Promise<void> {
    this.send(...(await this.fake.tick()));
  }

  close(): void {
    this.#socket.close(1000);
  }

  calls(op: string): HostCallFrame[] {
    return this.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call" && frame.op === op);
  }
}

async function mac(userId: string, options: Partial<FakeHostOptions> = {}, again?: FakeCodeHost): Promise<Mac> {
  const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const host = new Mac(response.webSocket, again ?? new FakeCodeHost({ hostId: "mac-a", secret: SECRET, script: [], ...options }));
  host.send(...host.fake.hello());
  return host;
}

async function device(userId: string, minor: number = SERVER_MINOR, caps?: string[]): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0", ...(caps === undefined ? {} : { caps }) });
  await current.drain();
  return current;
}

/** A device at the newest minor that says `remote_machine` in its hello, as the apps do; `device` alone is one that says no names. */
async function speaker(userId: string): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: ["remote_machine"] });
  await current.drain();
  return current;
}

let asked = 0;

/** The person's sessions as a fresh `remote_list` is answered now. */
async function listed(current: Device): Promise<Extract<ServerFrame, { type: "remote_sessions" }>["sessions"]> {
  const requestId = `rq-list-${asked++}`;
  current.send({ type: "remote_list", requestId });
  const frame = await answer(current, requestId);
  if (frame.type !== "remote_sessions") {
    throw new Error(`not a list: ${frame.type}`);
  }
  return frame.sessions;
}

/** The frame that answers `requestId`, once it comes. */
async function answer(current: Device, requestId: string): Promise<ServerFrame> {
  return (await current.until((frame) => "requestId" in frame && frame.requestId === requestId, WAIT_MS)).frame;
}

describe("Remote over a device host", () => {
  it("starts a run, lists it, reads its lines as the host reports them, gives it words, ends its turn, and reads the end", async () => {
    const userId = "remote-wire-1";
    const current = await device(userId);
    const host = await mac(userId, { script: [{ say: "Reading the code." }, { wait: true }, { end: 0 }] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));

    current.send({ type: "remote_start", requestId: "rq-start", hostId: "mac-a", folder: FOLDER, text: "Fix the build" });
    const started = await answer(current, "rq-start");
    expect(started).toMatchObject({ type: "remote_result", outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/) });
    const run = started.type === "remote_result" ? (started.runId as string) : "";

    // a retry of the same start is the same run, and the host ran one
    current.send({ type: "remote_start", requestId: "rq-start", hostId: "mac-a", folder: FOLDER, text: "Fix the build" });
    await vi.waitFor(() => expect(current.arrivals.filter(({ frame }) => frame.type === "remote_result" && frame.requestId === "rq-start")).toHaveLength(2));
    const again = current.arrivals.filter(({ frame }) => frame.type === "remote_result" && frame.requestId === "rq-start")[1]?.frame;
    expect(again).toMatchObject({ outcome: "ok", runId: run });
    expect(host.calls("code_run")).toHaveLength(1);

    expect(await listed(current)).toMatchObject([{ hostId: "mac-a", run, runId: run, folder: FOLDER, title: "Fix the build", state: "working" }]);

    await host.tick();
    current.send({ type: "remote_read", requestId: "rq-read-1", hostId: "mac-a", run });
    expect(await answer(current, "rq-read-1")).toMatchObject({
      type: "remote_lines",
      lines: ["You: Fix the build", "Reading the code."],
      cursor: 2,
      state: "working",
      more: false,
    });

    await host.tick();
    await vi.waitFor(async () => expect((await listed(current))[0]?.state).toBe("waiting"));

    current.send({ type: "remote_send", requestId: "rq-send", hostId: "mac-a", run, text: "Also run the linter." });
    expect(await answer(current, "rq-send")).toEqual({ type: "remote_result", requestId: "rq-send", outcome: "ok" });
    current.send({ type: "remote_interrupt", requestId: "rq-int", hostId: "mac-a", run });
    expect(await answer(current, "rq-int")).toMatchObject({ outcome: "ok" });

    // resume: reading again from the cursor held gives the lines after it, none twice
    current.send({ type: "remote_read", requestId: "rq-read-2", hostId: "mac-a", run, after: 2 });
    const rest = await answer(current, "rq-read-2");
    expect(rest).toMatchObject({ type: "remote_lines", lines: ["You: Also run the linter.", "The turn was interrupted."], cursor: 4, more: false });
  });

  it("starts a run in the mode that asks nothing for a device of minor 230, and refuses it as an invalid frame from one below, sending the host nothing", async () => {
    const userId = "remote-wire-mode";
    const host = await mac(userId, { script: [{ wait: true }] });
    const current = await device(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    expect(REMOTE_MODE_MINOR).toBe(230);
    current.send({ type: "remote_start", requestId: "rq-unasked", hostId: "mac-a", folder: FOLDER, text: "Go", mode: "bypassPermissions" });
    expect(await answer(current, "rq-unasked")).toMatchObject({ type: "remote_result", outcome: "ok" });
    expect(host.calls("code_run")[0]?.args).toMatchObject({ mode: "bypassPermissions" });

    const lower = await connect(userId);
    lower.send({ type: "hello", minor: REMOTE_MODE_MINOR - 1, afterSeq: 0, client: "test/1.0" });
    await lower.drain();
    lower.send({ type: "remote_start", requestId: "rq-low", hostId: "mac-a", folder: FOLDER, text: "Go", mode: "bypassPermissions" });
    expect((await lower.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ type: "error", code: "invalid_frame" });
    expect(host.calls("code_run")).toHaveLength(1);
    // the same connection may still start in either of the other modes
    lower.send({ type: "remote_start", requestId: "rq-low-2", hostId: "mac-a", folder: FOLDER, text: "Go", mode: "acceptEdits" });
    expect(await answer(lower, "rq-low-2")).toMatchObject({ type: "remote_result", outcome: "ok" });
    expect(host.calls("code_run")).toHaveLength(2);
  });

  it("answers a device that has no host online: offline, and nothing sent", async () => {
    const current = await device("remote-wire-2");
    current.send({ type: "remote_start", requestId: "rq-1", hostId: "mac-x", folder: FOLDER, text: "Go" });
    expect(await answer(current, "rq-1")).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "refused", code: "offline" });
    expect(await listed(current)).toEqual([]);
  });

  it("keeps a run across the host's reconnect: it is offline meanwhile, and the state the host tells after its hello is taken", async () => {
    const userId = "remote-wire-3";
    const current = await device(userId);
    const host = await mac(userId, { script: [{ wait: true }] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_start", requestId: "rq-start", hostId: "mac-a", folder: FOLDER, text: "Go" });
    const started = await answer(current, "rq-start");
    const run = started.type === "remote_result" ? (started.runId as string) : "";
    await host.tick();
    host.close();
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "offline"));
    expect(await listed(current)).toMatchObject([{ run, state: "offline" }]);
    // the same scripted host (and runs) comes back
    const back = await mac(userId, {}, host.fake);
    back.send(...(await host.fake.reconnect()));
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    await vi.waitFor(async () => expect((await listed(current))[0]?.state).toBe("waiting"));
  });

  it("drops a host's report of a run it never started, sending the host nothing back", async () => {
    const userId = "remote-wire-4";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const before = host.frames.length;
    host.send({ type: "host_code", run: "r00000000000000aa", event: "state", state: "ended", exit: 0, cursor: 1 });
    expect(await listed(current)).toEqual([]);
    expect(host.frames.slice(before).filter((frame) => frame.type === "error")).toEqual([]);
  });

  describe("a session read from its end and upwards (rule 844, minor 229)", () => {
    const Session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
    const transcript = Array.from({ length: 200 }, (_, index) => `says: line ${index + 1}`);
    const sessions = [{ session: Session, folder: FOLDER, first: "Fix the build", state: "ended" as const, minutes: 5, lines: transcript }];

    it("opens on the newest page in one call and walks up, a page at a time, to the first line: each line once, in order, none skipped", async () => {
      const userId = "remote-wire-tail-1";
      const current = await device(userId);
      const host = await mac(userId, { sessions, hostWords: true });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.send({ type: "remote_read", requestId: "rq-last", hostId: "mac-a", session: Session, last: true });
      const newest = await answer(current, "rq-last");
      expect(newest).toMatchObject({ type: "remote_lines", cursor: 200, state: "ended", more: false, first: 141, earlier: true });
      const taken: string[][] = [newest.type === "remote_lines" ? newest.lines : []];
      let above = newest.type === "remote_lines" ? (newest.first as number) : 0;
      let earlier = true;
      let calls = 1;
      while (earlier) {
        const requestId = `rq-before-${calls}`;
        current.send({ type: "remote_read", requestId, hostId: "mac-a", session: Session, before: above });
        const page = await answer(current, requestId);
        if (page.type !== "remote_lines") {
          throw new Error(`not a page: ${page.type}`);
        }
        expect(page.more).toBe(false);
        taken.push(page.lines);
        above = page.first as number;
        earlier = page.earlier === true;
        calls += 1;
      }
      expect(calls).toBe(4);
      expect(
        taken
          .reverse()
          .flat()
          .map((line) => line.replace(/^says: /u, "")),
      ).toEqual(transcript.map((line) => line.replace(/^says: /u, "")));
      // The host was asked for the end and then above a line, never from the first line.
      expect(host.calls("code_session_read").map((call) => call.args)).toEqual([
        { session: Session, last: true },
        { session: Session, before: 141 },
        { session: Session, before: 81 },
        { session: Session, before: 21 },
      ]);
    });

    it("sets `first` at the first line it kept when the wire cannot carry the whole page the host gave, so no line is left between the pages", async () => {
      const userId = "remote-wire-tail-5";
      const current = await device(userId);
      const long = Array.from({ length: 100 }, (_, index) => `${index + 1}: ${"w".repeat(294)}`);
      const host = await mac(userId, {
        sessions: [{ session: Session, folder: FOLDER, first: "Long lines", state: "ended" as const, minutes: 5, lines: long }],
      });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.send({ type: "remote_read", requestId: "rq-long-last", hostId: "mac-a", session: Session, last: true });
      const page = await answer(current, "rq-long-last");
      if (page.type !== "remote_lines") {
        throw new Error("a page");
      }
      // the host gave lines 41 to 100; the wire holds 12000 characters, so the newest 40 of them are kept and the page above ends before the first of those
      expect(page.lines.length).toBeLessThan(60);
      expect(page.lines.at(-1)?.startsWith("100: ")).toBe(true);
      expect(page.first).toBe(100 - page.lines.length + 1);
      expect(page.lines[0]?.startsWith(`${page.first}: `)).toBe(true);
      expect(page.earlier).toBe(true);
      current.send({ type: "remote_read", requestId: "rq-long-before", hostId: "mac-a", session: Session, before: page.first as number });
      const above = await answer(current, "rq-long-before");
      if (above.type !== "remote_lines") {
        throw new Error("a page above");
      }
      expect(above.lines.at(-1)?.startsWith(`${(page.first as number) - 1}: `)).toBe(true);
      expect(host.calls("code_session_read").map((call) => call.args)).toEqual([
        { session: Session, last: true },
        { session: Session, before: page.first },
      ]);
    });

    it("carries the program's lines whole to a connection that speaks remote_prose, and flat and cut to one that does not, none dropped", async () => {
      const userId = "remote-wire-prose-1";
      const answer_ = `says: \u0060\u0060\u0060\u2028${"code line\u2028".repeat(600)}\u0060\u0060\u0060`;
      const lines = [answer_, "uses Bash: ls", `says: ${"word ".repeat(1200)}`];
      const host = await mac(userId, { sessions: [{ session: Session, folder: FOLDER, first: "Prose", state: "ended" as const, minutes: 5, lines }] });
      const speaks = await device(userId, SERVER_MINOR, ["remote_prose"]);
      const old = await device(userId);
      await speaks.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      speaks.send({ type: "remote_read", requestId: "rq-prose", hostId: "mac-a", session: Session, after: 0 });
      const whole = await answer(speaks, "rq-prose");
      if (whole.type !== "remote_lines") {
        throw new Error("a page");
      }
      expect(whole.lines.slice(0, 2)).toEqual([answer_, "uses Bash: ls"]);
      old.send({ type: "remote_read", requestId: "rq-flat", hostId: "mac-a", session: Session, after: 0 });
      const flat = await answer(old, "rq-flat");
      if (flat.type !== "remote_lines") {
        throw new Error("a page");
      }
      expect(flat.lines).toHaveLength(whole.lines.length);
      expect(flat.cursor).toBe(whole.cursor);
      expect(flat.lines.every((line) => !line.includes("\u2028") && [...line].length <= 2000)).toBe(true);
      expect(flat.lines[0]?.startsWith("says: ``` code line code line")).toBe(true);
      expect(host.calls("code_session_read")).toHaveLength(2);
    });

    it("tells no `first` or `earlier` to a connection below the minor, and takes neither `last` nor `before` from one", async () => {
      const userId = "remote-wire-tail-2";
      const current = await connect(userId);
      current.send({ type: "hello", minor: REMOTE_TAIL_MINOR - 1, afterSeq: 0, client: "test/1.0" });
      await current.drain();
      await mac(userId, { sessions });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.send({ type: "remote_read", requestId: "rq-old-last", hostId: "mac-a", session: Session, last: true });
      expect((await current.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ type: "error", code: "invalid_frame" });
      current.send({ type: "remote_read", requestId: "rq-old-before", hostId: "mac-a", session: Session, before: 20 });
      expect((await current.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ type: "error", code: "invalid_frame" });
      // The read after a line it always had is answered as it was, with nothing of what is above.
      current.send({ type: "remote_read", requestId: "rq-old-after", hostId: "mac-a", session: Session, after: 198 });
      const rest = await answer(current, "rq-old-after");
      expect(rest).toMatchObject({ type: "remote_lines", cursor: 200, more: false });
      expect(rest).not.toHaveProperty("first");
      expect(rest).not.toHaveProperty("earlier");
    });

    it("reads on as before from a host that does not know `last`: the first page after line 0, and no word of what is above", async () => {
      const userId = "remote-wire-tail-3";
      const current = await device(userId);
      const host = await mac(userId, { sessions, readsFromStart: true });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.send({ type: "remote_read", requestId: "rq-last-old-host", hostId: "mac-a", session: Session, last: true });
      const page = await answer(current, "rq-last-old-host");
      expect(page).toMatchObject({ type: "remote_lines", cursor: 60, more: true });
      expect(page).not.toHaveProperty("first");
      expect(page).not.toHaveProperty("earlier");
      expect(host.calls("code_session_read").map((call) => call.args)).toEqual([
        { session: Session, last: true },
        { session: Session, after: 0 },
      ]);
      // `before` has no older way: the host's refusal is the answer.
      current.send({ type: "remote_read", requestId: "rq-before-old-host", hostId: "mac-a", session: Session, before: 100 });
      expect(await answer(current, "rq-before-old-host")).toMatchObject({ type: "remote_result", outcome: "refused", code: "invalid_args" });
    });

    it("refuses a run read from its end and a read that names two places", async () => {
      const userId = "remote-wire-tail-4";
      const current = await device(userId);
      await mac(userId, { sessions });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.sendText(JSON.stringify({ v: 1, type: "remote_read", requestId: "rq-run-last", hostId: "mac-a", run: "r0000000000000001", last: true }));
      expect((await current.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ code: "invalid_frame" });
      current.sendText(JSON.stringify({ v: 1, type: "remote_read", requestId: "rq-two", hostId: "mac-a", session: Session, last: true, before: 9 }));
      expect((await current.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ code: "invalid_frame" });
    });
  });

  describe("background tasks (rule 844)", () => {
    const Session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
    const tasks = [
      {
        id: "ab12cd34ef",
        kind: "agent" as const,
        state: "running" as const,
        text: "Audit the spec",
        lines: ["says: reading the spec", "uses Read: spec.md"],
      },
      { id: "bn62g2bmx", kind: "shell" as const, state: "finished" as const, text: "pnpm dev --port 4000", lines: ["output: ready on :4000"] },
    ];
    const withTasks = [
      { session: Session, folder: FOLDER, first: "Audit", state: "working" as const, minutes: 1, lines: ["you said: audit", "says: on it"], tasks },
    ];

    it("tells a session's tasks with its page, and reads one task's lines by its id through the host's own `task`", async () => {
      const userId = "remote-wire-tasks-1";
      const current = await device(userId);
      const host = await mac(userId, { sessions: withTasks });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.send({ type: "remote_read", requestId: "rq-tasks", hostId: "mac-a", session: Session, last: true });
      expect(await answer(current, "rq-tasks")).toMatchObject({
        type: "remote_lines",
        lines: ["you said: audit", "says: on it"],
        tasks: [
          { id: "ab12cd34ef", kind: "agent", state: "running", text: "Audit the spec" },
          { id: "bn62g2bmx", kind: "shell", state: "finished", text: "pnpm dev --port 4000" },
        ],
      });
      current.send({ type: "remote_read", requestId: "rq-task", hostId: "mac-a", session: Session, task: "ab12cd34ef", last: true });
      const own = await answer(current, "rq-task");
      expect(own).toMatchObject({ type: "remote_lines", lines: ["says: reading the spec", "uses Read: spec.md"], cursor: 2, more: false });
      expect(own).not.toHaveProperty("tasks");
      current.send({ type: "remote_read", requestId: "rq-nope", hostId: "mac-a", session: Session, task: "af0000000000000000", last: true });
      expect(await answer(current, "rq-nope")).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_found" });
      expect(host.calls("code_session_read").map((call) => call.args)).toEqual([
        { session: Session, last: true },
        { session: Session, task: "ab12cd34ef", last: true },
        { session: Session, task: "af0000000000000000", last: true },
      ]);
    });

    it("tells a task's facts only to a connection that speaks `remote_task_facts`, and no connection a task's own page", async () => {
      const userId = "remote-wire-tasks-facts";
      const facts = { model: "claude-sonnet-5-5", startedMs: 1_794_013_200_000, tokens: 477_600, uses: 192 };
      const agent = { id: "ab12cd34ef", kind: "agent" as const, state: "running" as const, text: "Audit the spec", lines: ["says: reading the spec"], facts };
      const command = { id: "bn62g2bmx", kind: "shell" as const, state: "finished" as const, text: "pnpm dev --port 4000", lines: ["output: ready on :4000"] };
      const host = await mac(userId, {
        sessions: [
          { session: Session, folder: FOLDER, first: "Audit", state: "working" as const, minutes: 1, lines: ["says: on it"], tasks: [agent, command] },
        ],
      });
      const speaking = await device(userId, SERVER_MINOR, ["remote_task_facts"]);
      await speaking.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      speaking.send({ type: "remote_read", requestId: "rq-facts", hostId: "mac-a", session: Session, last: true });
      const said = await answer(speaking, "rq-facts");
      expect(said).toMatchObject({ tasks: [{ id: "ab12cd34ef", facts }, { id: "bn62g2bmx" }] });
      expect((said as { tasks: object[] }).tasks[1]).not.toHaveProperty("facts");
      const silent = await device(userId);
      silent.send({ type: "remote_read", requestId: "rq-nofacts", hostId: "mac-a", session: Session, last: true });
      const lowered = await answer(silent, "rq-nofacts");
      expect(lowered).toMatchObject({ tasks: [{ id: "ab12cd34ef" }, { id: "bn62g2bmx" }] });
      expect((lowered as { tasks: object[] }).tasks[0]).not.toHaveProperty("facts");
      expect(host.calls("code_session_read")).toHaveLength(2);
    });

    it("tells a run's tasks and reads one's newest page, and the page above a line, with `code_events`", async () => {
      const userId = "remote-wire-tasks-2";
      const current = await device(userId);
      const host = await mac(userId, { script: [{ say: "Working." }, { wait: true }], runTasks: tasks });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.send({ type: "remote_start", requestId: "rq-start-t", hostId: "mac-a", folder: FOLDER, text: "Go" });
      const started = await answer(current, "rq-start-t");
      const run = started.type === "remote_result" ? (started.runId as string) : "";
      await host.tick();
      current.send({ type: "remote_read", requestId: "rq-run", hostId: "mac-a", run });
      expect(await answer(current, "rq-run")).toMatchObject({
        type: "remote_lines",
        tasks: [
          { id: "ab12cd34ef", state: "running" },
          { id: "bn62g2bmx", state: "finished" },
        ],
      });
      current.send({ type: "remote_read", requestId: "rq-run-last", hostId: "mac-a", run, task: "bn62g2bmx", last: true });
      expect(await answer(current, "rq-run-last")).toMatchObject({ type: "remote_lines", lines: ["output: ready on :4000"] });
      current.send({ type: "remote_read", requestId: "rq-run-before", hostId: "mac-a", run, task: "bn62g2bmx", before: 2 });
      expect(await answer(current, "rq-run-before")).toMatchObject({ type: "remote_lines", lines: ["output: ready on :4000"] });
      expect(host.calls("code_events").map((call) => call.args)).toEqual([
        { run, after: 0 },
        { run, task: "bn62g2bmx" },
        { run, task: "bn62g2bmx", before: 2 },
      ]);
    });

    it("tells no tasks to a connection below the minor, and takes no `task` from one", async () => {
      const userId = "remote-wire-tasks-3";
      const current = await connect(userId);
      current.send({ type: "hello", minor: REMOTE_TASKS_MINOR - 1, afterSeq: 0, client: "test/1.0" });
      await current.drain();
      await mac(userId, { sessions: withTasks });
      await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
      current.send({ type: "remote_read", requestId: "rq-old-task", hostId: "mac-a", session: Session, task: "ab12cd34ef", last: true });
      expect((await current.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ code: "invalid_frame" });
      current.send({ type: "remote_read", requestId: "rq-old-read", hostId: "mac-a", session: Session, last: true });
      const page = await answer(current, "rq-old-read");
      expect(page).toMatchObject({ type: "remote_lines", lines: ["you said: audit", "says: on it"] });
      expect(page).not.toHaveProperty("tasks");
    });
  });

  it("names the session a run carries on to a connection that reads it, and sends the entry without it to one below minor 239", async () => {
    const userId = "remote-wire-5";
    const session = "0a1b2c3d-0000-4000-8000-000000000001";
    const current = await device(userId);
    const older = await device(userId, REMOTE_RESUMES_MINOR - 1);
    const host = await mac(userId, { sessions: [{ session, folder: FOLDER, first: "Fix the footer", state: "ended", minutes: 90 }] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_send", requestId: "rq-carry", hostId: "mac-a", session, text: "Now the header." });
    const carried = await answer(current, "rq-carry");
    const run = carried.type === "remote_result" ? (carried.runId as string) : "";
    expect(run).toMatch(/^r[0-9a-f]{16}$/);
    // a session of the person's is carried on as a copy (`code_session_fork`): the host's `code_run` finds only its own runs
    expect(host.calls("code_session_fork")).toHaveLength(1);
    expect(host.calls("code_run")).toHaveLength(0);
    expect((await listed(current)).find((each) => each.run === run)).toMatchObject({ resumes: session });
    const seen = (await listed(older)).find((each) => each.run === run);
    expect(seen).toMatchObject({ run, runId: run, title: "Fix the footer" });
    expect(seen).not.toHaveProperty("resumes");
  });
  it("lists a session of the person's whose folder is not turned on, marked, opens none of its lines to the host, and leaves it out for a connection below minor 262", async () => {
    const userId = "remote-wire-readable";
    const off = "0a1b2c3d-0000-4000-8000-0000000000b1";
    const on = "0a1b2c3d-0000-4000-8000-0000000000b2";
    const current = await device(userId);
    const older = await device(userId, REMOTE_READABLE_MINOR - 1);
    const host = await mac(userId, {
      sessions: [
        { session: on, folder: FOLDER, first: "Fix the footer", state: "waiting", minutes: 5, lines: ["you said: Fix the footer"] },
        { session: off, folder: "~/Developer/other", first: "Plan the other thing", state: "ended", minutes: 30, readable: false },
      ],
    });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const seen = await listed(current);
    expect(seen.find((each) => each.session === on)).not.toHaveProperty("readable");
    expect(seen.find((each) => each.session === off)).toMatchObject({
      readable: false,
      folder: "~/Developer/other",
      title: "Plan the other thing",
      state: "ended",
    });
    const below = await listed(older);
    expect(below.map((each) => each.session)).toEqual([on]);
    // Opening it asks the host what the host answers as a session that is not there: nothing of it comes back.
    current.send({ type: "remote_read", requestId: "rq-off", hostId: "mac-a", session: off, after: 0 });
    expect(await answer(current, "rq-off")).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_found" });
    expect(host.calls("code_session_read")).toHaveLength(1);
  });

  it("says a computer has Remote off to a connection that speaks remote_machine, and plainly empty to one that does not (capability remote_machine)", async () => {
    const userId = "remote-wire-machine-off";
    const speaking = await speaker(userId);
    const plain = await device(userId);
    const host = await mac(userId, {
      remote: false,
      folders: ["- project, in ~/Developer/ignored"],
      sessions: [{ session: "0a1b2c3d-0000-4000-8000-0000000000c1", folder: FOLDER, first: "Fix the footer", state: "ended", minutes: 5 }],
    });
    await speaking.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    speaking.send({ type: "remote_folders", requestId: "rq-off", hostId: "mac-a" });
    expect(await answer(speaking, "rq-off")).toEqual({ type: "remote_folder_list", requestId: "rq-off", hostId: "mac-a", folders: [], off: true });
    plain.send({ type: "remote_folders", requestId: "rq-off-plain", hostId: "mac-a" });
    expect(await answer(plain, "rq-off-plain")).toEqual({ type: "remote_folder_list", requestId: "rq-off-plain", hostId: "mac-a", folders: [] });
    expect(host.calls("code_folders")).toHaveLength(2);
    // every session of a computer with Remote off is listed and cannot be read, as before, and no frame of a device can change that
    expect((await listed(speaking))[0]).toMatchObject({ readable: false });
    expect((await listed(speaking))[0]).not.toHaveProperty("access");
    // the same computer with Remote on lists its folders without `off`
    const on = await mac("remote-wire-machine-on", { folders: ["- project, in ~/Developer/app"] });
    const onDevice = await speaker("remote-wire-machine-on");
    await onDevice.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    onDevice.send({ type: "remote_folders", requestId: "rq-on", hostId: "mac-a" });
    const onList = await answer(onDevice, "rq-on");
    expect(onList).toMatchObject({ folders: [{ path: "~/Developer/app", kind: "project" }] });
    expect(onList).not.toHaveProperty("off");
    expect(on.calls("code_folders")).toHaveLength(1);
  });

  it("names the macOS folder a session needs access to, refuses it folder_access with the place, and lowers both for a connection that does not speak remote_machine (capability remote_machine)", async () => {
    const userId = "remote-wire-machine-access";
    const guarded = "0a1b2c3d-0000-4000-8000-0000000000d1";
    const open = "0a1b2c3d-0000-4000-8000-0000000000d2";
    const speaking = await speaker(userId);
    const plain = await device(userId);
    const host = await mac(userId, {
      sessions: [
        { session: open, folder: FOLDER, first: "Fix the footer", state: "waiting", minutes: 5, lines: ["you said: Fix the footer"] },
        { session: guarded, folder: "~/Documents/notes", first: "Plan the notes", state: "waiting", minutes: 30, access: "documents" },
      ],
    });
    await speaking.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const seen = await listed(speaking);
    expect(seen.find((each) => each.session === open)).not.toHaveProperty("access");
    expect(seen.find((each) => each.session === guarded)).toMatchObject({
      readable: false,
      access: "documents",
      folder: "~/Documents/notes",
      title: "Plan the notes",
    });
    expect((await listed(plain)).find((each) => each.session === guarded)).toMatchObject({ readable: false, folder: "~/Documents/notes" });
    expect((await listed(plain)).find((each) => each.session === guarded)).not.toHaveProperty("access");

    speaking.send({ type: "remote_read", requestId: "rq-guarded", hostId: "mac-a", session: guarded, after: 0 });
    expect(await answer(speaking, "rq-guarded")).toEqual({
      type: "remote_result",
      requestId: "rq-guarded",
      outcome: "refused",
      code: "folder_access",
      detail: "documents",
    });
    plain.send({ type: "remote_read", requestId: "rq-guarded-plain", hostId: "mac-a", session: guarded, after: 0 });
    expect(await answer(plain, "rq-guarded-plain")).toEqual({ type: "remote_result", requestId: "rq-guarded-plain", outcome: "refused", code: "not_found" });
    speaking.send({ type: "remote_send", requestId: "rq-guarded-send", hostId: "mac-a", session: guarded, text: "Go on." });
    expect(await answer(speaking, "rq-guarded-send")).toMatchObject({ outcome: "refused", code: "folder_access", detail: "documents" });
    expect(host.calls("code_session_read")).toHaveLength(2);
  });

  it("lists the folders a new session can start in to a connection at minor 240, and to one below it answers an unknown frame and asks the host nothing", async () => {
    const userId = "remote-wire-6";
    const current = await device(userId);
    const older = await device(userId, REMOTE_FOLDERS_MINOR - 1);
    const host = await mac(userId, { folders: ["- session, last active 4 minutes ago, in ~/Developer/app", "- project, in ~/Developer/site"] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_folders", requestId: "rq-folders", hostId: "mac-a" });
    const listedFolders = await answer(current, "rq-folders");
    expect(listedFolders).toMatchObject({
      type: "remote_folder_list",
      hostId: "mac-a",
      folders: [
        { path: "~/Developer/app", name: "app", kind: "session", at: expect.any(Number) },
        { path: "~/Developer/site", name: "site", kind: "project" },
      ],
    });
    expect(host.calls("code_folders")).toHaveLength(1);
    older.send({ type: "remote_folders", requestId: "rq-old", hostId: "mac-a" });
    const refused = await older.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error", code: "unknown_frame" });
    expect(host.calls("code_folders")).toHaveLength(1);
  });

  it("gives a run the mode and model of its words only to a connection at minor 240, and a connection below it is refused the members before the host hears of them", async () => {
    const userId = "remote-wire-7";
    const current = await device(userId);
    const older = await device(userId, REMOTE_FOLDERS_MINOR - 1);
    const host = await mac(userId, { script: [{ wait: true }] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_start", requestId: "rq-start", hostId: "mac-a", folder: FOLDER, text: "Go" });
    const started = await answer(current, "rq-start");
    const run = started.type === "remote_result" ? (started.runId as string) : "";
    current.send({ type: "remote_send", requestId: "rq-send", hostId: "mac-a", run, text: "More.", mode: "acceptEdits", model: "haiku" });
    expect(await answer(current, "rq-send")).toEqual({ type: "remote_result", requestId: "rq-send", outcome: "ok" });
    expect(host.calls("code_send").map((call) => call.args)).toEqual([
      { run, folder: FOLDER, text: "More.", mode: "acceptEdits", model: "haiku", key: expect.any(String) },
    ]);
    older.send({ type: "remote_send", requestId: "rq-old", hostId: "mac-a", run, text: "More.", mode: "default" });
    const refused = await older.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error", code: "invalid_frame" });
    expect(host.calls("code_send")).toHaveLength(1);
    // below 240 the words alone are what they were
    older.send({ type: "remote_send", requestId: "rq-plain", hostId: "mac-a", run, text: "Plainly." });
    expect(await answer(older, "rq-plain")).toMatchObject({ outcome: "ok" });
    expect(host.calls("code_send")).toHaveLength(2);
  });

  it("lists the models a host's Claude Code offers, and tells a connection below minor 227 nothing: its frame is unknown (rule 1044)", async () => {
    const userId = "remote-wire-8";
    const current = await device(userId);
    const host = await mac(userId, { ops: [...CODE_OPS, CODE_MODELS_OP] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_models", requestId: "rq-models", hostId: "mac-a" });
    expect(await answer(current, "rq-models")).toMatchObject({
      type: "remote_model_list",
      requestId: "rq-models",
      hostId: "mac-a",
      models: [{ value: "default" }, { value: "opus[1m]", name: "Opus (1M context)" }, { value: "sonnet", name: "Sonnet" }],
    });
    expect(host.calls(CODE_MODELS_OP)).toHaveLength(1);
    // a host that does not list the op is refused as unsupported, with no call
    const bare = await mac("remote-wire-9");
    const plain = await device("remote-wire-9");
    await plain.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    plain.send({ type: "remote_models", requestId: "rq-bare", hostId: "mac-a" });
    expect(await answer(plain, "rq-bare")).toEqual({ type: "remote_result", requestId: "rq-bare", outcome: "refused", code: "unsupported" });
    expect(bare.calls(CODE_MODELS_OP)).toEqual([]);
    // an older connection's frame is not one it knows
    const old = await connect("remote-wire-10");
    old.send({ type: "hello", minor: REMOTE_MODELS_MINOR - 1, afterSeq: 0 });
    await old.drain();
    old.send({ type: "remote_models", requestId: "rq-old", hostId: "mac-a" });
    expect((await old.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ type: "error", code: "unknown_frame" });
  });
});

describe("Remote's setup over a device host (rules 1052 and 1053)", () => {
  /** The frame that answers `requestId`, once it comes. */
  async function ask(current: Device, frame: Extract<ClientFrame, { type: "remote_setup" }>): Promise<ServerFrame> {
    current.send(frame);
    return answer(current, frame.requestId);
  }

  it("looks, sets up, signs in and takes out through the host's one op, and says how the computer stands in words", async () => {
    const userId = "remote-setup-1";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));

    expect(await ask(current, { type: "remote_setup", requestId: "rq-look", hostId: "mac-a", do: "look" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-look",
      outcome: "ok",
      state: "not_set_up",
      fix: "set_up",
    });
    expect(await ask(current, { type: "remote_setup", requestId: "rq-on", hostId: "mac-a", do: "enable" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-on",
      outcome: "ok",
      state: "ready",
    });
    expect(await ask(current, { type: "remote_setup", requestId: "rq-in", hostId: "mac-a", do: "sign_in" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-in",
      outcome: "ok",
    });
    expect(await ask(current, { type: "remote_setup", requestId: "rq-off", hostId: "mac-a", do: "disable" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-off",
      outcome: "ok",
    });
    expect(host.fake.setup).toBe("not_set_up");
    expect(host.calls("code_setup").map((call) => [call.args.do, call.origin])).toEqual([
      ["look", "turn"],
      ["enable", "turn"],
      ["sign_in", "turn"],
      ["disable", "turn"],
    ]);
  });

  it("says the state the host is in and the one fix for it, for each state it can be in", async () => {
    const userId = "remote-setup-2";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const fixes = {
      not_found: "get_claude",
      signed_out: "sign_in",
      unclear: "sign_in",
      no_server: "set_up",
      stale: "set_up",
      not_connecting: "set_up",
      failed: "set_up",
      temporary: "set_up",
    } as const;
    let number = 0;
    for (const [state, fix] of Object.entries(fixes)) {
      host.fake.setup = state as keyof typeof fixes;
      const requestId = `rq-state-${number++}`;
      expect(await ask(current, { type: "remote_setup", requestId, hostId: "mac-a", do: "look" })).toEqual({
        type: "remote_setup_result",
        requestId,
        outcome: "ok",
        state,
        fix,
      });
    }
    // a setup that cannot go on says where it stopped and does not pretend
    host.fake.setup = "signed_out";
    expect(await ask(current, { type: "remote_setup", requestId: "rq-stop", hostId: "mac-a", do: "enable" })).toMatchObject({
      outcome: "ok",
      state: "signed_out",
      fix: "sign_in",
    });
  });

  it("says when taking it out left something, with the host's reason and no more", async () => {
    const userId = "remote-setup-3";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    host.fake.setupStuck = "program_unreachable";
    expect(await ask(current, { type: "remote_setup", requestId: "rq-1", hostId: "mac-a", do: "disable" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-1",
      outcome: "failed",
      code: "failed",
      detail: "program_unreachable",
    });
  });

  it("answers offline for a host that is not connected and unsupported for a host without the op, and asks neither anything", async () => {
    const userId = "remote-setup-4";
    const current = await device(userId);
    expect(await ask(current, { type: "remote_setup", requestId: "rq-1", hostId: "mac-x", do: "look" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-1",
      outcome: "refused",
      code: "offline",
    });
    const host = await mac(userId, { ops: ["code_status", "code_run"] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    expect(await ask(current, { type: "remote_setup", requestId: "rq-2", hostId: "mac-a", do: "enable" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-2",
      outcome: "refused",
      code: "unsupported",
    });
    expect(host.calls("code_setup")).toEqual([]);
  });

  it("passes a host's refusal on, and does not read words that are not the host's format", async () => {
    const userId = "remote-setup-5";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const real = host.fake.receive.bind(host.fake);
    let reply = "Sure, it is ready!\n";
    host.fake.receive = async (call) => {
      const taken = await real(call);
      return call.op === "code_setup" ? { ...taken, result: { ...taken.result, text: reply } } : taken;
    };
    expect(await ask(current, { type: "remote_setup", requestId: "rq-1", hostId: "mac-a", do: "look" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-1",
      outcome: "failed",
      code: "failed",
    });
    reply = "Remote setup: ready\nFix: set_up\n";
    // a state the host says for a look is read from the first line alone; the answer's fix is the state's own
    expect(await ask(current, { type: "remote_setup", requestId: "rq-2", hostId: "mac-a", do: "look" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-2",
      outcome: "ok",
      state: "ready",
    });
    reply = "Remote setup: sign_in_opened\n";
    expect(await ask(current, { type: "remote_setup", requestId: "rq-3", hostId: "mac-a", do: "look" })).toMatchObject({ outcome: "failed", code: "failed" });
  });

  it("runs one setup for a host at a time and one sign-in in fifteen seconds, and says so", async () => {
    const userId = "remote-setup-6";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const real = host.fake.receive.bind(host.fake);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    host.fake.receive = async (call) => {
      if (call.op === "code_setup" && call.args.do === "enable") {
        await held;
      }
      return real(call);
    };
    current.send({ type: "remote_setup", requestId: "rq-slow", hostId: "mac-a", do: "enable" });
    await vi.waitFor(() => expect(host.calls("code_setup")).toHaveLength(1));
    expect(await ask(current, { type: "remote_setup", requestId: "rq-second", hostId: "mac-a", do: "look" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-second",
      outcome: "refused",
      code: "busy",
    });
    release();
    expect(await answer(current, "rq-slow")).toMatchObject({ outcome: "ok", state: "ready" });
    expect(await ask(current, { type: "remote_setup", requestId: "rq-in-1", hostId: "mac-a", do: "sign_in" })).toMatchObject({ outcome: "ok" });
    expect(await ask(current, { type: "remote_setup", requestId: "rq-in-2", hostId: "mac-a", do: "sign_in" })).toEqual({
      type: "remote_setup_result",
      requestId: "rq-in-2",
      outcome: "refused",
      code: "rate_limited",
    });
    expect(host.calls("code_setup").filter((call) => call.args.do === "sign_in")).toHaveLength(1);
    // a look is not limited, and a host that is done is free again
    expect(await ask(current, { type: "remote_setup", requestId: "rq-look", hostId: "mac-a", do: "look" })).toMatchObject({ outcome: "ok" });
  });
});

const FILE_SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const FILE_PATH = "/Users/me/app/docs/shot.png";

describe("A file of a coding session's folders over a device host (rule 1045)", () => {
  it("carries a file a part at a time, as the host cuts it, to the device that asked and no other", async () => {
    const userId = "remote-file-1";
    const current = await device(userId);
    const other = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const bytes = Uint8Array.from({ length: 20_000 }, (_, at) => (at * 13 + 1) % 256);
    host.fake.files.set(FILE_PATH, bytes);
    // two parts in flight at once, as a device may have up to four
    current.send(
      { type: "remote_file", requestId: "rq-1", hostId: "mac-a", session: FILE_SESSION, path: FILE_PATH, part: 1 },
      { type: "remote_file", requestId: "rq-2", hostId: "mac-a", session: FILE_SESSION, path: FILE_PATH, part: 2 },
    );
    const first = await answer(current, "rq-1");
    const second = await answer(current, "rq-2");
    expect(first).toMatchObject({ type: "remote_file_part", name: "shot.png", size: 20_000, part: 1, parts: 2 });
    expect(second).toMatchObject({ type: "remote_file_part", name: "shot.png", size: 20_000, part: 2, parts: 2 });
    const data = [first, second].flatMap((frame) => (frame.type === "remote_file_part" ? [...(decodeBase64url(frame.data) ?? [])] : []));
    expect(data).toEqual([...bytes]);
    expect(host.calls("code_file_read").map((call) => [call.args, call.origin])).toEqual([
      [{ session: FILE_SESSION, path: FILE_PATH, part: 1 }, "turn"],
      [{ session: FILE_SESSION, path: FILE_PATH, part: 2 }, "turn"],
    ]);
    expect((await other.drain()).filter((frame) => frame.type === "remote_file_part")).toEqual([]);
  });

  it("says why a file is not given, with the host's own code", async () => {
    const userId = "remote-file-2";
    const current = await device(userId);
    await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_file", requestId: "rq-1", hostId: "mac-a", session: FILE_SESSION, path: FILE_PATH, part: 1 });
    expect(await answer(current, "rq-1")).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "refused", code: "not_found" });
    current.send({ type: "remote_file", requestId: "rq-2", hostId: "mac-x", session: FILE_SESSION, path: FILE_PATH, part: 1 });
    expect(await answer(current, "rq-2")).toEqual({ type: "remote_result", requestId: "rq-2", outcome: "refused", code: "offline" });
  });

  it("answers unsupported for a host that does not read files, and asks it nothing", async () => {
    const userId = "remote-file-4";
    const current = await device(userId);
    const host = await mac(userId, { ops: ["code_status", "code_session_read"] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send({ type: "remote_file", requestId: "rq-1", hostId: "mac-a", session: FILE_SESSION, path: FILE_PATH, part: 1 });
    expect(await answer(current, "rq-1")).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "refused", code: "unsupported" });
    expect(host.calls("code_file_read")).toEqual([]);
  });

  it("is not told to a connection below minor 224, which does not know the frame", async () => {
    const userId = "remote-file-3";
    const older = await connect(userId);
    older.send({ type: "hello", minor: REMOTE_FILES_MINOR - 1, afterSeq: 0, client: "test/1.0" });
    await older.drain();
    older.send({ type: "remote_file", requestId: "rq-1", hostId: "mac-a", session: FILE_SESSION, path: FILE_PATH, part: 1 } as never);
    expect((await older.drain()).filter((frame) => frame.type === "error")).toEqual([expect.objectContaining({ type: "error", code: "unknown_frame" })]);
  });
});

describe("A picture of a session's transcript over a device host (rule 1083, capability remote_transcript_pictures)", () => {
  const Line = 320_678;
  const ask = (requestId: string, part: number, over: object = {}): ClientFrame =>
    ({ type: "remote_picture", requestId, hostId: "mac-a", session: FILE_SESSION, line: Line, n: 1, part, ...over }) as ClientFrame;

  it("carries a picture a part at a time, as the host cuts it, to the device that asked and no other", async () => {
    const userId = "remote-picture-1";
    const current = await device(userId, SERVER_MINOR, ["remote_transcript_pictures"]);
    const other = await device(userId, SERVER_MINOR, ["remote_transcript_pictures"]);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    const bytes = Uint8Array.from({ length: 20_000 }, (_, at) => (at * 11 + 2) % 256);
    host.fake.pictures.set(pictureKey(FILE_SESSION, Line, 1), { bytes, ext: "webp" });
    current.send(ask("rq-1", 1), ask("rq-2", 2));
    const first = await answer(current, "rq-1");
    const second = await answer(current, "rq-2");
    expect(first).toMatchObject({ type: "remote_file_part", name: "picture-1.webp", size: 20_000, part: 1, parts: 2 });
    expect(second).toMatchObject({ type: "remote_file_part", name: "picture-1.webp", part: 2, parts: 2 });
    const data = [first, second].flatMap((frame) => (frame.type === "remote_file_part" ? [...(decodeBase64url(frame.data) ?? [])] : []));
    expect(data).toEqual([...bytes]);
    expect(host.calls("code_session_picture").map((call) => [call.args, call.origin])).toEqual([
      [{ session: FILE_SESSION, line: Line, n: 1, part: 1 }, "turn"],
      [{ session: FILE_SESSION, line: Line, n: 1, part: 2 }, "turn"],
    ]);
    expect((await other.drain()).filter((frame) => frame.type === "remote_file_part")).toEqual([]);
  });

  it("says why a picture is not given, with the host's own code, and answers unsupported for a host that does not serve them, asking it nothing", async () => {
    const userId = "remote-picture-2";
    const current = await device(userId, SERVER_MINOR, ["remote_transcript_pictures"]);
    await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send(ask("rq-1", 1));
    expect(await answer(current, "rq-1")).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "refused", code: "not_found" });
    current.send(ask("rq-2", 1, { hostId: "mac-x" }));
    expect(await answer(current, "rq-2")).toEqual({ type: "remote_result", requestId: "rq-2", outcome: "refused", code: "offline" });
    const old = "remote-picture-3";
    const older = await device(old, SERVER_MINOR, ["remote_transcript_pictures"]);
    const host = await mac(old, { ops: ["code_status", "code_session_read", "code_file_read"] });
    await older.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    older.send(ask("rq-1", 1));
    expect(await answer(older, "rq-1")).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "refused", code: "unsupported" });
    expect(host.calls("code_session_picture")).toEqual([]);
  });

  it("is refused as a type the connection does not define where its hello did not say the capability, and asks the host nothing", async () => {
    const userId = "remote-picture-4";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    host.fake.pictures.set(pictureKey(FILE_SESSION, Line, 1), { bytes: Uint8Array.from([1, 2, 3]), ext: "png" });
    current.send(ask("rq-1", 1));
    expect((await current.drain()).filter((frame) => frame.type === "error" || frame.type === "remote_file_part")).toEqual([
      expect.objectContaining({ type: "error", code: "unknown_frame" }),
    ]);
    expect(host.calls("code_session_picture")).toEqual([]);
  });
});

describe("A folder of a coding session over a device host (rule 1101, capability remote_folder_list)", () => {
  const Path = "/Users/ana/Projects/app/src";
  const ask = (requestId: string, over: object = {}): ClientFrame =>
    ({ type: "remote_folder_open", requestId, hostId: "mac-a", session: FILE_SESSION, path: Path, ...over }) as ClientFrame;

  it("carries a listing to the device that asked and no other, and asks the host as the person's own turn", async () => {
    const userId = "remote-folder-1";
    const current = await device(userId, SERVER_MINOR, ["remote_folder_list"]);
    const other = await device(userId, SERVER_MINOR, ["remote_folder_list"]);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    host.fake.folders.set(Path, [
      { n: "lib", k: "folder", m: 1_700_000_000 },
      { n: "a.ts", k: "file", s: 12, m: 1_700_000_001 },
    ]);
    current.send(ask("rq-1"));
    expect(await answer(current, "rq-1")).toEqual({
      type: "remote_folder",
      requestId: "rq-1",
      path: Path,
      name: "src",
      entries: [
        { name: "lib", kind: "folder", mtime: 1_700_000_000 },
        { name: "a.ts", kind: "file", size: 12, mtime: 1_700_000_001 },
      ],
      more: 0,
      truncated: false,
    });
    expect(host.calls("code_folder_list").map((call) => [call.args, call.origin])).toEqual([[{ session: FILE_SESSION, path: Path, limit: 200 }, "turn"]]);
    expect((await other.drain()).filter((frame) => frame.type === "remote_folder")).toEqual([]);
  });

  it("answers unsupported for a host that does not list it, asking it nothing", async () => {
    const userId = "remote-folder-2";
    const current = await device(userId, SERVER_MINOR, ["remote_folder_list"]);
    const host = await mac(userId, { ops: ["code_status", "code_session_read", "code_file_read"] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send(ask("rq-1"));
    expect(await answer(current, "rq-1")).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "refused", code: "unsupported" });
    expect(host.calls("code_folder_list")).toEqual([]);
  });

  it("is refused as a type the connection does not define where its hello did not say the capability, and asks the host nothing", async () => {
    const userId = "remote-folder-3";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    host.fake.folders.set(Path, [{ n: "a.ts", k: "file", s: 1 }]);
    current.send(ask("rq-1"));
    expect((await current.drain()).filter((frame) => frame.type === "error" || frame.type === "remote_folder")).toEqual([
      expect.objectContaining({ type: "error", code: "unknown_frame" }),
    ]);
    expect(host.calls("code_folder_list")).toEqual([]);
  });
});

describe("A file found by its bare name over a device host (rule 1111, capability remote_file_find)", () => {
  const Found = ["/Users/ana/Projects/app/notes/deep/plan.md", "/Users/ana/Projects/app/old/plan.md"];
  const ask = (requestId: string, over: object = {}): ClientFrame =>
    ({ type: "remote_file_find", requestId, hostId: "mac-a", session: FILE_SESSION, name: "plan.md", ...over }) as ClientFrame;

  it("carries the paths to the device that asked and no other, asking the host as the person's own turn", async () => {
    const userId = "remote-find-1";
    const current = await device(userId, SERVER_MINOR, ["remote_file_find"]);
    const other = await device(userId, SERVER_MINOR, ["remote_file_find"]);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    host.fake.found.set("plan.md", Found);
    current.send(ask("rq-1"));
    expect(await answer(current, "rq-1")).toEqual({ type: "remote_file_found", requestId: "rq-1", name: "plan.md", paths: Found, more: 0, cut: false });
    expect(host.calls("code_file_find").map((call) => [call.args, call.origin])).toEqual([[{ session: FILE_SESSION, name: "plan.md" }, "turn"]]);
    expect((await other.drain()).filter((frame) => frame.type === "remote_file_found")).toEqual([]);
  });

  it("answers unsupported for a host that does not list the op, asking it nothing", async () => {
    const userId = "remote-find-2";
    const current = await device(userId, SERVER_MINOR, ["remote_file_find"]);
    const host = await mac(userId, { ops: ["code_status", "code_session_read", "code_file_read", "code_folder_list"] });
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    current.send(ask("rq-1"));
    expect(await answer(current, "rq-1")).toEqual({ type: "remote_result", requestId: "rq-1", outcome: "refused", code: "unsupported" });
    expect(host.calls("code_file_find")).toEqual([]);
  });

  it("is refused as a type the connection does not define where its hello did not say the capability, and asks the host nothing", async () => {
    const userId = "remote-find-3";
    const current = await device(userId);
    const host = await mac(userId);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    host.fake.found.set("plan.md", Found);
    current.send(ask("rq-1"));
    expect((await current.drain()).filter((frame) => frame.type === "error" || frame.type === "remote_file_found")).toEqual([
      expect.objectContaining({ type: "error", code: "unknown_frame" }),
    ]);
    expect(host.calls("code_file_find")).toEqual([]);
  });
});

describe("A followed session's growth (rule 844, capability remote_follow)", () => {
  const Session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
  const sessions = [{ session: Session, folder: FOLDER, first: "Fix the build", state: "working" as const, minutes: 1, lines: ["one", "two"] }];
  const moved = (current: Device) => current.arrivals.filter(({ frame }) => frame.type === "remote_moved");

  /** A device that says `remote_follow`, or none, with the sessions listed, as the app has them before it opens one. */
  async function follower(userId: string, caps?: string[]): Promise<Device> {
    const current = await device(userId, SERVER_MINOR, caps);
    await current.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"));
    expect(await listed(current)).toHaveLength(1);
    return current;
  }

  it("tells each connection that read the session with follow, as the two ids and nothing else, and no other: not one that read it plainly, one that never said remote_follow, or one that left", async () => {
    const userId = "remote-wire-follow-1";
    const host = await mac(userId, { sessions, ops: [...CODE_OPS, CODE_FOLLOW_OP] });
    const followed = await follower(userId, ["remote_follow"]);
    const plain = await follower(userId, ["remote_follow"]);
    const old = await follower(userId);
    const gone = await follower(userId, ["remote_follow"]);

    followed.send({ type: "remote_read", requestId: "rq-f", hostId: "mac-a", session: Session, follow: true });
    expect(await answer(followed, "rq-f")).toMatchObject({ type: "remote_lines", lines: ["one", "two"], follows: true });
    gone.send({ type: "remote_read", requestId: "rq-g", hostId: "mac-a", session: Session, follow: true });
    expect(await answer(gone, "rq-g")).toMatchObject({ follows: true });
    plain.send({ type: "remote_read", requestId: "rq-p", hostId: "mac-a", session: Session });
    expect(await answer(plain, "rq-p")).not.toHaveProperty("follows");
    // a connection that never said remote_follow is refused the member, and the host hears nothing of it
    old.send({ type: "remote_read", requestId: "rq-o", hostId: "mac-a", session: Session, follow: true });
    expect((await old.until((frame) => frame.type === "error", WAIT_MS)).frame).toMatchObject({ type: "error", code: "invalid_frame" });
    old.send({ type: "remote_read", requestId: "rq-o2", hostId: "mac-a", session: Session });
    const oldRead = await answer(old, "rq-o2");
    expect(oldRead).toMatchObject({ type: "remote_lines" });
    expect(oldRead).not.toHaveProperty("follows");
    // the edge asked the host once, for the connections that followed
    expect(host.calls(CODE_FOLLOW_OP)).toHaveLength(1);

    gone.close(1000);
    await gone.closed;
    host.send(...host.fake.grow(Session, "three"));
    await followed.until((frame) => frame.type === "remote_moved", WAIT_MS);
    expect(moved(followed)).toHaveLength(1);
    // exactly the envelope's version and the three members, as the connection received it
    expect(JSON.parse(followed.texts.find((text) => text.includes("remote_moved")) ?? "{}")).toEqual({
      v: 1,
      type: "remote_moved",
      hostId: "mac-a",
      session: Session,
    });
    for (const other of [plain, old]) {
      await other.drain();
      expect(moved(other)).toEqual([]);
    }
    expect(moved(gone)).toEqual([]);
  });

  it("asks a host that does not list the op nothing, answers without follows, and tells no one when the session grows", async () => {
    const userId = "remote-wire-follow-2";
    const host = await mac(userId, { sessions });
    const current = await follower(userId, ["remote_follow"]);
    current.send({ type: "remote_read", requestId: "rq-f", hostId: "mac-a", session: Session, follow: true });
    const read = await answer(current, "rq-f");
    expect(read).toMatchObject({ type: "remote_lines", lines: ["one", "two"] });
    expect(read).not.toHaveProperty("follows");
    expect(host.calls(CODE_FOLLOW_OP)).toEqual([]);
    host.send({ type: "host_code", session: Session, event: "grew" });
    await current.drain();
    expect(moved(current)).toEqual([]);
  });
});
