// A Vault request is a durable card: sealed in the object's storage for a day, still there after a restart, shown to a device that syncs later, pushed to the person's
// phones, the task that asked parked on it as on an approval, and how it ends told to that task or to the turns' inbox. A device that cannot confirm never ends it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import {
  MAX_OPEN_VAULT_REQUESTS_KEPT,
  VAULT_REQUEST_KEPT_MS,
  VAULT_SHEET_MINOR,
  type VaultAnswerFrame,
  type VaultAsk,
  type VaultRequestFrame,
} from "@sylo/protocol/client/vault-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ask } from "./notifier.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";
import { disconnectAll } from "./test-disconnect.ts";
import { VaultRequestStore } from "./vault-request-store.ts";
import { type VaultKept, VaultRequestDesk } from "./vault-requests.ts";

const LOGIN: VaultAsk = { what: "login", op: "add", site: "netflix.com", username: "sam@example.com" };
const phone = {} as WebSocket;

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// The object's turns and tasks call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/**
 * A sealer that holds the keys while `held` says so, and fails its next `sealFails` seals: the context is part of what opens it, so a blob moved to another
 * record never opens.
 */
function sealer(held: { now: boolean; sealFails?: number } = { now: true }) {
  const mark = (ctx: object): string => JSON.stringify(ctx);
  const locked = (): void => {
    if (!held.now) {
      throw new Error("no keys");
    }
  };
  return {
    get unlocked(): boolean {
      return held.now;
    },
    seal: (ctx: object, plaintext: Uint8Array): Uint8Array => {
      locked();
      if ((held.sealFails ?? 0) > 0) {
        held.sealFails = (held.sealFails ?? 0) - 1;
        throw new Error("seal failed");
      }
      return new TextEncoder().encode(`${mark(ctx)}|${new TextDecoder().decode(plaintext)}`);
    },
    open: (ctx: object, envelope: Uint8Array): Uint8Array => {
      locked();
      const text = new TextDecoder().decode(envelope);
      const head = `${mark(ctx)}|`;
      if (!text.startsWith(head)) {
        throw new Error("wrong context");
      }
      return new TextEncoder().encode(text.slice(head.length));
    },
  };
}

async function inObject(run: (sql: SqlStorage) => Promise<void>): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    await run(state.storage.sql);
  });
}

/** One life of the object's desk over `sql`: a second call is the same storage after a restart. */
function life(
  sql: SqlStorage,
  options: {
    devices?: number;
    clock?: { now: number };
    runEnded?: boolean;
    unsealable?: boolean;
    /** Whether the keys are held, which a test can turn off and on. */
    held?: { now: boolean; sealFails?: number };
    /** Where a failure the desk reports goes: thrown, unless a test takes it. */
    failed?: (error: unknown) => void;
    connected?: () => WebSocket[];
    kindOf?: (socket: WebSocket) => "phone" | "computer";
  } = {},
) {
  const clock = options.clock ?? { now: 5_000_000 };
  const told: ServerFrame[] = [];
  const pushed: Ask[] = [];
  const parked: { runId: string; requestId: string }[] = [];
  const toRun: { runId: string; text: string }[] = [];
  const wakes: number[] = [];
  const state = { turns: 0 };
  const store = new VaultRequestStore(
    sql,
    options.unsealable === true
      ? {
          ...sealer(),
          seal: () => {
            throw new Error("no keys");
          },
        }
      : sealer(options.held),
  );
  const kept: VaultKept = {
    store,
    park: async (runId, requestId) => {
      parked.push({ runId, requestId });
      return true;
    },
    toRun: async (runId, text) => {
      toRun.push({ runId, text });
      return options.runEnded !== true;
    },
    toTurns: () => {
      state.turns += 1;
    },
    wakeAt: (at) => void wakes.push(at),
    failed: (error) => {
      if (options.failed === undefined) {
        throw error;
      }
      options.failed(error);
    },
  };
  const desk = new VaultRequestDesk({
    now: () => clock.now,
    broadcast: (frame) => void told.push(frame),
    sendTo: () => undefined,
    devices: () => options.connected?.() ?? Array.from({ length: options.devices ?? 1 }, () => phone),
    browsers: () => 0,
    kindOf: (socket) => options.kindOf?.(socket) ?? "phone",
    notify: (ask) => void pushed.push(ask as Ask),
    setLevel: async () => true,
    audited: () => undefined,
    changed: () => undefined,
    log: () => undefined,
    kept,
  });
  return { desk, store, told, pushed, parked, toRun, wakes, state, clock };
}

const answer = (requestId: string, outcome: VaultAnswerFrame["outcome"] = "done"): VaultAnswerFrame => ({ type: "vault_answer", requestId, outcome });
const opened = (frames: readonly ServerFrame[]): VaultRequestFrame[] =>
  frames.filter((frame): frame is VaultRequestFrame => frame.type === "vault_request" && frame.state === "open");
const FROM = { kind: "phone", minor: VAULT_SHEET_MINOR } as const;

describe("the Vault request is a durable card", () => {
  it("keeps a day, pushes, and survives a restart: the device that syncs afterwards is shown it", async () => {
    await inObject(async (sql) => {
      const first = life(sql);
      const told = await first.desk.ask(LOGIN, { from: FROM, thread: "side-1" });
      expect(told).toMatchObject({ reason: "opened" });
      const [frame] = opened(first.told);
      expect(frame?.expires).toBe(first.clock.now + VAULT_REQUEST_KEPT_MS);
      expect(first.pushed).toHaveLength(1);
      expect(first.wakes).toContain(first.clock.now + VAULT_REQUEST_KEPT_MS);
      // What is stored holds no word of what it names in the open, only sealed.
      expect(
        JSON.stringify(
          sql
            .exec("SELECT * FROM approval_cards")
            .toArray()
            .map((row) => ({ ...row, sealed: undefined })),
        ),
      ).not.toContain("netflix");
      // The object restarts: a new desk over the same storage, once keys came.
      const second = life(sql, { clock: first.clock });
      expect(second.desk.syncFrames()).toEqual([]);
      second.desk.recover();
      expect(second.desk.syncFrames()).toEqual([frame]);
      expect(second.pushed).toHaveLength(1);
      expect(await second.desk.answer(phone, answer(frame?.requestId ?? ""), "dev-1")).toBe("taken");
      expect(second.state.turns).toBe(1);
      const [outcome] = await second.desk.outcomes.pending();
      expect(outcome?.text).toContain("finished saving a login for netflix.com");
      expect(outcome?.thread).toBe("side-1");
      expect(outcome?.text).not.toContain("sam@example.com");
      await second.desk.outcomes.consume(outcome ? [outcome.id] : []);
      expect(await second.desk.outcomes.pending()).toEqual([]);
    });
  });

  it("parks a task on it and tells the task how it ended, with no turn started", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      const told = await lab.desk.ask(LOGIN, { runId: "run-1" });
      expect(told).toMatchObject({ reason: "opened", parked: true });
      const [frame] = opened(lab.told);
      expect(lab.parked).toEqual([{ runId: "run-1", requestId: frame?.requestId }]);
      expect(frame?.runId).toBe("run-1");
      await lab.desk.answer(phone, answer(frame?.requestId ?? ""), "dev-1");
      await vi.waitFor(() => expect(lab.toRun).toHaveLength(1));
      expect(lab.toRun[0]?.text).toContain("finished saving a login for netflix.com");
      expect(lab.state.turns).toBe(0);
      expect(await lab.desk.outcomes.pending()).toEqual([]);
    });
  });

  it("a device that can't confirm it leaves the card open for another device, whose yes ends it", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      const told = await lab.desk.ask({ what: "login", op: "add", site: "netflix.com" }, { runId: "run-1" });
      expect(told).toMatchObject({ reason: "opened", parked: true });
      const [frame] = opened(lab.told);
      const requestId = frame?.requestId ?? "";
      expect(await lab.desk.answer(phone, answer(requestId, "unable"), "dev-1")).toBe("taken");
      // every device connected said it can't, and the request still stands: nothing ends it, nothing is told to the task
      expect(lab.toRun).toEqual([]);
      expect(lab.told.some((each) => each.type === "vault_request" && each.requestId === requestId && each.state === "closed")).toBe(false);
      expect(lab.store.open()).toHaveLength(1);
      const other = {} as WebSocket;
      expect(await lab.desk.answer(other, answer(requestId), "dev-2")).toBe("taken");
      await vi.waitFor(() => expect(lab.toRun).toHaveLength(1));
      expect(lab.toRun[0]?.text).toContain("finished saving a login for netflix.com");
      expect(lab.toRun[0]?.text).not.toMatch(/fingerprint|screen lock/u);
    });
  });

  it("a typed password's Add a login opens as a kept, pushed card even when every connected device already said it can't confirm", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      await lab.desk.ask(LOGIN, { from: FROM });
      const [first] = opened(lab.told);
      await lab.desk.answer(phone, answer(first?.requestId ?? "", "unable"), "dev-1");
      const before = lab.pushed.length;
      const away = await lab.desk.ask(LOGIN, { from: FROM, returnsOnOpen: true, decidesFirst: true, message: 7 });
      expect(away).toMatchObject({ reason: "opened", sent: true });
      expect(opened(lab.told)).toHaveLength(2);
      expect(lab.pushed.length).toBe(before + 1);
      expect(lab.store.open()).toHaveLength(2);
    });
  });

  it("a desktop-class device that cannot confirm (whatever its operating system: the desk knows only the class and its own answer) leaves a task's card open and pushed, and a phone that connects later is shown it and completes it", async () => {
    await inObject(async (sql) => {
      const desktop = {} as WebSocket;
      const connected: WebSocket[] = [desktop];
      const lab = life(sql, { connected: () => connected, kindOf: (socket) => (socket === desktop ? "computer" : "phone") });
      expect(await lab.desk.ask(LOGIN, { runId: "run-1" })).toMatchObject({ reason: "opened", parked: true });
      const [frame] = opened(lab.told);
      const requestId = frame?.requestId ?? "";
      expect(lab.pushed).toHaveLength(1);
      // no Touch ID, no Windows Hello, no passkey check on it: it answers it cannot, and that ends nothing
      expect(await lab.desk.answer(desktop, answer(requestId, "unable"), "desk-1")).toBe("taken");
      expect(lab.toRun).toEqual([]);
      expect(lab.store.open()).toHaveLength(1);
      // the phone connects afterwards: its sync shows it the open request, and its yes completes the work
      connected.push(phone);
      expect(lab.desk.syncFrames().map((each) => each.requestId)).toEqual([requestId]);
      expect(await lab.desk.answer(phone, answer(requestId), "phone-1")).toBe("taken");
      await vi.waitFor(() => expect(lab.toRun).toHaveLength(1));
      expect(lab.toRun[0]?.text).toContain("finished saving a login for netflix.com");
    });
  });

  it("a restart after the request's day shows it to no device and pushes nothing, and ends it expired", async () => {
    await inObject(async (sql) => {
      const first = life(sql);
      await first.desk.ask(LOGIN, { from: FROM });
      const clock = { now: first.clock.now + VAULT_REQUEST_KEPT_MS + 1 };
      const second = life(sql, { clock });
      second.desk.recover();
      expect(second.desk.syncFrames()).toEqual([]);
      expect(second.pushed).toEqual([]);
      expect(second.store.open()).toHaveLength(0);
      expect(second.state.turns).toBe(1);
    });
  });

  it("an end a failed turn took is put back for the next turn", async () => {
    await inObject(async (sql) => {
      const lab = life(sql, { runEnded: true });
      await lab.desk.ask({ what: "card", op: "add" }, { runId: "run-2" });
      const [frame] = opened(lab.told);
      await lab.desk.answer(phone, answer(frame?.requestId ?? "", "declined"), "dev-1");
      const [outcome] = await lab.desk.outcomes.pending();
      await lab.desk.outcomes.consume(outcome ? [outcome.id] : []);
      expect(await lab.desk.outcomes.pending()).toEqual([]);
      expect(await lab.desk.outcomes.restore?.(outcome ? [outcome.id] : [])).toEqual(outcome ? [outcome.id] : []);
      expect(await lab.desk.outcomes.pending()).toHaveLength(1);
    });
  });

  it("a task is parked only on a request that is kept: a request that could not be sealed ends in memory and the task is not left waiting", async () => {
    await inObject(async (sql) => {
      const lab = life(sql, { unsealable: true });
      const told = await lab.desk.ask(LOGIN, { runId: "run-1" });
      expect(told).toMatchObject({ reason: "opened" });
      expect(told).not.toHaveProperty("parked");
      expect(lab.parked).toEqual([]);
    });
  });

  it("a task that ended first has the end read by the turns, which start the follow-up", async () => {
    await inObject(async (sql) => {
      const lab = life(sql, { runEnded: true });
      await lab.desk.ask({ what: "card", op: "add" }, { runId: "run-2" });
      const [frame] = opened(lab.told);
      await lab.desk.answer(phone, answer(frame?.requestId ?? "", "declined"), "dev-1");
      await vi.waitFor(() => expect(lab.state.turns).toBe(1));
      const [outcome] = await lab.desk.outcomes.pending();
      expect(outcome?.text).toContain("said no to saving a card");
    });
  });

  it("ends expired after a day and tells the parked task so", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      await lab.desk.ask(LOGIN, { runId: "run-3" });
      lab.clock.now += VAULT_REQUEST_KEPT_MS - 1;
      lab.desk.expireDue();
      expect(lab.desk.openCount).toBe(1);
      lab.clock.now += 1;
      lab.desk.expireDue();
      expect(lab.desk.openCount).toBe(0);
      await vi.waitFor(() => expect(lab.toRun).toHaveLength(1));
      expect(lab.toRun[0]?.text).toContain("didn't answer");
    });
  });

  it("opens, and pushes, with no device connected, and does not refuse a second one while one is open", async () => {
    await inObject(async (sql) => {
      const lab = life(sql, { devices: 0 });
      expect(await lab.desk.ask(LOGIN, {})).toMatchObject({ reason: "opened", sent: true });
      expect(await lab.desk.ask({ what: "autonomy", level: "conservative" }, {})).toMatchObject({ reason: "opened" });
      expect(lab.desk.openCount).toBe(2);
      expect(lab.pushed).toHaveLength(2);
      for (let more = 2; more < MAX_OPEN_VAULT_REQUESTS_KEPT; more += 1) {
        await lab.desk.ask({ what: "card", op: "add" }, {});
      }
      expect(await lab.desk.ask({ what: "card", op: "add" }, {})).toBe("busy");
    });
  });

  it("withdrawing a task's request tells nobody", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      await lab.desk.ask(LOGIN, { runId: "run-4" });
      lab.desk.closeRun("run-4");
      await Promise.resolve();
      expect(lab.toRun).toEqual([]);
      expect(lab.state.turns).toBe(0);
      expect(await lab.desk.outcomes.pending()).toEqual([]);
    });
  });
});

describe("the confirmation of a login your Sylo makes (a durable `make` card)", () => {
  it("opens one kept, pushed card for the run and site, waits on it, and spends the grant once its device answers done", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      const first = lab.desk.make("example.com", "run-1", "ana@example.com");
      const again = lab.desk.make("example.com", "run-1", "ana@example.com");
      const [frame] = opened(lab.told);
      expect(opened(lab.told)).toHaveLength(1);
      expect(frame?.ask).toEqual({ what: "login", op: "make", site: "example.com", username: "ana@example.com" });
      expect(frame?.runId).toBe("run-1");
      expect(lab.pushed).toHaveLength(1);
      // the push says only that something waits: never the site or the account
      expect(JSON.stringify(lab.pushed[0]?.title)).not.toMatch(/example|ana/u);
      expect(await lab.desk.answer(phone, answer(frame?.requestId ?? ""), "dev-1")).toBe("taken");
      expect(await first).toBe("done");
      expect(await again).toBe("done");
      // nothing is told to the task or the turns: the wait is the make
      expect(lab.toRun).toEqual([]);
      expect(lab.state.turns).toBe(0);
      // the grant is spent: another make for the pair needs a card of its own
      void lab.desk.make("example.com", "run-1", undefined);
      expect(opened(lab.told)).toHaveLength(2);
    });
  });

  it("a confirmation that stood while the object slept is used once, with no second card", async () => {
    await inObject(async (sql) => {
      const before = life(sql);
      void before.desk.make("example.com", "run-1", undefined);
      const [frame] = opened(before.told);
      // the answer is kept done, but nothing was waiting to spend it: the wait died with the object
      before.store.settle(frame?.requestId ?? "", "done", before.clock.now, true);
      const after = life(sql, { clock: before.clock });
      after.desk.recover();
      expect(await after.desk.make("example.com", "run-1", undefined)).toBe("done");
      expect(opened(after.told)).toEqual([]);
      void after.desk.make("example.com", "run-1", undefined);
      expect(opened(after.told)).toHaveLength(1);
    });
  });

  it("is for its own run and site: another site's or run's confirmation is not used", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      void lab.desk.make("example.com", "run-1", undefined);
      const [frame] = opened(lab.told);
      await lab.desk.answer(phone, answer(frame?.requestId ?? ""), "dev-1");
      void lab.desk.make("other.example", "run-1", undefined);
      void lab.desk.make("example.com", "run-2", undefined);
      expect(opened(lab.told)).toHaveLength(3);
    });
  });

  it("ends declined with the person's no, stays open for another device after one says it can't, and survives a restart", async () => {
    await inObject(async (sql) => {
      const lab = life(sql);
      const ended = lab.desk.make("example.com", "run-1", undefined);
      const [frame] = opened(lab.told);
      const requestId = frame?.requestId ?? "";
      expect(await lab.desk.answer(phone, answer(requestId, "unable"), "dev-1")).toBe("taken");
      expect(lab.store.open()).toHaveLength(1);
      const restarted = life(sql, { clock: lab.clock });
      restarted.desk.recover();
      expect(restarted.desk.syncFrames().map((each) => each.requestId)).toEqual([requestId]);
      expect(await restarted.desk.answer({} as WebSocket, answer(requestId, "declined"), "dev-2")).toBe("taken");
      expect(lab.store.open()).toHaveLength(0);
      void ended;
    });
  });
});

describe("a kept request while the object still counts as ready after the session's keys ran out", () => {
  it("ends expired on every device at its time, and its end is written and told to the parked task at the next keys, once", async () => {
    await inObject(async (sql) => {
      const held = { now: true };
      const lab = life(sql, { held });
      await lab.desk.ask(LOGIN, { runId: "run-3" });
      held.now = false;
      lab.clock.now += VAULT_REQUEST_KEPT_MS;
      expect(() => lab.desk.expireDue()).not.toThrow();
      expect(lab.desk.openCount).toBe(0);
      expect(lab.told.at(-1)).toMatchObject({ type: "vault_request", state: "expired" });
      expect(lab.toRun).toEqual([]);
      // A session that comes while the object is ready runs the desk's recover.
      held.now = true;
      lab.desk.recover();
      await vi.waitFor(() => expect(lab.toRun).toHaveLength(1));
      expect(lab.toRun[0]?.text).toContain("didn't answer");
      expect(lab.store.open()).toEqual([]);
      // Never taken up again as open: shown to no device, pushed to no phone.
      expect(lab.desk.syncFrames()).toEqual([]);
      expect(lab.pushed).toHaveLength(1);
      lab.desk.recover();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(lab.toRun).toHaveLength(1);
    });
  });

  it("an end whose write fails stays owed: it is written at a later recover, and its row is never taken up again as open", async () => {
    await inObject(async (sql) => {
      const held: { now: boolean; sealFails?: number } = { now: true };
      const failures: unknown[] = [];
      const lab = life(sql, { held, failed: (error) => void failures.push(error) });
      await lab.desk.ask(LOGIN, { runId: "run-4" });
      const [frame] = opened(lab.told);
      held.now = false;
      await lab.desk.answer(phone, answer(frame?.requestId ?? "", "declined"), "dev-1");
      held.now = true;
      // The end can't be sealed for this recover.
      held.sealFails = 1;
      lab.desk.recover();
      expect(failures).toHaveLength(1);
      expect(lab.desk.syncFrames()).toEqual([]);
      expect(lab.toRun).toEqual([]);
      lab.desk.recover();
      await vi.waitFor(() => expect(lab.toRun).toHaveLength(1));
      expect(lab.toRun[0]?.text).toContain("said no");
      expect(lab.store.open()).toEqual([]);
      expect(lab.desk.syncFrames()).toEqual([]);
    });
  });

  it("a make its device confirmed then spends the confirmation once its end is written: another make for the pair needs a card of its own", async () => {
    await inObject(async (sql) => {
      const held = { now: true };
      const lab = life(sql, { held });
      const making = lab.desk.make("example.com", "run-1", undefined);
      const [frame] = opened(lab.told);
      held.now = false;
      expect(await lab.desk.answer(phone, answer(frame?.requestId ?? ""), "dev-1")).toBe("taken");
      expect(await making).toBe("done");
      held.now = true;
      lab.desk.recover();
      expect(lab.store.open()).toEqual([]);
      void lab.desk.make("example.com", "run-1", undefined);
      expect(opened(lab.told)).toHaveLength(2);
    });
  });
});

describe("a task's kept request whose day ends after the session ran out, while your Sylo was still awake", () => {
  it("tells the task it ended expired at the next session, one that only replays", { timeout: 40_000 }, async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const task = readingModel((_results, call) => (call === 1 ? { commands: ["sylo vault login-add --site example.com"] } : { text: ["Told."] }));
    model.streamFn = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Login' --brief 'Save their example.com login for them.'"] }, { text: ["On it."] }]),
      task,
    );
    const device = await connect(person.name, env, "phone");
    const opening = await device.open(0, PROTOCOL_MINOR);
    const found = opening.find((frame) => frame.type === "welcome" || frame.type === "rekey");
    const activationKey = (found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined) ?? "";
    // A session that ends a few seconds from now, as an hour's does when it runs out.
    const ends = Date.now() + 8000;
    const { id: _, ...short } = person.session(activationKey, { exp: ends });
    device.send(short);
    await device.drain();
    device.send({ type: "send", clientMessageId: "m-1", text: "Add a login for example.com for me." });
    await device.until((frame) => frame.type === "vault_request" && frame.state === "open", 15_000);
    await disconnectAll(person.name);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, ends - Date.now()) + 200));
    // Its day ends before the awake timer next looks at the keys: the object still counts as ready, with no key to seal how it ended.
    vi.setSystemTime(Date.now() + VAULT_REQUEST_KEPT_MS + 1000);
    await runInDurableObject(syloStub(env, person.name), async (instance) => {
      await instance.alarm();
    });
    vi.useRealTimers();
    expect(task.calls).toHaveLength(1);
    const again = await connect(person.name, env, "phone");
    const { id: __, ...session } = person.session(activationKey);
    await again.open(0, PROTOCOL_MINOR);
    again.send(session);
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThanOrEqual(2), { timeout: 15_000 });
    expect(JSON.stringify(task.calls[1]?.messages)).toContain("didn't answer the request");
    const states = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
      state.storage.sql
        .exec("SELECT state FROM approval_cards WHERE kind = 'vault'")
        .toArray()
        .map((row) => String(row.state)),
    );
    expect(states).toEqual(["expired"]);
  });
});
