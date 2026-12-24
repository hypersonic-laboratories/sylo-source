// Reminders end to end in workerd: a turn sets one with `sylo remind`, the alarm shows it when it comes due with keys or none (a message,
// or the notice sealed ahead, with the message owed to the next keys), a repeat moves on, a device's cancel removes it, outside content
// closes the way to set one, and the storage holds nothing of the words in the clear.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { recordedWords } from "@sylo/loop/person-record";
import { commandResults, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { FIRED_KEPT_MS, MAX_REMINDERS, REMINDERS_MINOR, type RemindersFrame } from "@sylo/protocol/client/reminders";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogFields } from "./log.ts";
import { NOTICES_AHEAD, REMINDER_TABLES, ReminderDesk, scheduleOf, whyOfEnd } from "./reminders.ts";
import { SealedStore, type Sealer } from "./sealed-store.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { disconnect, disconnectAll } from "./test-disconnect.ts";
import { CountingSealer } from "./test-sealer.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// The web as the tests' own: one page of results, so a turn can read outside content.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: () => Promise.resolve([{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }]),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const FLOW_MS = 20_000;
const WORDS = "Call mom about the rx-4c1e plan";
const HOUR = 3_600_000;

/** A time on the clock of UTC, `ahead` from now, as `sylo remind add --at` takes it. */
function clockIn(ahead: number): string {
  return new Date(Date.now() + ahead).toISOString().slice(0, 16);
}

function add(text: string, ahead: number, more = ""): string {
  return `sylo remind add --text '${text}' --at ${clockIn(ahead)} --zone UTC${more}`;
}

function use(streamFn: StreamFn): void {
  model.streamFn = streamFn;
}

function serve(backend: TestBackend, hold?: { readonly until: Promise<void> }): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return real(input, init);
    }
    // A backend that takes its time over asking for a notification: the ask waits for `hold`.
    if (hold !== undefined && request.url.endsWith("/v1/notify")) {
      await hold.until;
    }
    return backend.handle(request);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** A person, their backend, and a device of `minor` holding a session for their Sylo. */
async function setUp(minor = REMINDERS_MINOR): Promise<{ readonly person: TestPerson; readonly backend: TestBackend; readonly device: Device }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  const device = await connect(person.name);
  const { id: _, ...session } = person.session(activationKeyOf(await device.open(0, minor)));
  device.send(session);
  await device.drain();
  return { person, backend, device };
}

function lists(device: Device): RemindersFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "reminders" ? [frame] : []));
}

async function listedWith(device: Device, count: number): Promise<RemindersFrame> {
  return vi.waitFor(
    () => {
      const found = lists(device).at(-1);
      if (found === undefined || found.reminders.length !== count) {
        throw new Error("not that list yet");
      }
      return found;
    },
    { timeout: 8000 },
  );
}

/** What the commands of the turn's last call read back. */
function outcomes(scripted: ScriptedModel): string[] {
  return commandResults(scripted.calls.at(-1)?.messages ?? []);
}

async function say(device: Device, scripted: ScriptedModel, text: string): Promise<void> {
  use(scripted.streamFn);
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text });
  await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThan(1), { timeout: 8000 });
  await vi.waitFor(() => expect(device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1)).toBe("idle"), {
    timeout: 8000,
  });
}

function rows(name: string): Promise<{ readonly id: string; readonly state: string; readonly next: number | null; readonly owed_at: number | null }[]> {
  return runInDurableObject(
    syloStub(env, name),
    (_instance, state) => state.storage.sql.exec("SELECT id, state, next, owed_at FROM reminders ORDER BY created_at").toArray() as never,
  );
}

/** Brings every active reminder due and its notice with it, then lets the alarm run with or without keys. */
async function alarm(name: string, keys: "dropped" | "held"): Promise<void> {
  if (keys === "dropped") {
    await disconnectAll(name);
  }
  await runInDurableObject(syloStub(env, name), async (instance, state) => {
    const ago = Date.now() - 1000;
    if (keys === "dropped") {
      expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + 60_000)).toBe(false);
    }
    // A reminder's times are the notices' times: the first of each moves back with it.
    state.storage.sql.exec(
      "UPDATE reminder_notices SET fire_at = ? WHERE fire_at = (SELECT min(fire_at) FROM reminder_notices n WHERE n.id = reminder_notices.id)",
      ago,
    );
    state.storage.sql.exec("UPDATE reminders SET next = ? WHERE state = 'active'", ago);
    await instance.alarm();
  });
}

describe("setting a reminder", { timeout: FLOW_MS }, () => {
  it("is done in a turn and told to the devices with its words, sealed in the storage", async () => {
    const { person, device } = await setUp();
    const scripted = scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]);
    await say(device, scripted, "Remind me in two hours");
    const list = await listedWith(device, 1);
    expect(list.reminders[0]).toMatchObject({ text: WORDS, zone: "UTC" });
    expect(outcomes(scripted).join("\n")).toContain("Reminder set for");
    const dump = await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
        .toArray()
        .map((row) => String(row.name));
      expect(tables).toEqual(expect.arrayContaining([...REMINDER_TABLES]));
      const values = tables.flatMap((table) =>
        state.storage.sql
          .exec(`SELECT * FROM ${table}`)
          .toArray()
          .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
      );
      return [...values, ...[...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`)].join("\n");
    });
    expect(dump).not.toContain("rx-4c1e");
    expect(dump).not.toContain("Call mom");
  });

  it("holds no more than the cap on an account", async () => {
    const { person, device } = await setUp();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      for (let index = 0; index < MAX_REMINDERS; index += 1) {
        state.storage.sql.exec(
          "INSERT INTO reminders (id, state, zone, next, sealed, created_at) VALUES (?, 'active', 'UTC', ?, x'00', 0)",
          `m-aaaaaaaa${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))}`,
          Date.now() + HOUR,
        );
      }
    });
    const scripted = scriptedModel([{ commands: [add("One too many", 2 * HOUR)] }, { text: ["Full."] }]);
    await say(device, scripted, "Remind me again");
    expect(outcomes(scripted).some((each) => each.includes("Reminder set for"))).toBe(false);
    expect((await rows(person.name)).length).toBe(MAX_REMINDERS);
  });

  it("is set after any commands that read nothing from outside, whatever else the turn ran first, such as a look at their routines", async () => {
    const { device } = await setUp();
    // The asks of the owner's report: a routine's look or a failed routine before the reminder. None of them read a page, so the reminder is the person's.
    let sets = 0;
    for (const first of [
      ["sylo schedule list"],
      ["sylo schedule create --title 'Stretch'"],
      ["sylo schedule list", "sylo time now", "sylo note search --query 'stretch'"],
      ["sylo remind list"],
    ]) {
      // Each pass sets a reminder of its own: the same words at the same times would be the one already set (rule 195), which says so and adds nothing.
      const scripted = scriptedModel([
        { commands: [...first, add(`Stretch for five minutes, number ${sets + 1}`, 2 * HOUR, " --repeat weekdays")] },
        { text: ["Set."] },
      ]);
      await say(device, scripted, "Every weekday at 8am remind me to stretch for five minutes.");
      expect(
        outcomes(scripted).some((each) => each.includes("Reminder set for")),
        first.join(" "),
      ).toBe(true);
      sets += 1;
      await listedWith(device, sets);
    }
  });

  it("is not sent to a device before its minor", async () => {
    const { device } = await setUp(REMINDERS_MINOR - 1);
    const scripted = scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]);
    await say(device, scripted, "Remind me");
    await device.drain();
    expect(lists(device)).toEqual([]);
  });
});

describe("a reminder coming due", { timeout: FLOW_MS }, () => {
  it("is written as a message when keys are held", async () => {
    const { person, device } = await setUp();
    await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]), "Remind me");
    await listedWith(device, 1);
    await alarm(person.name, "held");
    await vi.waitFor(
      () => expect(device.arrivals.some(({ frame }) => frame.type === "message" && JSON.stringify(frame).includes(`Reminder: ${WORDS}`))).toBe(true),
      { timeout: 8000 },
    );
    // Its message is written and it is kept as fired, owing nothing, so a later turn reads it as fired and not as never set.
    await vi.waitFor(async () => expect(await rows(person.name)).toEqual([expect.objectContaining({ state: "fired", next: null, owed_at: null })]));
  });

  it("is shown by the notice sealed ahead when keys are gone, and its message is written when keys come back", async () => {
    const { person, backend, device } = await setUp();
    await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]), "Remind me");
    await listedWith(device, 1);
    await alarm(person.name, "dropped");
    expect(backend.notified).toHaveLength(1);
    const sent = JSON.stringify(backend.notified[0]?.body);
    expect(sent).toContain('"kind":"card"');
    expect(sent).not.toContain("rx-4c1e");
    const [fired] = await rows(person.name);
    expect(fired).toMatchObject({ state: "fired" });
    expect(fired?.owed_at).not.toBeNull();
    // A device's session brings the keys back and the message it owes is written once.
    const again = await connect(person.name);
    const { id: _, ...session } = person.session(activationKeyOf(await again.open(0, REMINDERS_MINOR)));
    again.send(session);
    await vi.waitFor(() => expect(again.arrivals.some(({ frame }) => JSON.stringify(frame).includes(`Reminder: ${WORDS}`))).toBe(true), { timeout: 8000 });
    await vi.waitFor(async () => expect(await rows(person.name)).toEqual([expect.objectContaining({ state: "fired", owed_at: null })]));
  });

  it.each(["replays", "sends"] as const)(
    "is shown by the notice sealed ahead when the session ran out while your Sylo was still awake, and written once at the next session, one that %s",
    async (next) => {
      const person = new TestPerson();
      const backend = new TestBackend(person);
      serve(backend);
      const device = await connect(person.name);
      // A session that ends a few seconds from now, as an hour's does when it runs out.
      const ends = Date.now() + 4000;
      const { id: _, ...short } = person.session(activationKeyOf(await device.open(0, REMINDERS_MINOR)), { exp: ends });
      device.send(short);
      await device.drain();
      await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]), "Remind me");
      await listedWith(device, 1);
      await disconnectAll(person.name);
      // It runs out, and the reminder comes due before the awake timer next looks at the keys: the object still counts as ready, with no keys.
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, ends - Date.now()) + 200));
      await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
        const ago = Date.now() - 1000;
        state.storage.sql.exec(
          "UPDATE reminder_notices SET fire_at = ? WHERE fire_at = (SELECT min(fire_at) FROM reminder_notices n WHERE n.id = reminder_notices.id)",
          ago,
        );
        state.storage.sql.exec("UPDATE reminders SET next = ? WHERE state = 'active'", ago);
        await instance.alarm();
      });
      expect(backend.notified).toHaveLength(1);
      expect((await rows(person.name))[0]?.owed_at).not.toBeNull();
      // A device's next session brings the keys back, whether it only replays the conversation or also sends a message.
      const again = await connect(person.name);
      const { id: __, ...session } = person.session(activationKeyOf(await again.open(0, REMINDERS_MINOR)));
      again.send(session);
      const hello = scriptedModel([{ text: ["Hi."] }]);
      if (next === "sends") {
        use(hello.streamFn);
        again.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Hello" });
      }
      await vi.waitFor(async () => expect(await rows(person.name)).toEqual([expect.objectContaining({ state: "fired", owed_at: null })]), { timeout: 8000 });
      if (next === "sends") {
        // Its turn ends here, so it reads no later case's model.
        await vi.waitFor(() => expect(hello.calls.length).toBeGreaterThan(0), { timeout: 8000 });
        await vi.waitFor(() => expect(again.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1)).toBe("idle"), {
          timeout: 8000,
        });
      }
      await vi.waitFor(
        () => expect(again.arrivals.some(({ frame }) => frame.type === "message" && JSON.stringify(frame).includes(`Reminder: ${WORDS}`))).toBe(true),
        { timeout: 8000 },
      );
      // Once in the conversation: a device that replays it from the start reads one such message.
      const later = await connect(person.name);
      const { id: ___, ...third } = person.session(activationKeyOf(await later.open(0, REMINDERS_MINOR)));
      later.send(third);
      await later.drain();
      const seqs = new Set(later.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.text.includes(`Reminder: ${WORDS}`) ? [frame.seq] : [])));
      expect(seqs.size).toBe(1);
    },
  );

  it("stays readable to a later turn as fired, sealed as it was, and leaves the devices' list", async () => {
    const { person, device } = await setUp();
    await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]), "Remind me");
    await listedWith(device, 1);
    await alarm(person.name, "held");
    await listedWith(device, 0);
    await vi.waitFor(async () => expect(await rows(person.name)).toEqual([expect.objectContaining({ state: "fired", owed_at: null })]));
    const read = scriptedModel([{ commands: ["sylo remind list"] }, { text: ["It fired."] }]);
    await say(device, read, "Was that reminder ever set?");
    const out = outcomes(read).join("\n");
    expect(out).toContain("None still to come.");
    expect(out).toContain(`Fired in the last ${FIRED_KEPT_MS / HOUR} hours, once each and done:`);
    expect(out).toContain(JSON.stringify(WORDS));
    const kept = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql
        .exec("SELECT * FROM reminders")
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value))))
        .join("\n"),
    );
    expect(kept).not.toContain("rx-4c1e");
    expect(kept).not.toContain("Call mom");
  });

  it("moves a repeat to its next time and keeps notices sealed ahead", async () => {
    const { person, device } = await setUp();
    await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR, " --repeat daily")] }, { text: ["Set."] }]), "Remind me daily");
    await listedWith(device, 1);
    const count = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      Number(state.storage.sql.exec("SELECT count(*) AS n FROM reminder_notices").one().n),
    );
    expect(count).toBe(NOTICES_AHEAD);
    await alarm(person.name, "held");
    await vi.waitFor(async () => {
      const [row] = await rows(person.name);
      expect(row?.state).toBe("active");
      expect(Number(row?.next)).toBeGreaterThan(Date.now());
    });
    // The stock of notices is made good as it moves on, not left a day shorter: a fortnight ahead again, all of them still to come.
    const stock = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql
        .exec("SELECT fire_at FROM reminder_notices ORDER BY fire_at")
        .toArray()
        .map((row) => Number(row.fire_at)),
    );
    expect(stock).toHaveLength(NOTICES_AHEAD);
    expect(stock[0]).toBeGreaterThan(Date.now());
  });

  it("does not hold up the person's own messages while the backend takes its time over the ask for a notification", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    let open: () => void = () => {};
    serve(backend, { until: new Promise<void>((resolve) => (open = resolve)) });
    const device = await connect(person.name);
    const { id: _, ...session } = person.session(activationKeyOf(await device.open(0, REMINDERS_MINOR)));
    device.send(session);
    await device.drain();
    await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]), "Remind me");
    await listedWith(device, 1);
    // The keys go and the alarm comes: it asks the backend, which does not answer yet.
    let asking: Promise<void> = Promise.resolve();
    await disconnectAll(person.name);
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + 60_000)).toBe(false);
      state.storage.sql.exec("UPDATE reminder_notices SET fire_at = ?", Date.now() - 1000);
      state.storage.sql.exec("UPDATE reminders SET next = ? WHERE state = 'active'", Date.now() - 1000);
      asking = instance.alarm();
    });
    // While it waits, what a device sends is taken in the order frames are: the queue is free. The device that comes is a new one, the first having gone with the keys.
    const again = await connect(person.name);
    const { id: __, ...againSession } = person.session(activationKeyOf(await again.open(0, REMINDERS_MINOR)));
    again.send(againSession);
    await again.drain();
    again.send({ type: "send", clientMessageId: "while-asking", text: "Are you there?" });
    await vi.waitFor(
      () => expect(again.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "person" && frame.text === "Are you there?")).toBe(true),
      { timeout: 3000 },
    );
    expect(backend.notified).toHaveLength(0);
    // The alarm itself does not return while the ask is out: it is held up by it, though nothing else is.
    const early = await Promise.race([asking.then(() => "returned"), new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 400))]);
    expect(early).toBe("waiting");
    open();
    await asking;
    expect(backend.notified).toHaveLength(1);
  });

  it("seals the notices ahead again under the current keys once the chain lists a newer epoch", async () => {
    const { person, device } = await setUp();
    await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR, " --repeat daily")] }, { text: ["Set."] }]), "Remind me daily");
    await listedWith(device, 1);
    const noticesNow = (): Promise<{ readonly nid: string; readonly era: string }[]> =>
      runInDurableObject(
        syloStub(env, person.name),
        (_instance, state) => state.storage.sql.exec("SELECT nid, era FROM reminder_notices ORDER BY fire_at").toArray() as never,
      );
    const before = await noticesNow();
    expect(before).toHaveLength(NOTICES_AHEAD);
    // The chain lists a newer epoch of `core`, as a device removal that rotates keys does; a session naming it moves the pin and brings keys of it.
    person.addEpoch("core", 2);
    const later = await connect(person.name);
    const { id: _, ...session } = person.session(activationKeyOf(await later.open(0, REMINDERS_MINOR)), {
      scopes: [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
        { scope: "core", epoch: 2 },
      ],
    });
    later.send(session);
    await vi.waitFor(
      async () => {
        const after = await noticesNow();
        expect(after).toHaveLength(NOTICES_AHEAD);
        expect(new Set(after.map((notice) => notice.era)).size).toBe(1);
        expect(after[0]?.era).not.toBe(before[0]?.era);
        expect(after.some((notice) => before.some((old) => old.nid === notice.nid))).toBe(false);
      },
      { timeout: 8000 },
    );
  });

  it("is cancelled from a device", async () => {
    const { person, device } = await setUp();
    await say(device, scriptedModel([{ commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }]), "Remind me");
    const list = await listedWith(device, 1);
    device.send({ type: "reminder_cancel", id: list.reminders[0]?.id ?? "" });
    await listedWith(device, 0);
    expect(await rows(person.name)).toEqual([]);
  });
});

describe("a repeat's times", () => {
  it.for(["daily", "weekdays", "weekly"] as const)("%s has a schedule with a first time", (repeat) => {
    expect(scheduleOf(Date.UTC(2026, 9, 24, 18, 0), "UTC", repeat)).toBeDefined();
  });
});

describe("whyOfEnd: a kept refusal reason reaches only the refused to-do or reminder command", () => {
  it("a refused or failed todo or remind command carries it", () => {
    expect(whyOfEnd({ action: "todo add", outcome: "error" }, "owner")).toBe("owner");
    expect(whyOfEnd({ action: "remind add", outcome: "refused" }, "limit")).toBe("limit");
  });

  it("a refused note add or edit carries it too, the question check included", () => {
    expect(whyOfEnd({ action: "note add", outcome: "refused" }, "question")).toBe("question");
    expect(whyOfEnd({ action: "note edit", outcome: "error" }, "not_asked")).toBe("not_asked");
    expect(whyOfEnd({ action: "note add", outcome: "ran" }, "question")).toBeUndefined();
    expect(whyOfEnd({ action: "note list", outcome: "refused" }, "question")).toBeUndefined();
  });

  it("a command that ran, or any other command, sets no reason, so a stale one cannot attach to it", () => {
    expect(whyOfEnd({ action: "todo add", outcome: "ran" }, "owner")).toBeUndefined();
    expect(whyOfEnd({ action: "remind add", outcome: "card" }, "swept")).toBeUndefined();
    expect(whyOfEnd({ action: "mail send", outcome: "error" }, "owner")).toBeUndefined();
    expect(whyOfEnd({ action: undefined, outcome: "refused" }, "owner")).toBeUndefined();
  });
});

// The desk over a real sealed store, with the keys of a test's own: what the alarm keeps in the chat while no keys are held, and what it becomes when they come.
describe("a reminder's place in the chat", () => {
  const Minute = 60_000;
  const Start = Date.UTC(2026, 11, 3, 14, 0);
  const Label = "Take the pills rx-77a2";

  interface World {
    readonly desk: ReminderDesk;
    readonly store: SealedStore;
    readonly sealer: CountingSealer;
    readonly sql: SqlStorage;
    readonly failures: unknown[];
    readonly fired: LogFields[];
    /** Every time the desk asked for the alarm. */
    readonly wakes: number[];
    clock: number;
    lab: boolean;
    /** The words of a reminder cannot be opened though keys are held. */
    unreadable: boolean;
    /** What `say` does before the message is written. */
    sayFails: boolean;
    /** Runs in `say` before the message is committed: something the thread takes in between. */
    beforeCommit: (() => Promise<void>) | undefined;
  }

  /** A desk of an object of its own, over a sealed store whose keys the test holds and drops. */
  function inWorld(lab: boolean, body: (world: World) => Promise<void>): () => Promise<void> {
    return async () => {
      const name = `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`;
      await runInDurableObject(syloStub(env, name), async (_instance, state) => {
        const sealer = new CountingSealer();
        const store = new SealedStore(state.storage, sealer);
        const world: World = {
          desk: undefined as never,
          store,
          sealer,
          sql: state.storage.sql,
          failures: [],
          fired: [],
          wakes: [],
          clock: Start,
          lab,
          unreadable: false,
          sayFails: false,
          beforeCommit: undefined,
        };
        const keys = {
          get unlocked() {
            return sealer.unlocked;
          },
          seal: (ctx, plain) => sealer.seal(ctx, plain),
          open: (ctx, sealed) => {
            if (world.unreadable) {
              throw new Error("cannot open");
            }
            return sealer.open(ctx, sealed);
          },
        } as Sealer;
        const desk = new ReminderDesk({
          storage: state.storage,
          keys,
          log: (event, fields) => {
            if (event === "reminder.fired") {
              world.fired.push(fields);
            }
          },
          now: () => world.clock,
          held: () => sealer.unlocked,
          sealNotice: () => undefined,
          era: () => undefined,
          agent: () => "Sylo",
          ask: async () => true,
          say: async (words, messageId) => {
            if (world.sayFails) {
              throw new Error("the thread is busy");
            }
            await world.beforeCommit?.();
            await store.commitWords({ from: "sylo", messageId }, words, world.clock);
          },
          broadcast: () => {},
          sendTo: () => {},
          wakeAt: (at) => void world.wakes.push(at),
          failed: (error) => void world.failures.push(error),
          keepsPlace: () => world.lab,
          place: {
            keep: (messageId, at) => store.keepPlace(messageId, at),
            drop: (messageId) => store.dropPlace(messageId),
            dropAll: () => store.dropPlaces(),
          },
        });
        Object.assign(world, { desk });
        await body(world);
      });
    };
  }

  async function set(world: World, text: string, ahead: number, repeat?: "daily"): Promise<number> {
    const added = await world.desk.add({ text, at: world.clock + ahead, zone: "UTC", ...(repeat === undefined ? {} : { repeat }) });
    if (!added.ok) {
      throw new Error(`not set: ${added.reason}`);
    }
    return world.clock + ahead;
  }

  /** The alarm at `at`, with its asks sent as the object does once the queue is free. */
  async function ring(world: World, at: number): Promise<void> {
    world.clock = at;
    for (const send of await world.desk.due(at)) {
      await send();
    }
  }

  const places = (world: World): { readonly seq: number; readonly at: number; readonly message_id: string }[] =>
    world.sql.exec("SELECT seq, at, message_id FROM transcript WHERE waiting = 1 AND length(sealed) = 0 ORDER BY seq").toArray() as never;

  const said = async (world: World): Promise<{ readonly seq: number; readonly at: number; readonly text: string }[]> =>
    (await world.store.transcript.latest(0, 50)).map((message) => ({ seq: message.seq, at: message.at, text: recordedWords(message) }));

  it("is kept at the due time with no keys, and filled in place when they come: one message at that time and seq, with no 'due' in it", async () => {
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      const sealsBefore = world.sealer.seals;
      await ring(world, dueAt + 1000);
      // Kept by the alarm: a row with no words, nothing sent, no key or sealer used for it.
      expect(places(world)).toEqual([{ seq: 1, at: dueAt, message_id: expect.stringContaining(`-${dueAt}`) }]);
      expect(world.sealer.seals).toBe(sealsBefore);
      expect(world.store.outbox.size()).toBe(0);
      expect(world.fired).toEqual([expect.objectContaining({ placed: true })]);
      expect(await said(world)).toEqual([]);
      // Keys come twenty minutes later.
      world.sealer.unlock();
      world.clock = dueAt + 20 * Minute;
      await world.desk.recover();
      const written = await said(world);
      expect(written).toEqual([{ seq: 1, at: dueAt, text: `Reminder: ${Label}` }]);
      expect(written[0]?.text).not.toContain("(due");
      expect(places(world)).toEqual([]);
      expect(world.store.outbox.next(10, 4_194_304)).toHaveLength(1);
      expect(world.sql.exec("SELECT count(*) AS n FROM reminders WHERE state = 'active' OR owed_at IS NOT NULL").one().n).toBe(0);
    })();
  });

  it("made from a contact's card keeps the record's id sealed: no column in the clear holds it or the words, and the chat reads the fixed words", async () => {
    await inWorld(true, async (world) => {
      const card = "AAAAAAAAAAAAAAAAAAAAAA";
      const dueAt = world.clock + 30 * Minute;
      const placed = world.desk.placeRequest(card, { at: dueAt, zone: "UTC" });
      expect(placed.outcome).toBe("made");
      placed.tell();
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      const [row = {}] = world.sql.exec("SELECT * FROM reminders").toArray();
      const clear = Object.values(row).filter((value) => !(value instanceof ArrayBuffer));
      expect(clear.join("\n")).not.toMatch(new RegExp(`${card}|A contact's request`));
      expect(row.sealed).toBeInstanceOf(ArrayBuffer);
      expect(row.request).toBeInstanceOf(ArrayBuffer);
      expect(JSON.stringify(world.fired)).not.toContain(card);
      world.sealer.unlock();
      await world.desk.recover();
      expect((await said(world)).map((message) => message.text)).toEqual(["Reminder: A contact's request"]);
      expect(world.desk.fired()).toMatchObject([{ text: "A contact's request", request: card }]);
      expect(world.failures).toEqual([]);
    })();
  });

  it("is not kept in the default mode: the message is written when keys come, at that time, with the 'due' suffix", async () => {
    await inWorld(false, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      expect(places(world)).toEqual([]);
      expect(world.fired).toEqual([expect.objectContaining({ placed: false })]);
      world.sealer.unlock();
      world.clock = dueAt + 20 * Minute;
      await world.desk.recover();
      const [message] = await said(world);
      expect(message).toMatchObject({ seq: 1, at: dueAt + 20 * Minute });
      expect(message?.text).toContain(`Reminder: ${Label}`);
      expect(message?.text).toContain("(due");
    })();
  });

  it("is let go when a message or an erasure came above it: the message is appended with its 'due' suffix", async () => {
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      // The person wrote while keys were away.
      await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, dueAt + 5 * Minute);
      world.sealer.unlock();
      world.store.sealWaiting();
      world.clock = dueAt + 20 * Minute;
      await world.desk.recover();
      const written = await said(world);
      expect(written.map((message) => message.seq)).toEqual([2, 3]);
      expect(written[1]).toMatchObject({ at: dueAt + 20 * Minute });
      expect(written[1]?.text).toContain("(due");
      expect(places(world)).toEqual([]);
    })();
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      world.sql.exec("INSERT INTO erasures (seq, at, thread, record) VALUES (?, ?, ?, ?)", 40, dueAt + 5 * Minute, "side-1", "e40-side-1");
      world.sealer.unlock();
      world.clock = dueAt + 20 * Minute;
      await world.desk.recover();
      const [message] = await said(world);
      expect(message).toMatchObject({ seq: 41, at: dueAt + 20 * Minute });
      expect(message?.text).toContain("(due");
    })();
  });

  it("says it is late when a message lands while it is being written: the words follow where it was written, decided once", async () => {
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      world.sealer.unlock();
      world.clock = dueAt + 20 * Minute;
      // The person's message lands after the place was still the thread's end and before the reminder's is committed.
      world.beforeCommit = async () => {
        world.beforeCommit = undefined;
        await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, world.clock);
      };
      await world.desk.recover();
      const written = await said(world);
      expect(written.map((message) => message.seq)).toEqual([2, 3]);
      expect(written[1]).toMatchObject({ at: dueAt + 20 * Minute });
      expect(written[1]?.text).toContain("(due");
      expect(places(world)).toEqual([]);
    })();
  });

  it("is not passed over by a mark taken while it is kept: the message that fills it later is above the mark", async () => {
    await inWorld(true, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Remind me", clientMessageId: "c-1" }, world.clock);
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      expect(places(world)).toEqual([expect.objectContaining({ seq: 2 })]);
      world.sealer.unlock();
      world.store.sealWaiting();
      // A desk marks what it has read when keys come, before the reminders fill their places.
      const mark = await world.store.transcript.latestSeq();
      expect(mark).toBe(1);
      world.clock = dueAt + 20 * Minute;
      await world.desk.recover();
      const unread = (await world.store.transcript.latest(mark, 50)).map((message) => ({ seq: message.seq, text: recordedWords(message) }));
      expect(unread).toEqual([{ seq: 2, text: `Reminder: ${Label}` }]);
      expect(await world.store.transcript.latestSeq()).toBe(2);
    })();
  });

  it("keeps a place for each reminder due while away and fills them in order; a repeat that fired twice has one place and one message", async () => {
    await inWorld(true, async (world) => {
      const first = await set(world, "First thing", 30 * Minute);
      const second = await set(world, "Second thing", 33 * Minute);
      world.sealer.lock();
      await ring(world, second + 1000);
      expect(places(world).map((place) => place.at)).toEqual([first, second]);
      world.sealer.unlock();
      world.clock = second + 20 * Minute;
      await world.desk.recover();
      expect(await said(world)).toEqual([
        { seq: 1, at: first, text: "Reminder: First thing" },
        { seq: 2, at: second, text: "Reminder: Second thing" },
      ]);
    })();
    await inWorld(true, async (world) => {
      const day = 24 * 60 * Minute;
      const first = await set(world, "Stretch", 30 * Minute, "daily");
      world.sealer.lock();
      await ring(world, first + 1000);
      await ring(world, first + day + 1000);
      expect(places(world)).toHaveLength(1);
      expect(places(world)[0]).toMatchObject({ at: first + day });
      world.sealer.unlock();
      world.clock = first + day + 20 * Minute;
      await world.desk.recover();
      expect(await said(world)).toEqual([{ seq: 1, at: first + day, text: "Reminder: Stretch" }]);
      expect(places(world)).toEqual([]);
    })();
  });

  it("keeps no place once it is cancelled, whose words cannot be opened, or whose say fails; the one that failed is still owed and appended once", async () => {
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      const [row] = world.sql.exec("SELECT id FROM reminders").toArray();
      expect(places(world)).toHaveLength(1);
      expect(world.desk.cancel(String(row?.id))).toBe("cancelled");
      expect(places(world)).toEqual([]);
    })();
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      world.sealer.unlock();
      world.unreadable = true;
      await world.desk.recover();
      expect(places(world)).toEqual([]);
      expect(await said(world)).toEqual([]);
      expect(world.sql.exec("SELECT count(*) AS n FROM reminders").one().n).toBe(0);
    })();
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 1000);
      world.sealer.unlock();
      world.sayFails = true;
      world.clock = dueAt + 20 * Minute;
      await world.desk.recover();
      expect(world.failures).toHaveLength(1);
      expect(places(world)).toEqual([]);
      expect(world.sql.exec("SELECT count(*) AS n FROM reminders WHERE owed_at IS NOT NULL").one().n).toBe(1);
      world.sayFails = false;
      world.clock = dueAt + 30 * Minute;
      await world.desk.due(world.clock);
      await world.desk.recover();
      const written = await said(world);
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({ at: dueAt + 30 * Minute });
      expect(written[0]?.text).toContain("(due");
    })();
  });

  it("is not kept for an alarm more than five minutes late", async () => {
    await inWorld(true, async (world) => {
      const dueAt = await set(world, Label, 30 * Minute);
      world.sealer.lock();
      await ring(world, dueAt + 6 * Minute);
      expect(places(world)).toEqual([]);
      expect(world.fired).toEqual([expect.objectContaining({ placed: false })]);
      world.sealer.unlock();
      world.clock = dueAt + 20 * Minute;
      await world.desk.recover();
      const [message] = await said(world);
      expect(message?.text).toContain("(due");
    })();
  });
  describe("a fired one-time reminder, and a repeat slept through", () => {
    const Day = 24 * 60 * Minute;
    const sealedOf = (world: World): string =>
      [...new Uint8Array(world.sql.exec("SELECT sealed FROM reminders").one().sealed as ArrayBuffer)].map((byte) => byte.toString(16)).join("");

    it("stays readable as fired, sealed as it was set, fires no more, and is deleted on the alarm once its time to be kept has run out", async () => {
      await inWorld(false, async (world) => {
        const dueAt = await set(world, Label, 30 * Minute);
        const sealed = sealedOf(world);
        await ring(world, dueAt + 1000);
        expect(await said(world)).toEqual([expect.objectContaining({ text: `Reminder: ${Label}` })]);
        expect(world.desk.lines()).toEqual([]);
        expect(world.desk.frame().reminders).toEqual([]);
        expect(world.desk.fired()).toEqual([{ id: expect.stringMatching(/^m-/), at: dueAt, zone: "UTC", text: Label }]);
        expect(sealedOf(world)).toBe(sealed);
        expect(world.wakes).toContain(dueAt + FIRED_KEPT_MS);
        await ring(world, dueAt + 6 * HOUR);
        expect(await said(world)).toHaveLength(1);
        expect(world.desk.fired()).toHaveLength(1);
        await ring(world, dueAt + FIRED_KEPT_MS);
        expect(world.desk.fired()).toEqual([]);
        expect(world.sql.exec("SELECT count(*) AS n FROM reminders").one().n).toBe(0);
        expect(await said(world)).toHaveLength(1);
      })();
    });

    it("is unreadable while the keys are away, listed once its message is written, and never deleted while its message is owed", async () => {
      await inWorld(false, async (world) => {
        const dueAt = await set(world, Label, 30 * Minute);
        world.sealer.lock();
        await ring(world, dueAt + 1000);
        expect(world.desk.fired()).toBe("unavailable");
        world.sealer.unlock();
        world.clock = dueAt + 20 * Minute;
        await world.desk.recover();
        expect(world.desk.fired()).toEqual([expect.objectContaining({ at: dueAt, text: Label })]);
      })();
      await inWorld(false, async (world) => {
        const dueAt = await set(world, Label, 30 * Minute);
        world.sealer.lock();
        await ring(world, dueAt + 1000);
        await ring(world, dueAt + FIRED_KEPT_MS + Minute);
        expect(world.sql.exec("SELECT count(*) AS n FROM reminders WHERE owed_at IS NOT NULL").one().n).toBe(1);
        world.sealer.unlock();
        await world.desk.recover();
        expect(await said(world)).toEqual([expect.objectContaining({ text: expect.stringContaining(`Reminder: ${Label}`) })]);
        expect(world.sql.exec("SELECT count(*) AS n FROM reminders").one().n).toBe(0);
      })();
    });

    it("a daily reminder slept through for days fires once, as its latest time: notified when that was minutes ago, its message naming that day", async () => {
      await inWorld(false, async (world) => {
        const first = await set(world, Label, 30 * Minute, "daily");
        const latest = first + 3 * Day;
        world.sealer.lock();
        await ring(world, latest + 10 * Minute);
        // Asked for a notification once: the latest time is ten minutes past, where the first, three days past, is too old to notify.
        expect(world.fired).toEqual([expect.objectContaining({ taken: true })]);
        expect(world.sql.exec("SELECT next, owed_at FROM reminders").one()).toEqual({ next: latest + Day, owed_at: latest });
        world.sealer.unlock();
        world.clock = latest + 20 * Minute;
        await world.desk.recover();
        const written = await said(world);
        expect(written).toHaveLength(1);
        expect(written[0]?.text).toContain("Dec 6");
        expect(written[0]?.text).not.toContain("Dec 3");
      })();
      await inWorld(false, async (world) => {
        const first = await set(world, Label, 30 * Minute, "daily");
        const latest = first + 3 * Day;
        await ring(world, latest + 10 * Minute);
        const written = await said(world);
        expect(written).toHaveLength(1);
        expect(written[0]?.text).toContain("Dec 6");
        expect(world.desk.lines()).toEqual([expect.objectContaining({ at: latest + Day })]);
      })();
    });
  });
});

describe("a reminder's place in the chat, end to end", { timeout: 60_000 }, () => {
  const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
  const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
  const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
  const intake = JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] });

  /** A person with a device, a reminder set in a turn, and the keys then let go and the alarm run. */
  async function awayWithReminder() {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const device = await connect(person.name, modes);
    const { id: _, ...session } = person.session(activationKeyOf(await device.open(0, REMINDERS_MINOR)));
    device.send(session);
    await device.drain();
    // A turn's first call is its intake plan.
    const scripted = scriptedModel(
      [{ text: [intake] }, { commands: [add(WORDS, 2 * HOUR)] }, { text: ["Set."] }],
      { text: ["Done."] },
      { answersIntake: true },
    );
    await say(device, scripted, "Remind me in two hours");
    await listedWith(device, 1);
    // The keys go once no device is connected (they stay while one is) and the object has no work left.
    await disconnect(person.name, [device]);
    let tries = 0;
    await vi.waitFor(
      async () => {
        tries += 1;
        expect(await runInDurableObject(stubOf(person.name), (instance) => instance.settleKeys(Date.now() + tries * (IDLE_TAIL_MS + 60_000)))).toBe(false);
      },
      { timeout: 20_000 },
    );
    const dueAt = await runInDurableObject(stubOf(person.name), async (instance, state) => {
      const due = Date.now() - 1000;
      state.storage.sql.exec("UPDATE reminder_notices SET fire_at = ?", due);
      state.storage.sql.exec("UPDATE reminders SET next = ? WHERE state = 'active'", due);
      await instance.alarm();
      return due;
    });
    return { person, device, dueAt, modes };
  }

  const placesOf = (name: string) =>
    runInDurableObject(
      stubOf(name),
      (_instance, state) =>
        state.storage.sql.exec("SELECT seq, at FROM transcript WHERE waiting = 1 AND length(sealed) = 0").toArray() as { seq: number; at: number }[],
    );

  it("keeps the message's place at the due time with every device away, and a device that comes later gets it there once, without 'due'", async () => {
    const { person, dueAt } = await awayWithReminder();
    expect(await placesOf(person.name)).toEqual([{ seq: expect.any(Number), at: dueAt }]);
    const [place] = await placesOf(person.name);
    // A device comes back well after the due time: it is told the message at the place's seq and time, once.
    const again = await connect(person.name, modes);
    const { id: _, ...session } = person.session(activationKeyOf(await again.open(0, REMINDERS_MINOR)));
    again.send(session);
    await vi.waitFor(() => expect(again.arrivals.some(({ frame }) => JSON.stringify(frame).includes(`Reminder: ${WORDS}`))).toBe(true), { timeout: 8000 });
    await again.drain();
    const told = again.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.text.includes(`Reminder: ${WORDS}`) ? [frame] : []));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ seq: place?.seq, at: dueAt });
    expect(told[0]?.text).not.toContain("(due");
    expect(await placesOf(person.name)).toEqual([]);
  });
});
