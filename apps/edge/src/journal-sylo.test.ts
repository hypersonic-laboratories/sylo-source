// The journal in a person's own Sylo, end to end in workerd (client protocol 1.28, rules 313 to 325): a run, a note and a search write entries as
// they happen; a connection of minor 28 hears them and reads them back, also after the object was evicted; an older connection, or a device
// host, hears nothing of them; and what is logged says that entries were written, never what they held.
import { abortAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { BROWSER_TASKS_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import type { JournalEntry } from "@sylo/protocol/client/journal";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, asked: [] as string[] }));
// Your Sylo's turns and runs call scripted models instead of the network; a one-shot model is asked for with its purpose noted, and only the background one is given.
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: (_env: unknown, _log: unknown, purpose: string = "turn") => {
    model.asked.push(purpose);
    return purpose === "background" ? async () => ({ costUsd: 0 }) : undefined;
  },
}));

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const JOURNAL_MINOR = 28;
const CANARY = "zanzibar";

afterEach(() => {
  vi.restoreAllMocks();
});

function hear(lines: string[]): void {
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  }
}

/** A connection of the journal's minor, with the time zone it is in, and its sync. */
async function open(userId: string, minor = JOURNAL_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(userId);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0", ...(minor >= JOURNAL_MINOR ? { zone: "America/New_York" } : {}) });
  return { device, sync: await device.drain() };
}

function entries(frames: readonly ServerFrame[]): JournalEntry[] {
  return frames.flatMap((frame) => (frame.type === "journal_entry" ? [frame.entry] : []));
}

function arrived(device: Device): ServerFrame[] {
  return device.arrivals.map(({ frame }) => frame);
}

function journalTypes(frames: readonly ServerFrame[]): string[] {
  return frames.flatMap((frame) => (frame.type.startsWith("journal") || frame.type === "run_detail" ? [frame.type] : []));
}

/** One turn: the person's message, and the turn over once its last word came. */
async function say(device: Device, text: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === reply)).toBe(true), {
    timeout: WAIT_MS,
  });
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
}

async function answer(device: Device, opId: string): Promise<ServerFrame> {
  const { frame } = await device.until((candidate) => "opId" in candidate && candidate.opId === opId, WAIT_MS);
  return frame;
}

describe("the journal in your Sylo", () => {
  it("writes a run and a note as they happen, writes nothing of a search, and reads them back after an eviction", { timeout: TEST_MS }, async () => {
    const userId = "journal run note search";
    const lines: string[] = [];
    hear(lines);
    const { device, sync } = await open(userId);
    // A fresh Sylo has nothing to say yet, and the sync says so once, with today's day.
    expect(sync.filter((frame) => frame.type === "journal")).toEqual([
      { type: "journal", today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), count: 0, notable: 0 },
    ]);

    const conversation = readingModel((_results, call) => {
      if (call === 1) {
        return {
          commands: [
            `sylo note add --text "The ${CANARY} bins go out on Tuesday"`,
            `sylo task start --title "Finding flights" --brief "Flights to Lisbon, ${CANARY}"`,
          ],
        };
      }
      return { text: ["On it."] };
    });
    const task = scriptedModel([{ text: ["Two direct flights."] }]);
    model.streamFn = splitModel(conversation, task);
    await say(device, "Remember the bin day, and find me flights", "On it.");
    await device.until((frame) => frame.type === "run_end" && frame.outcome === "done", WAIT_MS);

    model.streamFn = scriptedModel([{ commands: ["sylo note search --query nothingmatchesthis"] }, { text: ["Nothing there."] }]).streamFn;
    await say(device, "Do I have a note about it?", "Nothing there.");

    await vi.waitFor(() => expect(entries(arrived(device)).map((entry) => entry.kind)).toContain("task.finished"), { timeout: WAIT_MS });
    const heard = entries(arrived(device));
    expect(heard.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["memory.added", "task.started", "task.finished"]));
    // A read is not something done: neither the search that found nothing nor any other writes a recall.
    expect(heard.filter((entry) => entry.kind === "memory.missed" || entry.kind === "memory.recalled")).toEqual([]);
    const started = heard.find((entry) => entry.kind === "task.started");
    expect(started).toMatchObject({ p: { title: "Finding flights" }, ref: { run: expect.any(String) } });
    // Ids number the entries once, in the order they were written.
    expect(heard.map((entry) => Number(entry.id.slice(1)))).toEqual([...heard.map((entry) => Number(entry.id.slice(1)))].sort((a, b) => a - b));
    // The memory entry says what the note was about in the entry's own words, never the note.
    expect(JSON.stringify(heard)).not.toContain(CANARY);

    // After an eviction the same things are read back, on a new connection, from the sync and the reads.
    await abortAllDurableObjects();
    const again = await open(userId);
    const journal = again.sync.find((frame) => frame.type === "journal");
    expect(journal).toMatchObject({ type: "journal", count: heard.length });
    again.device.send({ type: "journal_list", opId: "list-1" });
    const page = await answer(again.device, "list-1");
    expect(page).toMatchObject({ type: "journal_page", more: false });
    const day = page.type === "journal_page" ? page.days[0] : undefined;
    expect(day?.count).toBe(heard.length);
    expect(day?.entries?.map((entry) => entry.id)).toEqual([...heard].reverse().map((entry) => entry.id));
    // The day's summary is the background model's call, never the turn model's.
    await vi.waitFor(() => expect(model.asked).toContain("background"), { timeout: WAIT_MS });

    // The run's detail is read from its record, with its brief.
    const runId = started?.ref?.run ?? "";
    again.device.send({ type: "run_detail_get", opId: "run-1", runId });
    expect(await answer(again.device, "run-1")).toMatchObject({ type: "run_detail", runId, title: "Finding flights", outcome: "done" });
    again.device.send({ type: "run_detail_get", opId: "run-2", runId: "no-such-run" });
    expect(await answer(again.device, "run-2")).toEqual({ type: "journal_result", opId: "run-2", code: "unknown" });
    // The run was no browser task, so the list of those is empty; the read itself works after an eviction.
    const newer = await open(userId, BROWSER_TASKS_MINOR);
    newer.device.send({ type: "browser_tasks_get", opId: "tasks-1" });
    expect(await answer(newer.device, "tasks-1")).toEqual({ type: "browser_tasks", opId: "tasks-1", tasks: [] });
    again.device.send({ type: "journal_day", opId: "day-1", day: "2001-01-01" });
    expect(await answer(again.device, "day-1")).toEqual({ type: "journal_result", opId: "day-1", code: "unknown" });

    // What was logged says entries were written and read, and nothing of what they held.
    vi.restoreAllMocks();
    const logged = lines.join("\n");
    expect(logged).toContain("journal.");
    for (const word of [CANARY, "Finding flights", "Lisbon", "4521", "nothingmatchesthis"]) {
      expect(logged, word).not.toContain(word);
    }
  });

  it("writes a to-do ticked by hand, with the reference to it and none of a starter's words, and nothing for the seed", { timeout: TEST_MS }, async () => {
    const { device } = await open("journal todo tick");
    // The seed writes the starters and says them; none of that is a thing the person did.
    const { frame: listed } = await device.until((candidate) => candidate.type === "todos" && candidate.items.length > 0, WAIT_MS);
    const item = listed.type === "todos" ? listed.items.find((each) => each.state === "todo") : undefined;
    expect(item).toBeDefined();
    expect(entries(arrived(device)).filter((entry) => entry.kind.startsWith("task."))).toEqual([]);
    device.send({ type: "todo_op", opId: "tick-1", op: "set", id: item?.id ?? "", done: true, via: "hand" });
    const { frame } = await device.until((candidate) => candidate.type === "journal_entry" && candidate.entry.kind === "task.completed", WAIT_MS);
    expect(frame).toMatchObject({ type: "journal_entry", entry: { kind: "task.completed", ref: { todo: item?.id } } });
    expect(JSON.stringify(frame)).not.toContain('"p"');
  });

  it("tells a connection of an older minor nothing of it, and refuses its journal reads", { timeout: TEST_MS }, async () => {
    const userId = "journal older minor";
    const { device: old, sync } = await open(userId, JOURNAL_MINOR - 1);
    const current = await open(userId);
    model.streamFn = scriptedModel([{ commands: ['sylo note add --text "Dentist on Friday"'] }, { text: ["Noted."] }]).streamFn;
    await say(current.device, "Dentist on Friday", "Noted.");
    await current.device.until((frame) => frame.type === "journal_entry", WAIT_MS);
    old.send({ type: "ping" });
    await old.drain();
    expect(journalTypes(sync)).toEqual([]);
    expect(journalTypes(arrived(old))).toEqual([]);
    old.send({ type: "journal_list", opId: "list-old" });
    const refused = await old.until((frame) => frame.type === "error", WAIT_MS);
    expect(refused.frame).toMatchObject({ type: "error", code: "unknown_frame" });
    old.send({ type: "browser_tasks_get", opId: "tasks-old" });
    const tasksRefused = await old.until((frame) => frame.type === "error", WAIT_MS);
    expect(tasksRefused.frame).toMatchObject({ type: "error", code: "unknown_frame" });
  });

  it("tells a device host nothing of it", { timeout: TEST_MS }, async () => {
    const userId = "journal device host";
    const response = await syloStub(env, userId).fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
    });
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error(`no WebSocket: ${response.status}`);
    }
    const heard: string[] = [];
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      heard.push(decoded.ok ? decoded.frame.type : "undecodable");
    });
    socket.accept();
    socket.send(encodeHostFrame({ type: "hello", minor: 1, afterSeq: 0, client: "sylo-mac/0.1.0" }));
    socket.send(
      encodeHostFrame({
        type: "host_hello",
        hostId: "mac-journal",
        secret: "s".repeat(43),
        platform: "macos",
        label: "Kitchen Mac",
        app: "sylo-mac/0.1.0",
        ops: [...deviceHostOps],
        state: "ready",
      }),
    );
    socket.send('{ "v": 1, "type": "ping" }');
    await vi.waitFor(() => expect(heard).toContain("pong"), { timeout: WAIT_MS });
    const current = await open(userId);
    model.streamFn = scriptedModel([{ commands: ['sylo note add --text "Dentist on Friday"'] }, { text: ["Noted."] }]).streamFn;
    await say(current.device, "Dentist on Friday", "Noted.");
    await current.device.until((frame) => frame.type === "journal_entry", WAIT_MS);
    socket.send('{ "v": 1, "type": "ping" }');
    await vi.waitFor(() => expect(heard.filter((type) => type === "pong")).toHaveLength(2), { timeout: WAIT_MS });
    expect(heard.filter((type) => type.startsWith("journal") || type === "run_detail")).toEqual([]);
    const closed = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    socket.close(1000);
    await closed;
  });
});
