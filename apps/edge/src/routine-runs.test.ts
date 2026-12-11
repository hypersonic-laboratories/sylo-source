// Routines that run while every device sleeps, end to end in workerd: a routine signed on its card with its deposit put at the backend, the
// alarm at its time, and the real key-release Worker beside the edge releasing its keys to your Sylo's activation. The release is checked and
// logged in the Unlock Log before anything is opened, the routine's run reads the person's mail under the release's receipt, its outcome is
// sealed into the conversation for the next session, and the keys are gone after. Then each refusal, a backend that can't log, a restart in
// the middle of a run, and two routines at once; and the runs' own rules, with everything around them faked.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SyloContext } from "@sylo/cli/context";
import { FakeGmail, type FakeMessage } from "@sylo/cli/fake-gmail";
import { GMAIL } from "@sylo/connectors/providers";
import { FAKE_GMAIL_CLIENT, FakeProviderServer } from "@sylo/connectors/testing";
import type { TapeMap } from "@sylo/crypto";
import { ROUTINE_RUN_LIMITS, type StreamFn } from "@sylo/loop/agent-run";
import { ACCOUNT_SPEND, dayKey, readLedger } from "@sylo/loop/extract";
import { PROSE_RUN_LINES, ROUTINE_BRIEF_TOKENS, routineSeed } from "@sylo/loop/routine-defaults";
import { QUIET_RUN_NOTE, RUN_NOTICES, Runs } from "@sylo/loop/runs";
import { commandResults, readingModel, type Scripted, type ScriptedModel, scriptedModel, splitModel, textOf, usage } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import {
  AUTONOMY_MINOR,
  type AutonomyLevel,
  type ConfirmCardFrame,
  KEEPING_MINOR,
  PROTOCOL_MINOR,
  type RoutineCardFrame,
  type RoutinesFrame,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import type { JournalEntry } from "@sylo/protocol/client/journal";
import { noticeContext, noticeSchema } from "@sylo/protocol/client/notice";
import { routineSource } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REACHED_IN_BACKGROUND, TODOIST } from "./connector-write-wire.fixture.ts";
import worker from "./main.ts";
import { NotesDesk, type NoteWork } from "./notes.ts";
import { WEB, REFUSED as WORDS_ONLY } from "./notion-write-wire.fixture.ts";
import { ROUTINE_DAY_CEILING, ROUTINE_RETRY_MS, ROUTINE_RUN_TABLES, ROUTINE_RUNS_OPTIONS } from "./routine-runs.ts";
import { INACTIVE_NOTICE, ROUTINE_TABLES } from "./routines.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { type RoutineOptions, type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestPerson, testWorkerKeys } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { disconnectAll } from "./test-disconnect.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The key-release Worker behind the edge's binding, beside the edge in the tests' Worker (vitest.main.ts). */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
/** Google's addresses the fake answers in place of the network. */
const GOOGLE = ["https://accounts.google.com/", "https://oauth2.googleapis.com/", "https://gmail.googleapis.com/"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A routine's flow runs several turns and a run with the crypto core and the Worker in the loop: room for a busy machine. */
const FLOW_MS = 60_000;
const WAIT_MS = 15_000;
/** Words of the routine's instructions and of what it finds, looked for wherever they mustn't be in the clear. */
const CANARY = "rr-4c7d";
const ANSWER = "Ana asked whether you're free for lunch on Friday at 1.";

const LUNCH: FakeMessage = {
  id: "18c0000000000001",
  threadId: "18c0000000000000",
  from: "Ana <ana@example.com>",
  to: "me@example.com",
  subject: "Lunch on Friday",
  date: Date.UTC(2026, 9, 6, 10, 0),
  text: "Are you free on Friday at 1?",
};

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  readonly activationKey: string;
  readonly gmail: FakeGmail;
  readonly server: FakeProviderServer;
}

/** Sends the Workers' requests for the backend to `backend`, and for Google to the fake. */
function serve(backend: TestBackend, server: FakeProviderServer): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    if (GOOGLE.some((origin) => url.startsWith(origin))) {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === "string" ? init.body : undefined;
      const answer = await server.fetch(url, { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }) });
      return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
    }
    return real(input, init);
  });
}

function use(streamFn: StreamFn): void {
  model.streamFn = streamFn;
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string) {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

/** What the key-release Worker was sent for `person`'s account. */
async function sentToKeyRelease(person: TestPerson): Promise<{ readonly target: string }[]> {
  const sent = (await (await keyRelease.fetch("https://keyrelease.internal/test/sent")).json()) as { readonly target: string }[];
  return sent.filter((kept) => kept.target.split("?")[0]?.endsWith(`/${encodeBase64url(person.account)}`));
}

/**
 * A person, their backend and a fake Google, and a device of minor 4 holding a session for their Sylo. With `stamp` false, the key-release
 * Worker is down while the session's stamp goes to it, so it has seen no device in use.
 */
async function setUp(options: { readonly stamp?: boolean; readonly caps?: readonly string[]; readonly sessionEnds?: number } = {}): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const gmail = new FakeGmail();
  const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: gmail.answer });
  serve(backend, server);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name);
  const activationKey = activationKeyOf(await device.open(0, options.caps === undefined ? 4 : CAPS_MINOR, "test/1.0", options.caps));
  if (options.stamp === false) {
    await keyRelease.fetch("https://keyrelease.internal/test/down");
  }
  const { id: _, ...session } = person.session(activationKey, options.sessionEnds === undefined ? {} : { exp: options.sessionEnds });
  device.send(session);
  await device.drain();
  await vi.waitFor(async () => expect((await sentToKeyRelease(person)).some((kept) => kept.target.startsWith("/v1/stamp/"))).toBe(true));
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  return { person, backend, device, activationKey, gmail, server };
}

/** Connects the person's Google account for reading, as the app does: a sub-intent, then the provider's consent, then the callback. */
async function connected(world: World): Promise<void> {
  const { id: _, ...sub } = world.person.session(world.activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] });
  world.device.send(sub);
  world.device.send({ type: "connect_account", connectId: "connect-1", provider: "gmail", level: "read", return: "web" });
  const consent = await world.device.until((frame) => frame.type === "account_consent", WAIT_MS);
  const url = consent.frame.type === "account_consent" ? consent.frame.url : "";
  const { query } = await world.server.consent(url, { kind: "allow", email: "me@example.com", subject: "google-me" });
  expect((await worker.fetch(new Request(`${CALLBACK}?${query}`, { redirect: "manual" }), env)).status).toBe(303);
  const result = await world.device.until((frame) => frame.type === "account_result", WAIT_MS);
  expect(result.frame).toMatchObject({ outcome: "connected" });
}

/**
 * A minute ten minutes from now, as `HH:MM` in UTC: far enough that no alarm serves it while the routine is signed, as every alarm serves
 * what is due, until `fireAt` moves every clock in the isolate there (your Sylo's, the Worker's and the backend's: they share `Date`).
 */
function later(now = Date.now()): { readonly at: string; readonly occurrence: number } {
  const occurrence = Math.ceil((now + 10 * MINUTE) / MINUTE) * MINUTE;
  return { at: clockTime(occurrence), occurrence };
}

/**
 * The first UTC midnight at least ten minutes from now, as `later()` gives it: an occurrence in the first minute of its day, which `fireAt`
 * serves from half a minute before, on the day before. `later()` lands there by itself in the ten minutes before midnight and nowhere
 * else, so the tests that read a day's ledger run on both: the clock doesn't choose which of them a run gets.
 *
 * In those ten minutes the midnight ten minutes away is the one after next, while a routine signed for 00:00 is next due at the nearer one:
 * `fireAt` would find that one a day late and skip it as too late to start. So there `later()` stands in, as it is then in the first minutes
 * of the coming day. The test's clock can't be moved before the routine is signed, as signing reads the real one.
 */
function laterAtMidnight(): { readonly at: string; readonly occurrence: number } {
  const now = Date.now();
  const occurrence = Math.ceil((now + 10 * MINUTE) / DAY) * DAY;
  return occurrence - now > DAY ? later(now) : { at: clockTime(occurrence), occurrence };
}

/** The two ways a routine's occurrence falls in its UTC day, for a test that reads the day's ledger when it is served. */
const OCCURRENCES = [
  ["any minute", later],
  ["the first minute of a UTC day", laterAtMidnight],
] as const;

/** What the day's ledgers are keyed by when `fireAt(occurrence)` serves it: the day of the clock it sets, which is the occurrence's own. */
function dayServed(occurrence: number): string {
  return dayKey(occurrence);
}

/** The test's clock held where it is, for a test that reads its day: one read of the time, not two that a midnight can fall between. */
function freezeClock(): number {
  const now = Date.now();
  vi.setSystemTime(now);
  return now;
}

function clockTime(time: number): string {
  const minutes = Math.floor((time % DAY) / MINUTE);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The conversation's replies that draft a routine with `flags`, then answer its outcome. */
function drafting(flags: string, another = false): { readonly commands?: readonly string[]; readonly text?: readonly string[] }[] {
  return [{ commands: [`sylo schedule create ${flags}${another ? " --new" : ""}`] }, { text: ["Sign it on your phone."] }, { text: ["It's set."] }];
}

/**
 * Drafts a routine in a turn, signs its card from the device as the app does with `options`, puts its deposit at the backend first (key
 * release spec, rule 38), and waits for the outcome's turn to end.
 */
async function signed(world: World, conversation: ScriptedModel, options: RoutineOptions = {}): Promise<SignedRoutine> {
  const { device, person, backend } = world;
  const calls = conversation.calls.length;
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open" && !opened.has(each.cardId), WAIT_MS);
  const card = frame as RoutineCardFrame;
  opened.add(card.cardId);
  const routine = person.routineIntent(card, options);
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(calls + 3), { timeout: WAIT_MS });
  // The outcome's turn has ended: `needs-you` once a card asks to sign the routine again.
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return routine;
}

const opened = new Set<string>();

function presence(device: Device): string | undefined {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
}

/**
 * The journal's entries, newest first, read a day at a time with `journal_day`. A routine set by `later()` near midnight UTC fires on the next
 * day, which the real clock hasn't reached: a first page lists that day without its entries, as it gives them only for today.
 */
async function journalEntries(reader: Device, opId: string): Promise<JournalEntry[]> {
  reader.send({ type: "journal_list", opId });
  const { frame: page } = await reader.until((each) => "opId" in each && each.opId === opId, WAIT_MS);
  const entries: JournalEntry[] = [];
  for (const [index, { day }] of (page.type === "journal_page" ? page.days : []).entries()) {
    const dayOp = `${opId}-${index}`;
    reader.send({ type: "journal_day", opId: dayOp, day });
    const { frame } = await reader.until((each) => "opId" in each && each.opId === dayOp, WAIT_MS);
    entries.push(...(frame.type === "journal_page" ? frame.days.flatMap((each) => each.entries ?? []) : []));
  }
  return entries;
}

/** Every device goes away: the keys stay while one is connected, and your Sylo drops them after the idle tail once the last has gone. */
async function asleep(person: TestPerson): Promise<void> {
  await disconnectAll(person.name);
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + MINUTE)).toBe(false);
  });
}

/** At the minute of `occurrence`, the alarm fires: nothing is served before it. */
async function fireAt(person: TestPerson, occurrence: number): Promise<void> {
  vi.setSystemTime(occurrence);
  await fire(person);
}

/** The alarm fires: it returns once the routines it found due have been served. */
async function fire(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    await instance.alarm();
  });
}

function heldScopes(person: TestPerson): Promise<readonly { readonly scope: string; readonly epoch: number }[]> {
  return runInDurableObject(syloStub(env, person.name), (instance) => instance.heldScopes());
}

function routineRow(person: TestPerson, routine: string): Promise<Record<string, SqlStorageValue> | undefined> {
  return runInDurableObject(
    syloStub(env, person.name),
    (_instance, state) => state.storage.sql.exec("SELECT * FROM routines WHERE routine = ?", routine).toArray()[0],
  );
}

function waitingRuns(person: TestPerson): Promise<Record<string, SqlStorageValue>[]> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("SELECT * FROM routine_runs").toArray());
}

/** A receipt as a device decodes one (crypto objects spec, rule 85), with its id. */
function receiptOf(person: TestPerson, bytes: Uint8Array | undefined): TapeMap & { readonly receiptId: string } {
  const decoded = person.crypto.decodeObject("receipt", bytes ?? new Uint8Array());
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  return { ...decoded.object, receiptId: encodeBase64url(decoded.id) };
}

/** Every value in the Sylo's storage as text, blobs decoded as UTF-8: what a dump of it would show. */
function dumpOf(person: TestPerson): Promise<string> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    expect(tables).toEqual(expect.arrayContaining([...ROUTINE_TABLES, ...ROUTINE_RUN_TABLES]));
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    return [...values, ...[...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`)].join("\n");
  });
}

async function listed(device: Device, matches: (list: RoutinesFrame) => boolean): Promise<RoutinesFrame> {
  return vi.waitFor(
    () => {
      const found = device.arrivals.flatMap(({ frame }) => (frame.type === "routines" && matches(frame) ? [frame] : [])).at(-1);
      if (found === undefined) {
        throw new Error("no such list yet");
      }
      return found;
    },
    { timeout: WAIT_MS },
  );
}

/** A new connection of minor 4 with a session: the sync it gets once keys came, and the device. */
async function reconnect(person: TestPerson): Promise<Device> {
  const device = await connect(person.name);
  device.send(sessionFor(person, activationKeyOf(await device.open(0, 4))));
  await device.drain();
  return device;
}

/**
 * The person's next connection, after the run: every device went away, so the keys went with the last, and a connection with no session is sent nothing.
 * What the run wrote is in the sync of the one that comes with a session, made once the run is over and on the real clock (the session's keys take theirs
 * as they arrive, not the clock `fireAt` moved), and the keys are held from then on: a test reads the keys gone before it asks for the device.
 */
async function awake(person: TestPerson): Promise<{ readonly device: () => Promise<Device>; readonly messages: () => Promise<string[]> }> {
  let next: Promise<Device> | undefined;
  const device = (): Promise<Device> => {
    vi.useRealTimers();
    next ??= reconnect(person);
    return next;
  };
  return { device, messages: async () => messagesOf(await device()) };
}

function messagesOf(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/**
 * The person sets their autonomy level on a device of the minor that carries it, under the session's keys, from the version and marker its
 * sync showed; the device stays connected, as the one that answers confirm cards.
 */
async function chooses(person: TestPerson, level: AutonomyLevel): Promise<Device> {
  const setting = await connect(person.name);
  const shown = (await setting.open(0, AUTONOMY_MINOR)).find((frame) => frame.type === "autonomy");
  if (shown?.type !== "autonomy") {
    throw new Error("no autonomy in the sync");
  }
  setting.send({ type: "autonomy_set", opId: `set-${level}`, level, version: shown.version, store: shown.store });
  await setting.until((frame) => frame.type === "autonomy_result" && frame.opId === `set-${level}` && frame.outcome === "done", WAIT_MS);
  return setting;
}

/** The marker the latest `autonomy` `on` read names. */
function markerOf(on: Device): string | undefined {
  return on.arrivals.flatMap(({ frame }) => (frame.type === "autonomy" ? [frame.store] : [])).at(-1);
}

function confirmCards(on: Device): ConfirmCardFrame[] {
  return on.arrivals.flatMap(({ frame }) => (frame.type === "confirm_card" ? [frame] : []));
}

describe("a routine while every device sleeps", { timeout: FLOW_MS }, () => {
  it("redeems at its time, logs the release, reads under its receipt, seals the outcome for the next session and drops the keys", async () => {
    const world = await setUp();
    const { person, backend } = world;
    world.gmail.add("google-me", LUNCH);
    await connected(world);
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Morning brief' --instructions 'Check their mail, ${CANARY}' --at ${at} --tz UTC --reads connectors`));
    const task = scriptedModel([{ commands: ["sylo mail search --query lunch"] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);
    const watcher = await awake(person);
    expect(await heldScopes(person)).toEqual([]);
    // As after a loss of the object's storage: the connected account is read back from the backend, under the routine's intent.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.delete("connectionsListed"));

    await fireAt(person, occurrence);
    expect(await heldScopes(person)).toEqual([]);

    // One release, its receipt in a `release` entry the Worker had the backend append before it answered (key release spec, rule 31).
    const [logged, ...more] = backend.releasesLogged(person);
    expect(more).toEqual([]);
    const receipt = receiptOf(person, logged);
    expect(receipt).toMatchObject({ seq: 1, due: occurrence, intent: routine.id });
    // The Worker's request names no intent, and the object appended nothing of its own.
    expect(backend.unlockLog.get(encodeBase64url(person.account))?.map((entry) => entry.intent)).toEqual([""]);
    // The run read the person's connected account from the backend under that intent, with that receipt (backend API spec, rule 84).
    expect(backend.reads.filter((read) => read.intent === encodeBase64url(routine.id))).toEqual([
      expect.objectContaining({ receipt: encodeBase64url(logged ?? new Uint8Array()) }),
    ]);
    // The run followed the routine's instructions, and its command found the mail.
    expect(textOf(task.calls[0]?.messages.find((message) => message.role === "user"))).toBe(
      `Your task: Morning brief\n\nCheck their mail, ${CANARY}\n\n${routineSeed([], [], "UTC", 0, false, undefined, PROSE_RUN_LINES)}\n\n${QUIET_RUN_NOTE}`,
    );
    expect(textOf(task.calls[1]?.messages.at(-1))).toContain("Lunch on Friday");
    // The keys are gone (above) and the occurrence is over; the person's next connection sees the outcome as your Sylo's message.
    await vi.waitFor(async () => expect(await watcher.messages()).toContain(ANSWER), { timeout: WAIT_MS });
    expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
    expect(await waitingRuns(person)).toEqual([]);
    // Nothing of the routine's words or of what it found is in the clear in storage.
    const dump = await dumpOf(person);
    expect(dump).not.toContain(CANARY);
    expect(dump).not.toContain("Ana asked");

    // The next session gets the outcome in its sync, sealed again with the conversation's key, and the Worker's receipt chain head. Back on
    // the real clock first: the object's keys took theirs as it started, before the move.
    vi.useRealTimers();
    const again = await reconnect(person);
    await vi.waitFor(() => expect(messagesOf(again)).toContain(ANSWER), { timeout: WAIT_MS });
    const list = await listed(again, (each) => each.releases?.seq === 1);
    expect(list.releases).toEqual({ since: expect.any(Number), seq: 1, id: receipt.receiptId });
    expect(list.routines[0]).toMatchObject({ routine: routine.routine, next: occurrence + DAY });
    expect(list.routines[0]?.needs).toBeUndefined();
    // The occurrence wrote its entry while no keys were held, sealed to the public key; once a session came it reads back, titled by the routine
    // and holding nothing of its instructions or of what it found.
    const reader = await connect(person.name);
    await reader.open(0, 28);
    const written = await journalEntries(reader, "routine-journal");
    expect(written.map((entry) => ({ kind: entry.kind, ref: entry.ref, p: entry.p }))).toEqual([
      { kind: "routine.fired", ref: { routine: routine.routine }, p: { outcome: "Done", title: expect.any(String) } },
      // Connecting Gmail, earlier in the test, wrote its entry: the provider and what it may do, never the account.
      { kind: "connector.connected", ref: undefined, p: { provider: "Gmail", what: "read what's in it" } },
    ]);
    expect(JSON.stringify(written)).not.toContain(CANARY);
  });

  it("asks the backend to notify, with the outcome's words sealed to the person's devices under `core`, once it is in the conversation while no app is connected", async () => {
    const world = await setUp();
    const { person, backend, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Evening brief' --instructions 'Say what is new, ${CANARY}' --at ${at} --tz UTC`));
    use(splitModel(conversation, scriptedModel([{ text: [ANSWER] }])));
    await signed(world, conversation);
    // The person named their Sylo, which a session knows and a routine's run reads back under its release for the notification's title.
    device.send({ type: "profile", name: "Maple", character: "hedgehog" });
    await device.until((each) => each.type === "profile" && each.name === "Maple", 8000);
    device.close(1000);
    await vi.waitFor(async () => {
      expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.getWebSockets().length)).toBe(0);
    });
    await asleep(person);
    expect(backend.notified).toEqual([]);
    const logged = vi.spyOn(console, "log");
    const lines = (): string[] => logged.mock.calls.map((args) => args.map(String).join(" "));

    await fireAt(person, occurrence);

    await vi.waitFor(() => expect(backend.notified).toHaveLength(1), { timeout: WAIT_MS });
    // A routine holds no key of the conversation (its messages wait sealed to the public key), but it always holds `core` (key release spec, rule 46):
    // the words are sealed under it, authenticated, so the backend and the push service carry an envelope and no word. Workers Logs' lines: the run's
    // end, and the ask the backend took, which names the kind and how many devices it reached.
    const body = backend.notified[0]?.body as { kind: string; notice?: { id: string; envelope: string } };
    expect(backend.notified[0]?.account).toBe(encodeBase64url(person.account));
    expect(Object.keys(body).sort()).toEqual(["kind", "notice"]);
    expect(body.kind).toBe("message");
    const { id, envelope } = body.notice ?? { id: "", envelope: "" };
    const sealed = decodeBase64url(envelope) ?? new Uint8Array();
    const notice = noticeSchema.parse(JSON.parse(person.open("core", noticeContext(id, "core"), sealed)));
    expect(notice).toMatchObject({ v: 1, kind: "message", agent: "Maple", items: [{ text: ANSWER }] });
    // Under the conversation scope it does not open: no key of it was held, and the scope is in the context.
    expect(() => person.open("conversation", noticeContext(id, "conversation"), sealed)).toThrow();
    await vi.waitFor(() => expect(lines().some((line) => line.includes('"event":"notify.asked"'))).toBe(true), { timeout: WAIT_MS });
    const events = lines().flatMap((line) => (line.startsWith('{"event":') ? [JSON.parse(line) as Record<string, unknown>] : []));
    expect(events.filter((event) => event.event === "routine.ran")).toEqual([expect.objectContaining({ ended: "done", now: false })]);
    expect(events.filter((event) => event.event === "notify.asked")).toEqual([{ event: "notify.asked", kind: "message", sent: 1, sealed: true }]);
    expect(JSON.stringify([backend.notified, events])).not.toContain(CANARY);
    expect(JSON.stringify([backend.notified, events])).not.toContain("Ana asked");
    expect(JSON.stringify([backend.notified, events])).not.toContain(ANSWER);
  });

  // A routine's run with nothing worth saying writes nothing (commands spec, rule 212): no message, no line, so nothing is notified.
  it.for([
    ["an empty reply", { text: [] }],
    ["a reply of white space", { text: [" \n"] }],
  ] as const)("writes nothing and asks to notify no one after %s, and the occurrence still counts as run", async ([, reply]) => {
    const world = await setUp();
    const { person, backend, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Morning check-in' --instructions 'Say what matters today, ${CANARY}' --at ${at} --tz UTC`));
    use(splitModel(conversation, scriptedModel([reply], { text: [] })));
    const routine = await signed(world, conversation);
    const before = messagesOf(device);
    device.close(1000);
    await vi.waitFor(async () => {
      expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.getWebSockets().length)).toBe(0);
    });
    await asleep(person);
    const logged = vi.spyOn(console, "log");
    const events = (): Record<string, unknown>[] =>
      logged.mock.calls.flatMap((args) => {
        const line = args.map(String).join(" ");
        return line.startsWith('{"event":') ? [JSON.parse(line) as Record<string, unknown>] : [];
      });

    await fireAt(person, occurrence);

    await vi.waitFor(
      () => expect(events().filter((event) => event.event === "routine.ran")).toEqual([expect.objectContaining({ ended: "done", messages: 0 })]),
      {
        timeout: WAIT_MS,
      },
    );
    expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
    // Longer than a burst's window: an ask would have gone by now.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(backend.notified).toEqual([]);
    expect(events().filter((event) => event.event === "notify.asked")).toEqual([]);
    vi.useRealTimers();
    const again = await reconnect(person);
    await listed(again, (list) => list.routines.some((each) => each.routine === routine.routine));
    expect(messagesOf(again)).toEqual(before);
  });

  it("still says it couldn't finish, and notifies, when the run fails", async () => {
    const world = await setUp();
    const { person, backend, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Morning check-in' --instructions 'Say what matters today' --at ${at} --tz UTC`));
    use(splitModel(conversation, scriptedModel([{ text: [], fail: true }], { text: [], fail: true })));
    await signed(world, conversation);
    device.close(1000);
    await vi.waitFor(async () => {
      expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.getWebSockets().length)).toBe(0);
    });
    await asleep(person);

    await fireAt(person, occurrence);

    await vi.waitFor(() => expect(backend.notified).toHaveLength(1), { timeout: WAIT_MS });
    expect(backend.notified[0]?.body).toMatchObject({ kind: "message" });
    vi.useRealTimers();
    const again = await reconnect(person);
    await vi.waitFor(() => expect(messagesOf(again)).toContain(RUN_NOTICES.lost_thread("Morning check-in")), { timeout: WAIT_MS });
  });

  // A tap on a quick reply sends its label as the person's message (commands spec, rule 169): a routine's run reads whatever it was set to read, so what it offers is
  // remembered as offered by work that was not clear, and a tap on it states nothing the person said.
  it("remembers the quick replies of a message a routine wrote as offered by work that was not clear of outside content", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Morning brief' --instructions 'Say what matters today' --at ${at} --tz UTC`));
    const reply = ["Dana moved lunch.", "", "```sylo-ui", "root = Stack([b])", 'b = Buttons([Button("Tell Dana thanks")])', "```"].join("\n");
    use(splitModel(conversation, scriptedModel([{ text: [reply] }])));
    await signed(world, conversation);
    await asleep(person);
    const watcher = await awake(person);
    const offers = () => runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get("taps.offers"));
    expect(await offers()).toBeUndefined();

    await fireAt(person, occurrence);

    await vi.waitFor(async () => expect((await watcher.messages()).some((text) => text.includes("Tell Dana thanks"))).toBe(true), { timeout: WAIT_MS });
    expect(await offers()).toMatchObject({ messages: [[expect.any(String), 1]] });
    // The label is in the filter of labels outside work offered, which is what a tap on it as plain text is judged by.
    const filtered = await runInDurableObject(
      syloStub(env, person.name),
      (_instance, state) => [...state.storage.kv.list({ prefix: "taps.filter.outside." })].length,
    );
    expect(filtered).toBeGreaterThan(0);
  });

  it("serves two routines due at once, one after the other, each with its own release, entry and messages", async () => {
    const world = await setUp();
    const { person, backend } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel([
      ...drafting(`--title 'First' --instructions 'Say the first thing' --at ${at} --tz UTC`),
      ...drafting(`--title 'Second' --instructions 'Say the second thing' --at ${at} --tz UTC`, true),
    ]);
    const task = scriptedModel([{ text: ["The first thing."] }, { text: ["The second thing."] }]);
    use(splitModel(conversation, task));
    const first = await signed(world, conversation);
    const second = await signed(world, conversation);
    await asleep(person);
    const watcher = await awake(person);

    await fireAt(person, occurrence);

    const receipts = backend.releasesLogged(person).map((bytes) => receiptOf(person, bytes));
    expect(receipts.map((receipt) => [receipt.seq, receipt.due])).toEqual([
      [1, occurrence],
      [2, occurrence],
    ]);
    expect(new Set(receipts.map((receipt) => encodeBase64url(receipt.intent as Uint8Array)))).toEqual(
      new Set([encodeBase64url(first.id), encodeBase64url(second.id)]),
    );
    expect(await heldScopes(person)).toEqual([]);
    await vi.waitFor(async () => expect(await watcher.messages()).toEqual(expect.arrayContaining(["The first thing.", "The second thing."])), {
      timeout: WAIT_MS,
    });
    for (const routine of [first, second]) {
      expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
    }
  });

  it("changes and removes no note: its run lists them and keeps one, and each change it asks for is refused", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel([
      {
        commands: [
          'sylo note add --text "The blue door is the back one"',
          `sylo schedule create --title 'Tidy notes' --instructions 'Tidy their notes' --at ${at} --tz UTC`,
        ],
      },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ]);
    const task = readingModel((_results, call) => {
      if (call === 1 || call === 3) {
        return { commands: ["sylo note list"] };
      }
      if (call === 2) {
        return {
          commands: ["sylo note remove --id 1", 'sylo note add --text "The routine ran"'],
        };
      }
      return { text: [ANSWER] };
    });
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);
    const watcher = await awake(person);

    await fireAt(person, occurrence);
    await vi.waitFor(async () => expect(await watcher.messages()).toContain(ANSWER), { timeout: WAIT_MS });
    expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
    const answers = (call: number): string[] => (task.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    const [before] = answers(1);
    // (a code of the person's own, such as a gate's, is kept marked sensitive and is not in a run's list at all: the fact here is a plain one)
    // a run's list prints each note as `#<id> <words>`, after its "Read as:" line
    const noteLines = (list: string | undefined): string[] => (list ?? "").split("\n").filter((line) => line.startsWith("#"));
    expect(noteLines(before)).toEqual([expect.stringMatching(/^#1 The blue door is the back one$/)]);
    // The run asks to remove a note while every device sleeps: the notes can't be opened without a key, so the model reads why, and its add keeps one.
    expect(answers(2).slice(1)).toEqual([expect.stringMatching(/^error no_keys: Nothing was removed/), "Saved."]);
    // The note it asked to remove and to change is as it was, under the same check, beside the one the run kept.
    expect(noteLines(answers(3).at(-1))).toEqual([expect.stringMatching(/^#2 The routine ran$/), ...noteLines(before)]);
    // The note its run kept naming no subject waits to be filed at the next pass, its run marked as ended (client protocol, rule 151).
    const unfiled = await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get("notes.unfiled"));
    expect(unfiled).toEqual([expect.objectContaining({ id: 2, told: expect.objectContaining({ cause: "run" }), ended: true })]);
  });

  it("reads no sensitive fact in its run: a list and a search find the plain fact beside it and nothing of the marked one (rule 372)", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel([
      {
        commands: [
          'sylo note add --text "The blue door is the back one"',
          'sylo note add --text "Secret hideout is under the bridge" --sensitive',
          `sylo schedule create --title 'Tidy notes' --instructions 'Look at their notes' --at ${at} --tz UTC`,
        ],
      },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ]);
    const task = readingModel((_results, call) => {
      if (call === 1) {
        return { commands: ["sylo note list", 'sylo note search --query "hideout"', 'sylo note search --query "door"'] };
      }
      return { text: [ANSWER] };
    });
    use(splitModel(conversation, task));
    await signed(world, conversation);
    await asleep(person);
    const watcher = await awake(person);

    await fireAt(person, occurrence);
    await vi.waitFor(async () => expect(await watcher.messages()).toContain(ANSWER), { timeout: WAIT_MS });
    const results = (task.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(results).toHaveLength(3);
    // (a search echoes the query it read, so the marked note's words are what must be absent, not the word searched for)
    expect(results.join("\n")).not.toMatch(/Secret hideout|bridge/);
    expect(results[0]).toContain("The blue door is the back one");
    expect(results[2]).toContain("The blue door is the back one");
  });

  it("is held to what the person set their Sylo to keep, while every device sleeps: with remembering off its run adds no note", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel([
      { commands: [`sylo schedule create --title 'Morning notes' --instructions 'Note the weather' --at ${at} --tz UTC`] },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ]);
    const task = scriptedModel([{ commands: ['sylo note add --text "Rain at nine"', "sylo note list"] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    // The person turns remembering off on a device that speaks the setting's minor, under the session's keys.
    const setting = await connect(person.name);
    await setting.open(0, KEEPING_MINOR);
    setting.send({ type: "keeping_set", opId: "op-1", keeping: { remember: false, say: true, leaveOut: [] }, version: 0 });
    await setting.until((frame) => frame.type === "keeping_result" && frame.outcome === "done", WAIT_MS);
    await asleep(person);
    const watcher = await awake(person);

    await fireAt(person, occurrence);
    await vi.waitFor(async () => expect(await watcher.messages()).toContain(ANSWER), { timeout: WAIT_MS });
    expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
    const answers = (task.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(answers[0]).toBe(
      "error not_allowed: The person has turned off \"Remember new things\", so no note was added, also when they ask you to remember something.\nhint: Tell them it's off, and that nothing was noted. Don't put it into a note you already have. Only they can turn it on again.",
    );
    expect(answers[1]).not.toContain("Rain at nine");
    // The run's prompt said so too, read under the routine's own release.
    expect(textOf(task.calls[0]?.messages.find((message) => message.role === "system"))).toContain('"Remember new things" is off in their settings');
  });

  it("is given the person's brief, read under the routine's own release while every device sleeps, and not the index of their notes", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel([
      { commands: [`sylo schedule create --title 'Morning notes' --instructions 'Note the weather' --at ${at} --tz UTC`] },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ]);
    const task = scriptedModel([{ text: [ANSWER] }]);
    use(splitModel(conversation, task));
    await signed(world, conversation);
    // Written under the session's keys, as the brief's screen will: sealed to `core`, which the routine's release opens.
    await runInDurableObject(syloStub(env, person.name), async (instance) => {
      expect(await instance.brief().person().add("safety", "Allergic to penicillin.", Date.now())).toMatchObject({ outcome: "done" });
      expect(await instance.brief().sylo().add("instruction", "Weather in Celsius.", Date.now())).toMatchObject({ outcome: "done" });
      // The conversation's turns made the index of the notes' subjects with the session's keys.
      expect(instance.homeHeld()).toBe(true);
    });
    await asleep(person);
    const watcher = await awake(person);
    // What the turns made from what the keys opened went with them.
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.homeHeld())).toBe(false);

    await fireAt(person, occurrence);
    await vi.waitFor(async () => expect(await watcher.messages()).toContain(ANSWER), { timeout: WAIT_MS });
    const prompt = textOf(task.calls[0]?.messages.find((message) => message.role === "system"));
    expect(prompt).toContain(
      '## Safety\n- Allergic to penicillin.\n## Standing instructions (theirs, in their own words: "me" is them)\n- (you noted) Weather in Celsius.',
    );
    expect(prompt).not.toContain("# MEMORY.md");
  });

  it("is told the setting can't be read, and adds no note, when the store fails to read it while every device sleeps: never that there is none", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel([
      { commands: [`sylo schedule create --title 'Morning notes' --instructions 'Note the weather' --at ${at} --tz UTC`] },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ]);
    const task = scriptedModel([{ commands: ['sylo note add --text "Rain at nine"', "sylo note list"] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    await signed(world, conversation);
    const setting = await connect(person.name);
    await setting.open(0, KEEPING_MINOR);
    setting.send({ type: "keeping_set", opId: "op-1", keeping: { remember: false, say: true, leaveOut: [] }, version: 0 });
    await setting.until((frame) => frame.type === "keeping_result" && frame.outcome === "done", WAIT_MS);
    await asleep(person);
    const watcher = await awake(person);
    // The row is damaged so that reading it fails outright, not as a setting that doesn't open: the store's read rejects.
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.sql.exec("UPDATE keeping SET rev = 'damaged'");
    });

    await fireAt(person, occurrence);
    await vi.waitFor(async () => expect(await watcher.messages()).toContain(ANSWER), { timeout: WAIT_MS });
    const answers = (task.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(answers[0]).toBe(
      "error unavailable: The person's setting for what you keep can't be read right now, so no note was added or changed.\nhint: Tell them nothing was noted, and that setting it again mends it.",
    );
    expect(answers[1]).not.toContain("Rain at nine");
    const prompt = textOf(task.calls[0]?.messages.find((message) => message.role === "system"));
    expect(prompt).toContain("Their setting for what you keep can't be read right now");
  });

  it("carries a run a restart cut off on from its checkpoint, under a release to the new activation", async () => {
    const world = await setUp();
    const { person, backend } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Notes' --instructions 'Look over their notes' --at ${at} --tz UTC`));
    const task = scriptedModel([{ commands: ["sylo note list"] }, { stall: true }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);

    const firing = fireAt(person, occurrence).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await firing;
    expect(backend.releasesLogged(person)).toHaveLength(1);

    // The new activation's alarm, set again as it starts, asks for the occurrence that still waits; this one may find it served already.
    await fire(person);
    await vi.waitFor(async () => expect((await routineRow(person, routine.routine))?.outcome).toBe("ran"), { timeout: WAIT_MS });
    // Two releases for the one occurrence, each to its own activation and each logged (key release spec, rules 15 and 33).
    const receipts = backend.releasesLogged(person).map((bytes) => receiptOf(person, bytes));
    expect(receipts.map((receipt) => [receipt.seq, receipt.due])).toEqual([
      [1, occurrence],
      [2, occurrence],
    ]);
    expect(encodeBase64url(receipts[0]?.aud as Uint8Array)).not.toBe(encodeBase64url(receipts[1]?.aud as Uint8Array));
    // The run carried on after its first step instead of starting over: the call after the restart holds that step's result.
    expect(task.calls).toHaveLength(3);
    expect(task.calls[2]?.messages.some((message) => message.role === "toolResult")).toBe(true);
    expect(messagesOf(await reconnect(person))).toContain(ANSWER);
    expect(await waitingRuns(person)).toEqual([]);
  });

  // What a run read from outside holds nothing back (commands spec, rule 149): a write after the restart goes as the one before it would have.
  it("writes after a restart cut the run off even when it read outside content before", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Todos' --instructions 'Add milk to my Todoist' --at ${at} --tz UTC`));
    const task = scriptedModel([{ commands: [WEB] }, { stall: true }, { commands: [TODOIST.own] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);

    const firing = fireAt(person, occurrence).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await firing;

    await fire(person);
    await vi.waitFor(async () => expect((await routineRow(person, routine.routine))?.outcome).toBe("ran"), { timeout: WAIT_MS });
    expect(task.calls).toHaveLength(4);
    const results = commandResults(task.calls.at(-1)?.messages ?? []);
    expect(results.at(-1)).toContain(REACHED_IN_BACKGROUND);
    expect(results.at(-1)).not.toContain(WORDS_ONLY);
  });

  it("writes after a restart cut the run off when it has read nothing from outside", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Todos' --instructions 'Add milk to my Todoist' --at ${at} --tz UTC`));
    const task = scriptedModel([{ commands: ["sylo time now"] }, { stall: true }, { commands: [TODOIST.own] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);

    const firing = fireAt(person, occurrence).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await firing;

    await fire(person);
    await vi.waitFor(async () => expect((await routineRow(person, routine.routine))?.outcome).toBe("ran"), { timeout: WAIT_MS });
    const results = commandResults(task.calls.at(-1)?.messages ?? []);
    expect(results.at(-1)).toContain(REACHED_IN_BACKGROUND);
    expect(results.at(-1)).not.toContain(WORDS_ONLY);
  });

  it("tells a connected device of the note its run kept, as a run's", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Notes' --instructions 'Keep what you find' --at ${at} --tz UTC`));
    const kept = `The bins go out on Tuesday, ${CANARY}`;
    const task = scriptedModel([{ commands: [`sylo note add --text "${kept}"`] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    await signed(world, conversation);
    // A device of minor 7 is connected and in sync, which is what holds the keys here: a device with no sync is told nothing, and a connected one is never without them.
    const watching = await connect(person.name);
    const before = (await watching.open(0, 7)).findLast((frame) => frame.type === "notes");
    expect(before).toMatchObject({ type: "notes", count: 0 });
    await watching.drain();
    await fireAt(person, occurrence);
    const frames = await watching.drain();
    const told = frames.filter((frame) => frame.type === "note" || frame.type === "notes");
    // The routine's run writes in the main thread and answers no message: its run, and no thread or seq (client protocol, rule 151).
    expect(told).toEqual([
      { type: "note", note: 1, version: 1, at: expect.any(Number), by: "sylo", text: kept, cause: "run", runId: expect.any(String) },
      { type: "notes", store: before?.type === "notes" ? before.store : "", count: 1, changed: expect.any(Number), after: 0 },
    ]);
  });

  // Where the work came from (client protocol, rules 1029 to 1032): a routine's firing is the source of its run and of every fact it keeps, said by the
  // host at each place that starts the run or hands it a context. A stamp taken out reads as the conversation, by the person, so each is held here.
  it("says its firing as the source of its run and of the fact its run kept, with the run named in the fact's", async () => {
    const world = await setUp();
    const { person } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Notes' --instructions 'Keep what you find' --at ${at} --tz UTC`));
    const task = scriptedModel([{ commands: ['sylo note add --text "The bins go out on Tuesday"'] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);
    const watching = await connect(person.name);
    await watching.open(0, PROTOCOL_MINOR);
    await watching.drain();
    const works: NoteWork[] = [];
    const announcing = NotesDesk.prototype.announcing;
    vi.spyOn(NotesDesk.prototype, "announcing").mockImplementation(function (this: NotesDesk, work) {
      works.push(work);
      return announcing.call(this, work);
    });
    const starters: Parameters<Runs<SyloContext>["conversation"]>[0][] = [];
    const conversing = Runs.prototype.conversation;
    vi.spyOn(Runs.prototype, "conversation").mockImplementation(function (this: Runs<SyloContext>, starter) {
      starters.push(starter);
      return conversing.call(this, starter);
    });
    await fireAt(person, occurrence);
    await watching.drain();
    // The run itself starts as the routine's firing, with no run id (the run is the run's own); what the run's own commands go through carries the same source.
    expect(starters.length).toBeGreaterThan(0);
    expect(starters.map((starter) => starter.source())).toEqual(starters.map(() => routineSource(routine.routine)));
    // What it keeps says the routine's firing and the run that made it.
    const made = works.filter((work) => work.cause === "run");
    expect(made.length).toBeGreaterThan(0);
    for (const work of made) {
      expect(work.source()).toEqual(routineSource(routine.routine, work.runId));
    }
  });

  // The autonomy level (commands spec, rules 72 to 75). A level the person set is read where it is enforced, and an occurrence is checked
  // before anything is redeemed, when no session's keys are held: at a level acting as proactive it runs as it always did.
  it.for(["transcendence", "proactive"] as const)(
    "runs as before at %s set by a device, asking nothing, though no key is held when it comes due",
    async (level) => {
      const world = await setUp();
      const { person } = world;
      const { at, occurrence } = later();
      const conversation = scriptedModel(drafting(`--title 'Notes' --instructions 'Keep what you find' --at ${at} --tz UTC`));
      const task = scriptedModel([{ commands: ['sylo note add --text "Rain at nine"'] }, { text: [ANSWER] }]);
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation);
      // Proactive set again from conservative, so a level is kept and isn't the default.
      const setting = await chooses(person, level === "proactive" ? "conservative" : level);
      if (level === "proactive") {
        setting.send({ type: "autonomy_set", opId: "set-back", level: "proactive", version: 1, store: markerOf(setting) ?? "" });
        await setting.until((frame) => frame.type === "autonomy_result" && frame.opId === "set-back" && frame.outcome === "done", WAIT_MS);
      }
      await asleep(person);
      const watcher = await awake(person);
      expect(await heldScopes(person)).toEqual([]);

      await fireAt(person, occurrence);
      await vi.waitFor(async () => expect(await watcher.messages()).toContain(ANSWER), { timeout: WAIT_MS });
      expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
      expect(confirmCards(await watcher.device())).toEqual([]);
      const answers = (task.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
      expect(answers[0]).not.toMatch(/^error/);
    },
  );

  it("drops a release the backend couldn't log and asks again, logging the kept receipt once before the run", async () => {
    const world = await setUp();
    const { person, backend } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    const task = scriptedModel([{ text: ["Hello."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);

    // The Worker has its receipt logged before it answers (key release spec, rule 31): a backend that cannot take it gets no release out of the Worker.
    backend.releaseOutage = "unavailable";
    await fireAt(person, occurrence);
    expect(task.calls).toEqual([]);
    expect(await heldScopes(person)).toEqual([]);
    const [waiting] = await waitingRuns(person);
    expect(waiting).toMatchObject({ routine: routine.routine, tries: 1 });
    expect(Number(waiting?.retry_at) - Date.now()).toBeLessThanOrEqual(ROUTINE_RETRY_MS[0] ?? 0);
    expect(backend.releasesLogged(person)).toEqual([]);

    backend.releaseOutage = undefined;
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("UPDATE routine_runs SET retry_at = 0"));
    await fire(person);
    expect(backend.releasesLogged(person).map((bytes) => receiptOf(person, bytes).seq)).toEqual([1]);
    expect(task.calls).toHaveLength(1);
    expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
  });
});

describe("a routine under a Worker from before it logged its receipts", { timeout: FLOW_MS }, () => {
  afterEach(async () => {
    await keyRelease.fetch("https://keyrelease.internal/test/current-worker");
  });

  it("drops a release the backend couldn't log and asks again, logging the kept receipt once before the run, as the object always did (key release spec, rule 48)", async () => {
    const world = await setUp();
    const { person, backend } = world;
    await keyRelease.fetch("https://keyrelease.internal/test/older-worker");
    backend.workerLogs = false;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    const task = scriptedModel([{ text: ["Hello."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);

    backend.logOutage = "unavailable";
    await fireAt(person, occurrence);
    expect(task.calls).toEqual([]);
    expect(await heldScopes(person)).toEqual([]);
    expect(await waitingRuns(person)).toMatchObject([{ routine: routine.routine, tries: 1 }]);

    backend.logOutage = undefined;
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("UPDATE routine_runs SET retry_at = 0"));
    await fire(person);
    expect(backend.releasesLogged(person).map((bytes) => receiptOf(person, bytes).seq)).toEqual([1]);
    expect(backend.unlockLog.get(encodeBase64url(person.account))?.map((entry) => entry.intent)).toEqual([encodeBase64url(routine.id)]);
    expect(task.calls).toHaveLength(1);
  });
});

describe("a refusal", { timeout: FLOW_MS }, () => {
  it("of `inactive` pauses background work and says why once, until the Worker takes a stamp again", async () => {
    const world = await setUp({ stamp: false });
    const { person, backend, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    const task = scriptedModel([{ text: ["Hello."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);

    await fireAt(person, occurrence);

    expect(task.calls).toEqual([]);
    expect(backend.releasesLogged(person)).toEqual([]);
    expect((await routineRow(person, routine.routine))?.outcome).toBe("inactive");
    expect((await listed(device, (each) => each.paused !== undefined)).paused).toEqual(expect.any(Number));
    await vi.waitFor(() => expect(messagesOf(device).filter((text) => text === INACTIVE_NOTICE)).toHaveLength(1), { timeout: WAIT_MS });
    // A session intent the Worker takes as a stamp ends the pause (client protocol, rule 118), on the real clock the object's keys took.
    vi.useRealTimers();
    const before = device.arrivals.length;
    device.send(sessionFor(person, world.activationKey));
    await vi.waitFor(() => expect(device.arrivals.slice(before).some(({ frame }) => frame.type === "routines" && frame.paused === undefined)).toBe(true), {
      timeout: WAIT_MS,
    });
  });

  it("of `inactive` while the session ran out and your Sylo was still awake owes the notice, and the next session says it once", async () => {
    const ends = Date.now() + 10_000;
    const world = await setUp({ stamp: false, sessionEnds: ends });
    const { person, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    use(splitModel(conversation, scriptedModel([{ text: ["Hello."] }])));
    const routine = await signed(world, conversation);
    // The keys' clock is the real one: the object counts as ready until the awake timer next looks, with no key to write under.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, ends - Date.now()) + 200));

    await fireAt(person, occurrence);

    expect((await routineRow(person, routine.routine))?.outcome).toBe("inactive");
    expect(messagesOf(device).filter((text) => text === INACTIVE_NOTICE)).toEqual([]);
    // The Worker still takes no stamp, so the pause stands, and the session's keys write what was owed.
    vi.useRealTimers();
    await keyRelease.fetch("https://keyrelease.internal/test/down");
    device.send(sessionFor(person, world.activationKey));
    await vi.waitFor(() => expect(messagesOf(device).filter((text) => text === INACTIVE_NOTICE)).toHaveLength(1), { timeout: WAIT_MS });
    await keyRelease.fetch("https://keyrelease.internal/test/up");
  });

  it("of a routine a device cancelled at the Worker forgets it", async () => {
    const world = await setUp();
    const { person, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    use(splitModel(conversation, scriptedModel([])));
    const routine = await signed(world, conversation);
    // The statement reaches the per-person object alone, so your Sylo learns of it only from the Worker's refusal.
    const sent = { head: encodeBase64url(person.heads[0] ?? new Uint8Array()), cancel: encodeBase64url(person.cancel({ routine: routine.routine })) };
    const cancelled = await keyRelease.fetch(`https://keyrelease.internal/v1/cancel/${encodeBase64url(person.account)}`, {
      method: "POST",
      body: JSON.stringify(sent),
    });
    expect(await cancelled.json()).toMatchObject({ cancel: "recorded" });

    await fireAt(person, occurrence);

    expect(await routineRow(person, routine.routine)).toBeUndefined();
    await listed(device, (each) => each.routines.length === 0);
  });

  const budgetExhausted = async (caps?: readonly string[]): Promise<RoutineCardFrame> => {
    const world = await setUp(caps === undefined ? {} : { caps });
    const { person, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    use(splitModel(conversation, scriptedModel([])));
    const routine = await signed(world, conversation);
    vi.setSystemTime(occurrence);
    // Four releases for this occurrence already went to other activations, the most one occurrence takes (key release spec, rule 15).
    for (let made = 0; made < 4; made += 1) {
      const body = { intent: routine.intent, activation: encodeBase64url(person.crypto.createActivation().keyObject), occurrence };
      const redeemed = await keyRelease.fetch(`https://keyrelease.internal/v1/redeem/${encodeBase64url(person.account)}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(redeemed.status).toBe(200);
    }

    await fire(person);

    expect((await routineRow(person, routine.routine))?.outcome).toBe("budget_exhausted");
    const { frame } = await device.until(
      (each) => each.type === "card" && each.kind === "routine" && each.state === "open" && each.routine === routine.routine,
      WAIT_MS,
    );
    expect(frame).toMatchObject({ schedule: { tz: "UTC" }, scopes: ["core"] });
    if (frame.type !== "card" || frame.kind !== "routine") {
      throw new Error("not a routine card");
    }
    return frame;
  };

  it("of `budget_exhausted` asks the person to sign the routine again, on a card naming it", async () => {
    // A device that does not speak `routine_resign` is sent the card as it always was.
    expect(await budgetExhausted()).not.toHaveProperty("resign");
  });

  it("of `budget_exhausted` says on the card that it only asks to sign again and why, to a device that speaks routine_resign", async () => {
    expect(await budgetExhausted(["routine_resign"])).toMatchObject({ resign: { why: "budget" } });
  });

  // A run a restart cut off is asked for by each new activation, each taking a release of its own until the Worker's four for the occurrence are gone (key release spec, rule 15).
  it("of `budget_exhausted` for an occurrence it was released for ends the occurrence with no card, and the next day runs", async () => {
    const world = await setUp();
    const { person, backend } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Notes' --instructions 'Look over their notes' --at ${at} --tz UTC`));
    const task = scriptedModel([{ commands: ["sylo note list"] }, { stall: true }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);
    const firing = fireAt(person, occurrence).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await firing;
    expect(backend.releasesLogged(person)).toHaveLength(1);
    // Three more activations were released for it: the fifth ask is the one the Worker refuses.
    for (let made = 0; made < 3; made += 1) {
      const body = { intent: routine.intent, activation: encodeBase64url(person.crypto.createActivation().keyObject), occurrence };
      const redeemed = await keyRelease.fetch(`https://keyrelease.internal/v1/redeem/${encodeBase64url(person.account)}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(redeemed.status).toBe(200);
    }

    await fire(person);

    const kept = await routineRow(person, routine.routine);
    expect(kept?.outcome).toBe("occurrence_spent");
    expect(await waitingRuns(person)).toEqual([]);
    const cards = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql.exec("SELECT count(*) AS open FROM routine_cards WHERE state = 'open' AND routine = ?", routine.routine).one(),
    );
    expect(cards.open).toBe(0);
    expect(kept?.state).toBe("active");
    vi.useRealTimers();
    await reconnect(person);
    const reader = await connect(person.name);
    await reader.open(0, 28);
    const written = await journalEntries(reader, "spent-journal");
    expect(written.filter((entry) => entry.kind === "routine.skipped")).toEqual([
      expect.objectContaining({
        ref: { routine: routine.routine },
        p: expect.objectContaining({ reason: "it was cut off too often to finish today, so it will try again at its next time" }),
      }),
    ]);

    // The next day is asked for as usual, and its four releases are its own.
    await fireAt(person, occurrence + DAY);
    await vi.waitFor(async () => expect((await routineRow(person, routine.routine))?.outcome).toBe("ran"), { timeout: WAIT_MS });
    expect(await waitingRuns(person)).toEqual([]);
  });

  it("of `no_deposit` lists the routine as waiting on a device's deposit, and asks again at the next occurrence", async () => {
    const world = await setUp();
    const { person, backend, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    const task = scriptedModel([{ text: ["Hello."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    backend.deleteDeposit(person, routine);

    await fireAt(person, occurrence);

    expect((await routineRow(person, routine.routine))?.outcome).toBe("no_deposit");
    const list = await listed(device, (each) => each.routines[0]?.needs === "deposit");
    expect(list.routines[0]).toMatchObject({ state: "active", next: occurrence + DAY });
    expect(task.calls).toEqual([]);
    expect(await waitingRuns(person)).toEqual([]);
  });

  it("of `too_late` skips to the next occurrence, logging and running nothing", async () => {
    const world = await setUp();
    const { person, backend } = world;
    // A minute that began before the per-person object's storage did, which it serves no occurrence before (rule 12).
    const occurrence = Math.floor(Date.now() / MINUTE) * MINUTE - MINUTE;
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${clockTime(occurrence)} --tz UTC`));
    const task = scriptedModel([{ text: ["Hello."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation, { nbf: Date.now() - HOUR });
    // As if the alarm had been set before that minute and the object slept through it.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql.exec("UPDATE routines SET next = ? WHERE routine = ?", occurrence, routine.routine),
    );

    await fire(person);

    expect((await routineRow(person, routine.routine))?.outcome).toBe("too_late");
    expect(Number((await routineRow(person, routine.routine))?.next)).toBe(occurrence + DAY);
    expect(backend.releasesLogged(person)).toEqual([]);
    expect(task.calls).toEqual([]);
  });
});

describe("a day's ceiling on routines' runs", { timeout: FLOW_MS }, () => {
  /** The day's ledger of routine runs as the object keeps it; seeded to stand for what earlier runs spent. */
  const ledgerOf = (person: TestPerson) =>
    runInDurableObject(syloStub(env, person.name), (_instance, state) => readLedger(state.storage.kv.get("routines.day")));
  const seed = (person: TestPerson, day: string, usd: number, calls: number) =>
    runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.put("routines.day", { day, usd, calls }));

  it.each(OCCURRENCES)(
    "skips an occurrence once the day's money is spent: nothing redeemed, nothing run, the journal says why, and the next day it runs again (%s)",
    async (_name, pick) => {
      const world = await setUp();
      const { person, backend } = world;
      await connected(world);
      const { at, occurrence } = pick();
      const conversation = scriptedModel(drafting(`--title 'Morning brief' --instructions 'Say hello' --at ${at} --tz UTC`));
      const task = scriptedModel([{ text: ["Hello."] }]);
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation);
      await asleep(person);
      await seed(person, dayServed(occurrence), ROUTINE_DAY_CEILING.usd, 3);

      await fireAt(person, occurrence);

      expect((await routineRow(person, routine.routine))?.outcome).toBe("day_limit");
      expect(backend.releasesLogged(person)).toEqual([]);
      expect(task.calls).toEqual([]);
      expect(await waitingRuns(person)).toEqual([]);
      // The occurrence is dropped, not queued: the routine still has its next time.
      expect(Number((await routineRow(person, routine.routine))?.next)).toBe(occurrence + DAY);
      expect(await ledgerOf(person)).toEqual({ day: dayServed(occurrence), usd: ROUTINE_DAY_CEILING.usd, calls: 3 });

      await fireAt(person, occurrence + DAY);

      // A new day starts the ledger over, and the run counts toward it.
      expect(backend.releasesLogged(person)).toHaveLength(1);
      expect(task.calls).toHaveLength(1);
      expect((await routineRow(person, routine.routine))?.outcome).toBe("ran");
      expect(await ledgerOf(person)).toMatchObject({ day: dayServed(occurrence + DAY), calls: 1 });
      vi.useRealTimers();
      await reconnect(person);
      const reader = await connect(person.name);
      await reader.open(0, 28);
      const written = await journalEntries(reader, "routine-cap-journal");
      expect(written.filter((entry) => entry.kind === "routine.skipped")).toEqual([
        expect.objectContaining({ ref: { routine: routine.routine }, p: expect.objectContaining({ reason: "your routines had used their share for today" }) }),
      ]);
    },
  );

  it.each(OCCURRENCES)("skips an occurrence once the day holds as many runs as it may, whatever they cost (%s)", async (_name, pick) => {
    const world = await setUp();
    const { person, backend } = world;
    await connected(world);
    const { at, occurrence } = pick();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC`));
    const task = scriptedModel([{ text: ["Hello."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await asleep(person);
    await seed(person, dayServed(occurrence), 0, ROUTINE_DAY_CEILING.calls);

    await fireAt(person, occurrence);

    expect((await routineRow(person, routine.routine))?.outcome).toBe("day_limit");
    expect(backend.releasesLogged(person)).toEqual([]);
    expect(task.calls).toEqual([]);
  });

  it("runs a routine past 16 steps with no count of them, and ends it at what it reserves", async () => {
    const world = await setUp();
    const { person } = world;
    world.gmail.add("google-me", LUNCH);
    await connected(world);
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Keep looking' --at ${at} --tz UTC --reads connectors`));
    // A run that never stops searching, a cent a step and a new query each time: no count of steps ends it, its $0.25 does.
    const search = (step: number) => ({ commands: [`sylo mail search --query lunch${step}`], usage: usage(0.01) });
    const task = scriptedModel([...Array.from({ length: 40 }, (_, step) => search(step)), { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    await signed(world, conversation);
    await asleep(person);

    await fireAt(person, occurrence);

    // Far past the 16 steps a routine's run once had, and stopped by its spend before the 40 searches ran out.
    expect(task.calls.length).toBeGreaterThan(17);
    expect(task.calls.length).toBeLessThan(40);
  });

  it("ends a routine's run on a model that reports tokens but no cost at what it reserves, and books the routines' day nothing more than it was charged", async () => {
    const world = await setUp();
    const { person } = world;
    world.gmail.add("google-me", LUNCH);
    await connected(world);
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Keep looking' --at ${at} --tz UTC --reads connectors`));
    // A model on the person's computer: it reports what it read and wrote, never a price. Each step is counted at the dear rates toward the run's $0.25.
    const search = (step: number) => ({ commands: [`sylo mail search --query lunch${step}`], usage: usage(0, 100_000, 1_000) });
    const task = scriptedModel([...Array.from({ length: 40 }, (_, step) => search(step)), { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    await signed(world, conversation);
    await asleep(person);

    await fireAt(person, occurrence);

    expect(task.calls.length).toBeLessThan(10);
    expect((await ledgerOf(person))?.usd).toBe(0);
  });

  it("holds a browser run, which no routine starts today, to the routine's limits as well", () => {
    expect(ROUTINE_RUNS_OPTIONS).toMatchObject({ limits: ROUTINE_RUN_LIMITS, browserLimits: ROUTINE_RUN_LIMITS, briefTokens: ROUTINE_BRIEF_TOKENS });
    expect(ROUTINE_RUNS_OPTIONS.limits).toEqual({ maxCostUsd: 0.25 });
  });

  it("books a run of a routine cancelled while it runs once, at a whole run's most", async () => {
    const world = await setUp();
    const { person } = world;
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${later().at} --tz UTC`));
    // The run works until it is stopped, having spent a cent.
    const task = scriptedModel([{ text: ["Looking"], usage: usage(0.01), stall: true }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    const today = dayKey(freezeClock());
    const asker = await runningDevice(person);
    expect(await runNow(asker, "run-1", routine.routine)).toMatchObject({ outcome: "started" });

    const firing = fire(person);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    // A device cancels the routine at the edge while its run works (key release spec, rule 45): it is forgotten, and the run stops.
    const head = person.heads[0] ?? new Uint8Array();
    const cancel = person.cancel({ routine: routine.routine });
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.edgeCancel({ head, cancel }))).toMatchObject({ cancel: "recorded" });
    await firing;

    expect(await routineRow(person, routine.routine)).toBeUndefined();
    expect(await waitingRuns(person)).toEqual([]);
    // Dropped before it reported its end, it counts as one run at a run's most; its end, reported after, books nothing more.
    expect(await ledgerOf(person)).toEqual({ day: today, usd: ROUTINE_RUN_LIMITS.maxCostUsd, calls: 1 });
  });
});

describe("the account's day of paid work and routines' runs", { timeout: FLOW_MS }, () => {
  /** The account's day as the object keeps it (one ledger over every feature's paid work), seeded spent. */
  const spent = (person: TestPerson, day: string) =>
    runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.kv.put("account.day", { day, usd: ACCOUNT_SPEND.paid.usd + 1, calls: 1 }),
    );

  it.each(OCCURRENCES)(
    "skips an occurrence once the account's day is spent, though the routines' own share isn't: nothing asked, redeemed or run (%s)",
    async (_name, pick) => {
      const world = await setUp();
      const { person, backend } = world;
      await connected(world);
      const { at, occurrence } = pick();
      const conversation = scriptedModel(drafting(`--title 'Morning brief' --instructions 'Say hello' --at ${at} --tz UTC`));
      const task = scriptedModel([{ text: ["Hello."] }]);
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation);
      await asleep(person);
      await spent(person, dayServed(occurrence));

      await fireAt(person, occurrence);

      expect((await routineRow(person, routine.routine))?.outcome).toBe("day_limit");
      expect((await sentToKeyRelease(person)).filter((kept) => kept.target.startsWith("/v1/redeem/"))).toEqual([]);
      expect(backend.releasesLogged(person)).toEqual([]);
      expect(task.calls).toEqual([]);
      expect(await waitingRuns(person)).toEqual([]);
    },
  );

  it("ends a run now that the account's day stopped with the day's own words, not that it got stuck", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel(drafting(`--title 'Morning brief' --instructions 'Brief them' --at ${later().at} --tz UTC`));
    // The account's day is spent: the run's first call is refused, as the model layer refuses it, and comes back failed.
    const task = scriptedModel([{ text: [], fail: true }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    await spent(person, dayKey(freezeClock()));
    // A run now asked once the day is spent is refused (below), so this run is one that was kept while the day was open: its row, as `runNow` writes it.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql.exec(
        "INSERT INTO routine_runs (routine, occurrence, until, retry_at, tries, kind) VALUES (?, ?, ?, ?, 0, 'now')",
        routine.routine,
        Date.now(),
        Date.now() + HOUR,
        Date.now(),
      ),
    );
    await fire(person);
    await vi.waitFor(() => expect(messagesOf(device)).toContain(RUN_NOTICES.day_limit("Morning brief")), { timeout: WAIT_MS });
    expect(messagesOf(device)).not.toContain(RUN_NOTICES.lost_thread("Morning brief"));
  });
});

describe("a routine run now once the day is spent", { timeout: FLOW_MS }, () => {
  it("is refused unavailable, queues nothing and runs nothing, from a device and for the model alike", async () => {
    const world = await setUp();
    const { person, device } = world;
    const replies: Scripted[] = [...drafting(`--title 'Morning brief' --instructions 'Brief them' --at ${later().at} --tz UTC`)];
    const conversation = scriptedModel(replies);
    const task = scriptedModel([{ text: ["Never."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    // the routines' own share of the day is spent
    await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.kv.put("routines.day", { day: dayKey(Date.now()), usd: ROUTINE_DAY_CEILING.usd, calls: 3 }),
    );
    // the model's `sylo schedule run` in a turn the person is in reads the refusal
    replies.push({ commands: [`sylo schedule run --id ${routine.routine}`] }, { text: ["It can't run right now."] });
    const calls = conversation.calls.length;
    device.send({ type: "send", clientMessageId: "run-it-now-2", text: "Run my morning brief now" });
    await vi.waitFor(() => expect(conversation.calls.length).toBe(calls + 2), { timeout: WAIT_MS });
    expect(commandResults(conversation.calls.at(-1)?.messages ?? []).join("\n")).toContain("Routines can't run right now.");
    expect(await waitingRuns(person)).toEqual([]);
    // and a tap on a device that runs one now reads the same
    const asker = await runningDevice(person);
    expect(await runNow(asker, "run-1", routine.routine)).toEqual({ type: "routine_run_result", requestId: "run-1", outcome: "refused", code: "unavailable" });
    expect(await waitingRuns(person)).toEqual([]);
    await fire(person);
    expect(task.calls).toEqual([]);
    // the day's own ledger is what stopped it: nothing was booked for a run that never began
    const ledger = await runInDurableObject(syloStub(env, person.name), (_instance, state) => readLedger(state.storage.kv.get("routines.day")));
    expect(ledger).toEqual({ day: dayKey(Date.now()), usd: ROUTINE_DAY_CEILING.usd, calls: 3 });
  });
});

/** A new connection of minor 6, which runs a routine now (client protocol, rule 132), beside the session the first device gave. */
async function runningDevice(person: TestPerson): Promise<Device> {
  const device = await connect(person.name);
  await device.open(0, 6);
  await device.drain();
  return device;
}

async function runNow(device: Device, requestId: string, routine: string): Promise<ServerFrame> {
  device.send({ type: "routine_run", requestId, routine });
  return (await device.until((frame) => frame.type === "routine_run_result" && frame.requestId === requestId, WAIT_MS)).frame;
}

describe("a routine run now from a device", { timeout: FLOW_MS }, () => {
  it("runs under the session's keys, asks the key-release Worker for nothing, writes into the conversation and leaves the schedule alone", async () => {
    const world = await setUp();
    const { person, backend, device } = world;
    world.gmail.add("google-me", LUNCH);
    await connected(world);
    const conversation = scriptedModel(
      drafting(`--title 'Morning brief' --instructions 'Check their mail, ${CANARY}' --at ${later().at} --tz UTC --reads connectors`),
    );
    const task = scriptedModel([{ commands: ["sylo mail search --query lunch"] }, { text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    const before = await routineRow(person, routine.routine);
    const asker = await runningDevice(person);

    expect(await runNow(asker, "run-1", routine.routine)).toEqual({ type: "routine_run_result", requestId: "run-1", outcome: "started" });
    // Only the device that asked hears the answer.
    expect(device.arrivals.some(({ frame }) => frame.type === "routine_run_result")).toBe(false);
    await fire(person);

    await vi.waitFor(() => expect(messagesOf(device)).toContain(ANSWER), { timeout: WAIT_MS });
    expect(textOf(task.calls[0]?.messages.find((message) => message.role === "user"))).toBe(
      `Your task: Morning brief\n\nCheck their mail, ${CANARY}\n\n${routineSeed([], [], "UTC", 0, false, undefined, PROSE_RUN_LINES)}\n\n${QUIET_RUN_NOTE}`,
    );
    expect(textOf(task.calls[1]?.messages.at(-1))).toContain("Lunch on Friday");
    // No redemption and no release: nothing logged for one, and no read under the routine's intent.
    expect((await sentToKeyRelease(person)).filter((kept) => kept.target.startsWith("/v1/redeem/"))).toEqual([]);
    expect(backend.releasesLogged(person)).toEqual([]);
    expect(backend.reads.filter((read) => read.intent === encodeBase64url(routine.id))).toEqual([]);
    // The routine's schedule, its next time, what it waits on and its last occurrence's outcome are as they were.
    const after = await routineRow(person, routine.routine);
    const schedule = (row: Record<string, SqlStorageValue> | undefined) => [row?.next, row?.last_due, row?.needs, row?.outcome, row?.state];
    expect(schedule(after)).toEqual(schedule(before));
    expect(await waitingRuns(person)).toEqual([]);
    expect(await dumpOf(person)).not.toContain(CANARY);
  });

  it("refuses a routine it doesn't list, and any while it holds no session's keys; a connection of minor 5 can't ask", async () => {
    const world = await setUp();
    const { person } = world;
    const conversation = scriptedModel(drafting(`--title 'Morning brief' --instructions 'Brief them' --at ${later().at} --tz UTC`));
    use(conversation.streamFn);
    const routine = await signed(world, conversation);
    const asker = await runningDevice(person);
    expect(await runNow(asker, "run-1", "AAECAwQFBgcICQoLDA0ODw")).toMatchObject({ outcome: "refused", code: "unknown_routine" });
    await asleep(person);
    expect(await runNow(await runningDevice(person), "run-2", routine.routine)).toMatchObject({ outcome: "refused", code: "locked" });
    expect(await waitingRuns(person)).toEqual([]);

    const older = await connect(person.name);
    await older.open(0, 5);
    await older.drain();
    older.send({ type: "routine_run", requestId: "run-3", routine: routine.routine });
    expect(await older.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });
});

describe("a routine run now your Sylo starts", { timeout: FLOW_MS }, () => {
  it("starts it from a turn the person's message started, says it started and not that it's done, and the run texts them", async () => {
    const world = await setUp();
    const { person, device } = world;
    const replies: Scripted[] = [...drafting(`--title 'Morning brief' --instructions 'Brief them' --at ${later().at} --tz UTC`)];
    const conversation = scriptedModel(replies);
    const task = scriptedModel([{ text: [ANSWER] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);
    const before = await routineRow(person, routine.routine);
    replies.push({ commands: [`sylo schedule run --id ${routine.routine}`, `sylo schedule run --id ${routine.routine}`] }, { text: ["Started it."] });
    const calls = conversation.calls.length;
    device.send({ type: "send", clientMessageId: "run-it-now", text: "Run my morning brief now" });
    await vi.waitFor(() => expect(conversation.calls.length).toBe(calls + 2), { timeout: WAIT_MS });
    const results = commandResults(conversation.calls.at(-1)?.messages ?? []);
    expect(results).toContain(`Started ${routine.routine}: it runs now and sends what it finds as a message. It isn't done yet.`);
    // One run of a routine at a time: the second call of the same reply finds it waiting.
    expect(results).toContain(`${routine.routine} is already running: what it finds arrives as a message when it's done.`);
    await fire(person);
    await vi.waitFor(() => expect(messagesOf(device)).toContain(ANSWER), { timeout: WAIT_MS });
    const schedule = (row: Record<string, SqlStorageValue> | undefined) => [row?.next, row?.last_due, row?.needs, row?.outcome, row?.state];
    expect(schedule(await routineRow(person, routine.routine))).toEqual(schedule(before));
  });
});

describe("the tests' key set", () => {
  it("lists the public keys of the key-release Worker's test secret, as a local build's configuration carries them", () => {
    const set = JSON.parse(String(Reflect.get(env, "KEYRELEASE_KEY_SET"))) as { readonly generations: unknown };
    const keys = testWorkerKeys(new TestPerson().crypto);
    expect(set.generations).toEqual([{ generation: 1, sign: encodeBase64url(keys.sign), recipient: encodeBase64url(keys.recipient), kem: 32 }]);
  });
});

describe("a root that ends soon", { timeout: FLOW_MS }, () => {
  it("asks a device to sign the routine again, once a week at most, on a card holding its schedule and scopes", async () => {
    const world = await setUp();
    const { person, device } = world;
    const { at } = later();
    const conversation = scriptedModel(drafting(`--title 'Brief' --instructions 'Say hello' --at ${at} --tz UTC --reads connectors`));
    use(splitModel(conversation, scriptedModel([])));
    // Signed to end in ten days: inside the two weeks before its end in which your Sylo asks (key release spec, rule 42).
    const routine = await signed(world, conversation, { exp: Date.now() + 10 * DAY });
    const asks = () =>
      device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" && frame.routine === routine.routine ? [frame] : []));
    await vi.waitFor(() => expect(asks().length).toBeGreaterThan(0), { timeout: WAIT_MS });
    expect(asks()[0]).toMatchObject({ state: "open", schedule: { tz: "UTC" }, scopes: ["connectors", "core"] });
    await fire(person);
    await fire(person);
    expect(new Set(asks().map((each) => each.cardId)).size).toBe(1);
    // Signing it again keeps the routine under its id with the new root, as a change does.
    const card = asks()[0] as RoutineCardFrame;
    const renewed = person.routineIntent(card);
    world.backend.putDeposit(person, renewed);
    device.send({ type: "routine_intent", intent: renewed.intent, cardId: card.cardId });
    const list = await listed(device, (each) => each.routines[0]?.root === encodeBase64url(renewed.id));
    expect(list.routines[0]).toMatchObject({ routine: routine.routine, exp: expect.any(Number) });
    expect((list.routines[0]?.exp ?? 0) - Date.now()).toBeGreaterThan(300 * DAY);
  });
});
