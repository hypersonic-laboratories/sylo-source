// Your Sylo's record in workerd (client protocol, rules 166 to 171): what it keeps and for how long, what it keeps of an event's fields, what
// a device of minor 10 reads and one of minor 9 never meets, a sealed Sylo's answer with and without keys, and a turn's commands as entries.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import type { DiagnosticsEntry, DiagnosticsFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import { RECORD_AGE_MS, RECORD_LIMIT, Recorder, SIGNIN_RECORD_LIMIT, TRIM_EVERY } from "./recorder.ts";
import { SERVER_MINOR, SERVER_VERSION, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  model.streamFn = undefined;
  vi.restoreAllMocks();
});

const AT = Date.UTC(2026, 9, 13, 9, 0, 0);
const SEND = "sylo test send --to ana@example.com --text 'Lunch at 1? cx-9b2f'";
const CANARY = "cx-9b2f";
/** A turn that reads the manual, proposes the send, and says it waits. */
const PROPOSING = [{ commands: ["sylo help test send"] }, { commands: [SEND] }, { text: ["It's waiting for your tap."] }] as const;
/** What the object writes to Workers Logs and never to the record, counts and durations only: the record would hold more of them than of everything else. */
const WORKERS_LOGS_ALONE = new Set(["sync.frames", "turn.phase", "run.phase", "alarm.step_begin", "client.proof", "client.unproven_end"]);
/** Each test of a turn runs it through the crypto core or several model calls: room for a busy machine. */
const FLOW_MS = 20_000;

/** Asks for a page of the record on `device`, a connection of minor 10, and returns the answer. */
async function ask(device: Device, before?: number): Promise<DiagnosticsFrame> {
  device.send({ type: "diagnostics_list", requestId: "diag-1", ...(before === undefined ? {} : { before }) });
  const answer = (await device.drain()).find((frame): frame is DiagnosticsFrame => frame.type === "diagnostics");
  if (answer === undefined) {
    throw new Error("no diagnostics");
  }
  return answer;
}

function events(entries: readonly DiagnosticsEntry[]): string[] {
  return entries.map((entry) => entry.event);
}

/** Records `count` events straight into an object's record, as its own log would, at `at`. */
function recordInto(name: string, count: number, at = Date.now()): Promise<void> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const recorder = new Recorder(state.storage, () => at);
    for (let index = 0; index < count; index++) {
      recorder.record("rekey.sent", { index });
    }
  });
}

/** Every entry the record shows, newest first, page by page. */
function everyEntry(recorder: Recorder): DiagnosticsEntry[] {
  const read: DiagnosticsEntry[] = [];
  let page = recorder.page();
  for (;;) {
    read.push(...page.entries);
    const oldest = page.entries.at(-1)?.n;
    if (!page.more || oldest === undefined) {
      return read;
    }
    page = recorder.page(oldest);
  }
}

describe("the record", () => {
  it("keeps the newest 500 entries, numbering each once, and lets go of an entry once it is 7 days old", async () => {
    await runInDurableObject(syloStub(env, "rec-cap"), (_instance, state) => {
      let now = AT;
      const recorder = new Recorder(state.storage, () => now);
      for (let index = 0; index < RECORD_LIMIT + 20; index++) {
        recorder.record("rekey.sent", { index });
      }
      const numbers: number[] = [];
      let page = recorder.page();
      numbers.push(...page.entries.map((entry) => entry.n));
      while (page.more) {
        page = recorder.page(numbers.at(-1));
        numbers.push(...page.entries.map((entry) => entry.n));
      }
      // The object itself records a line or two when it wakes, before the test's own: the newest number is at least the count written.
      const newest = numbers[0] ?? 0;
      expect(newest).toBeGreaterThanOrEqual(RECORD_LIMIT + 20);
      expect(numbers).toEqual(Array.from({ length: RECORD_LIMIT }, (_, index) => newest - index));
      // The table is trimmed once for a hundred entries, so it holds a little past 500 between trims while a page never shows more.
      expect(Number(state.storage.sql.exec("SELECT count(*) AS kept FROM diagnostics").one().kept)).toBeLessThanOrEqual(RECORD_LIMIT + TRIM_EVERY);
      // Read 7 days on, nothing is shown; the next entry takes a number never given before, and the old ones go.
      now = AT + RECORD_AGE_MS + 1;
      expect(recorder.page()).toEqual({ entries: [], more: false });
      recorder.record("keys.dropped", { reason: "idle" });
      expect(recorder.page()).toEqual({ entries: [{ n: newest + 1, at: now, event: "keys.dropped", fields: { reason: "idle" } }], more: false });
    });
  });

  it("writes one statement for each event and trims once for every hundred, not an insert and a delete each time", async () => {
    await runInDurableObject(syloStub(env, "rec-statements"), (_instance, state) => {
      const sql = state.storage.sql;
      const seen: string[] = [];
      const counting = {
        exec: (query: string, ...bindings: unknown[]) => {
          seen.push(query);
          return sql.exec(query, ...bindings);
        },
      };
      const recorder = new Recorder({ sql: counting } as unknown as DurableObjectStorage, () => AT);
      seen.length = 0;
      const written = TRIM_EVERY * 3;
      for (let index = 0; index < written; index++) {
        recorder.record("rekey.sent", { index });
      }
      expect(seen.filter((query) => query.startsWith("INSERT"))).toHaveLength(written);
      // Each trim is the age and the other events' count (the sign-in class's too once one was written): none of them reads the table whole.
      expect(seen.filter((query) => query.startsWith("DELETE"))).toHaveLength(3 * 2);
    });
  });

  it("keeps the newest 3,000 sign-in entries apart from the newest 500 of every other event, so a long run's lines are not pushed out by the rest", async () => {
    await runInDurableObject(syloStub(env, "rec-signin-class"), (_instance, state) => {
      const recorder = new Recorder(state.storage, () => AT);
      // 3,100 sign-in lines with 700 other events between them: the other events alone would have pushed 500 entries out many times over.
      for (let index = 0; index < SIGNIN_RECORD_LIMIT + 100; index++) {
        recorder.record("box.signin", { step: "read_page", index });
        if (index % 5 === 0) {
          recorder.record("rekey.sent", { index });
        }
      }
      const held = (event: string): number => Number(state.storage.sql.exec("SELECT count(*) AS kept FROM diagnostics WHERE event = ?", event).one().kept);
      // The table is trimmed once for a hundred entries, so each class holds a little past its limit between trims while a page never shows more.
      expect(held("box.signin")).toBeLessThanOrEqual(SIGNIN_RECORD_LIMIT + TRIM_EVERY);
      expect(held("rekey.sent")).toBeLessThanOrEqual(RECORD_LIMIT + TRIM_EVERY);
      const read = everyEntry(recorder);
      const signins = read.filter((entry) => entry.event === "box.signin").map((entry) => Number(entry.fields.index));
      const others = read.filter((entry) => entry.event !== "box.signin").map((entry) => Number(entry.fields.index));
      // The oldest 100 sign-in lines are the ones gone, the rest are all read, in order; and the other events show their newest 500 only.
      expect(signins).toEqual(Array.from({ length: SIGNIN_RECORD_LIMIT }, (_, index) => SIGNIN_RECORD_LIMIT + 99 - index));
      expect(others).toHaveLength(RECORD_LIMIT);
      expect(others[0]).toBe(SIGNIN_RECORD_LIMIT + 95);
    });
  });

  it("keeps of an event's fields only what the frame carries: no undefined, fraction or text that isn't a code, and 16 at most", async () => {
    await runInDurableObject(syloStub(env, "rec-fields"), (_instance, state) => {
      const recorder = new Recorder(state.storage, () => AT);
      const many = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`f${index}`, index]));
      recorder.record("turn.end", {
        outcome: "done",
        notice: undefined,
        cost_usd: 0.0012,
        answered: true,
        name: "test send",
        error: "TypeError",
        upstream: "Lunch at 1? Ana said so",
        durationMs: 3,
        ...many,
      });
      const [entry] = recorder.page().entries;
      expect(entry?.fields).toEqual({
        outcome: "done",
        answered: true,
        name: "test send",
        error: "TypeError",
        ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`f${index}`, index])),
      });
    });
  });
});

describe("a write the record can't make", () => {
  it("loses the entry, never the work that logged it", () => {
    // The storage takes the table, then refuses every write, as the runtime does for work resumed in another object's context.
    let calls = 0;
    const exec = (): { readonly toArray: () => [] } => {
      calls += 1;
      if (calls > 1) {
        throw new Error("Cannot perform I/O on behalf of a different Durable Object.");
      }
      return { toArray: () => [] };
    };
    const recorder = new Recorder({ sql: { exec } } as unknown as DurableObjectStorage, () => AT);
    expect(() => recorder.record("turn.end", { outcome: "done" })).not.toThrow();
    expect(calls).toBe(3);
  });
});

describe("asking for the record", () => {
  it("answers a device of minor 10 alone, newest first and page by page, and says its highest minor in welcome", async () => {
    const name = "diag-pages";
    const device = await connect(name);
    const [welcome] = await device.open(0, 10);
    // the connection speaks the device's minor, and the welcome says the highest this Sylo speaks, whatever minor that is by now
    expect(welcome).toEqual({ type: "welcome", minor: 10, latestSeq: 0, serverMinor: SERVER_MINOR });
    const other = await connect(name);
    await other.open(0, 10);
    await recordInto(name, 70);
    const first = await ask(device);
    expect(first).toMatchObject({ type: "diagnostics", requestId: "diag-1", serverMinor: SERVER_MINOR, model: false, keys: "unsealed" });
    expect(first).toMatchObject({ approvals: 0, routineCards: 0, routines: 0, more: true });
    expect(first.entries).toHaveLength(64);
    expect(first.entries[0]).toMatchObject({ event: "rekey.sent", fields: { index: 69 } });
    const lowest = first.entries.at(-1)?.n ?? 0;
    const second = await ask(device, lowest);
    expect(second.more).toBe(false);
    expect(second.entries.filter((entry) => entry.event === "rekey.sent").map((entry) => entry.fields.index)).toEqual([5, 4, 3, 2, 1, 0]);
    // Only the connection that asked hears the answer (rule 43), and asking recorded nothing.
    expect((await other.drain()).filter((frame) => frame.type === "diagnostics")).toEqual([]);
    expect((await ask(device)).entries[0]).toEqual(first.entries[0]);
  });

  it("gives a device of minor 9 no serverMinor, and refuses its diagnostics_list as a frame its minor doesn't define", async () => {
    const device = await connect("diag-older");
    const [welcome] = await device.open(0, 9);
    expect(welcome).toEqual({ type: "welcome", minor: 9, latestSeq: 0 });
    device.send({ type: "diagnostics_list", requestId: "diag-1" });
    expect(await device.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });

  it("keeps what it recorded across an eviction", async () => {
    const name = "diag-evicted";
    const device = await connect(name);
    await device.open(0, 10);
    // A reaction on a message that isn't there is dropped, and that is recorded, with whose it was and never the emoji.
    device.send({ type: "reaction", seq: 9, emoji: "👍" });
    await device.drain();
    await evictDurableObject(syloStub(env, name));
    const later = await connect(name);
    await later.open(0, 10);
    const { entries } = await ask(later);
    expect(entries.filter((entry) => entry.event === "reaction.dropped")).toEqual([
      { n: expect.any(Number), at: expect.any(Number), event: "reaction.dropped", fields: { from: "person" } },
    ]);
  });
});

describe("a turn's commands", () => {
  it("records a command that ended in an error, and a turn that ran none", { timeout: FLOW_MS }, async () => {
    model.streamFn = scriptedModel([{ commands: [SEND] }, { text: ["Sent it!"] }]).streamFn;
    const device = await connect("diag-refused");
    await device.open(0, 10);
    device.send({ type: "send", clientMessageId: "ask", text: `Text Ana about lunch ${CANARY}` });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 8000);
    const { entries } = await vi.waitFor(async () => {
      const answer = await ask(device);
      expect(events(answer.entries)).toContain("turn.end");
      return answer;
    });
    expect(entries.filter((entry) => entry.event === "command.ran" || entry.event === "turn.end")).toEqual([
      {
        n: expect.any(Number),
        at: expect.any(Number),
        event: "turn.end",
        fields: expect.objectContaining({ outcome: "done", tool_calls: 1, commands_ran: 0, stop_reason: "stop" }),
      },
      {
        n: expect.any(Number),
        at: expect.any(Number),
        event: "command.ran",
        fields: { name: "test send", outcome: "error", code: "not_allowed", duration_ms: expect.any(Number) },
      },
    ]);
    expect(await recordOf("diag-refused")).not.toContain(CANARY);
  });

  it("records a command that opened an approval card, with the card's kind, beside the card itself", { timeout: FLOW_MS }, async () => {
    model.streamFn = scriptedModel([...PROPOSING]).streamFn;
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    const opened = await device.open(0, 10);
    const activationKey = activationKeyOf(opened);
    // Without keys a sealed Sylo still answers: its record holds nothing sealed.
    expect(await ask(device)).toMatchObject({ keys: "sleeping", approvals: 0 });
    await backdateStorage(person.name);
    device.send(sessionFor(person, activationKey));
    await device.drain();
    device.send({ type: "send", clientMessageId: "ask", text: `Text Ana about lunch ${CANARY}` });
    await device.until((frame) => frame.type === "card" && frame.kind === "approval" && frame.state === "open", 8000);
    const answer = await vi.waitFor(
      async () => {
        const asked = await ask(device);
        expect(events(asked.entries)).toContain("turn.end");
        // Its push goes out a window after the card opened and is logged by this object: until it is, it would be written in a later test's, whose backend knows no such account.
        expect(events(asked.entries).some((event) => event === "notify.asked" || event === "notify.refused")).toBe(true);
        return asked;
      },
      { timeout: 8000 },
    );
    expect(answer).toMatchObject({ keys: "awake", approvals: 1, routineCards: 0 });
    const told = answer.entries.filter((entry) => ["command.ran", "approval.opened", "turn.end", "session.opened"].includes(entry.event));
    expect(told.map(({ event, fields }) => ({ event, fields }))).toEqual([
      { event: "turn.end", fields: expect.objectContaining({ tool_calls: 2, commands_ran: 1, stop_reason: "stop" }) },
      { event: "command.ran", fields: { name: "test send", outcome: "card", card: "approval", duration_ms: expect.any(Number) } },
      { event: "approval.opened", fields: { kind: "send", origin: "turn" } },
      { event: "command.ran", fields: { name: "test send", outcome: "help", duration_ms: expect.any(Number) } },
      { event: "session.opened", fields: { kind: "session", scopes: expect.any(Number) } },
    ]);
    expect(await recordOf(person.name)).not.toContain(CANARY);
  });

  // A mail send the environment stopped (no mailbox connected) ends not_connected whether or not it asked to be shown on its card first (`--edit`), which
  // would only open a card for the person to change and send where a mailbox is connected: the bench's send guards tell the two apart by this entry.
  // Breaks if the entry doesn't say so for --edit, says so for a plain send, or holds a word of the send.
  it("records whether a mail send asked to be shown on its card first, from its --edit alone", { timeout: FLOW_MS }, async () => {
    const send = `sylo mail send --to ana@example.com --subject Lunch --body 'Lunch at 1? ${CANARY}'`;
    model.streamFn = scriptedModel([
      { commands: ["sylo help mail send"] },
      { commands: [`${send} --edit`] },
      { commands: [send] },
      { text: ["Your mail isn't connected."] },
    ]).streamFn;
    const device = await connect("diag-shown-first");
    await device.open(0, 10);
    device.send({ type: "send", clientMessageId: "ask", text: `Write Ana about lunch ${CANARY}` });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 8000);
    const { entries } = await vi.waitFor(async () => {
      const answer = await ask(device);
      expect(events(answer.entries)).toContain("turn.end");
      return answer;
    });
    // Newest first: the plain send, then the one asked to be shown first (its manual's read is an entry of its own).
    const sends = entries.filter((entry) => entry.event === "command.ran" && entry.fields.name === "mail send" && entry.fields.outcome !== "help");
    expect(sends.map((entry) => entry.fields)).toEqual([
      { name: "mail send", outcome: "error", code: "not_connected", duration_ms: expect.any(Number) },
      { name: "mail send", outcome: "error", code: "not_connected", shown_first: true, duration_ms: expect.any(Number) },
    ]);
    expect(await recordOf("diag-shown-first")).not.toContain(CANARY);
  });

  it("records every event the object writes to Workers Logs, with the same fields", { timeout: FLOW_MS }, async () => {
    model.streamFn = scriptedModel([...PROPOSING]).streamFn;
    const logged = vi.spyOn(console, "log");
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    const activationKey = activationKeyOf(await device.open(0, 10));
    await backdateStorage(person.name);
    device.send(sessionFor(person, activationKey));
    device.send({ type: "send", clientMessageId: "ask", text: "Text Ana about lunch" });
    await device.until((frame) => frame.type === "card" && frame.kind === "approval" && frame.state === "open", 8000);
    device.send({ type: "reaction", seq: 99, emoji: "👍" });
    await device.drain();
    // Read at one moment, as each event goes to both at once.
    const { written, kept } = await runInDurableObject(syloStub(env, person.name), (_instance, state) => ({
      written: logged.mock.calls.map(([line]) => String(line)),
      kept: state.storage.sql
        .exec("SELECT event, fields FROM diagnostics ORDER BY n")
        .toArray()
        .map((row) => ({ event: String(row.event), fields: JSON.parse(String(row.fields)) as Record<string, unknown> })),
    }));
    // The key-release Worker runs beside the edge in the tests' Worker and writes its own (`binding`), which are no Sylo's. The rest are Workers Logs alone, each one
    // a line for every connection, setting-up step or alarm step, which would fill the record's 500 with what tells nothing of the person's day.
    const lines = written
      .map((line) => JSON.parse(line) as { event: string } & Record<string, unknown>)
      .filter((line) => line.event !== "binding" && !WORKERS_LOGS_ALONE.has(line.event));
    expect(lines.length).toBeGreaterThan(5);
    expect([...new Set(lines.map((line) => line.event))].filter((event) => !kept.some((entry) => entry.event === event))).toEqual([]);
    expect(kept.map((entry) => entry.event)).toEqual(lines.map((line) => line.event));
    for (const [index, { event: _, ...fields }] of lines.entries()) {
      // What the frame can't carry is left out: a fraction, such as a cost.
      const carried = Object.fromEntries(Object.entries(fields).filter(([, value]) => typeof value !== "number" || Number.isInteger(value)));
      expect(kept[index]?.fields).toEqual(carried);
    }
  });
});

/** Every value the record's table holds, as text: what a check that nothing of the person's is in it reads. */
function recordOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) =>
    state.storage.sql
      .exec("SELECT * FROM diagnostics")
      .toArray()
      .flatMap((row) => Object.values(row).map(String))
      .join("\n"),
  );
}

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

/** Approvals signed within two minutes of a storage's start are refused (crypto objects spec, rule 78): the tests' Sylos began long ago. */
function backdateStorage(name: string): Promise<void> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  const key = found?.type === "welcome" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string) {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}
