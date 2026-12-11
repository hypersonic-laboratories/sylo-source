import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { recordedWords } from "@sylo/loop/person-record";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { describe, expect, it, vi } from "vitest";
import worker, { type EdgeEnv } from "./main.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// A turn in progress calls a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const USERS = ["hana", "igor", "jun", "kai", "lena", "mira", "noor"] as const;
type User = (typeof USERS)[number];

function tokenOf(userId: User): string {
  return `${userId}-reset-test-token`.padEnd(36, "0");
}

const DEV_TOKENS = JSON.stringify(Object.fromEntries(USERS.map((userId) => [tokenOf(userId), userId])));

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return { ...env, DEV_TOKENS, ...overrides };
}

function resetRequest(authorization?: string, method = "POST"): Request {
  return new Request("https://edge.example.com/dev/reset", { method, ...(authorization === undefined ? {} : { headers: { authorization } }) });
}

function reset(userId: User): Promise<Response> {
  return worker.fetch(resetRequest(`Bearer ${tokenOf(userId)}`), edgeEnv());
}

interface Held {
  readonly said: readonly string[];
  readonly notes: number;
  readonly pending: number;
  readonly checkpoint: boolean;
  readonly alarm: number | null;
  readonly userId: string | undefined;
}

// How long a Sylo may take to come back from a reset: room for a machine busy with other work, as the devices' waits have.
const RESTART_MS = 5000;

function read(userId: User): Promise<Held> {
  return runInDurableObject(syloStub(env, userId), async (instance, state) => {
    const store = new PlainStore(state.storage, "local");
    return {
      said: (await store.transcript.latest(0, 100)).map((message) => recordedWords(message)),
      notes: (await store.notes.list({ limit: 50, offset: 0 })).length,
      pending: (await store.queue.pending()).length,
      checkpoint: (await store.checkpoints.get(FRONT_TURN_KEY)) !== undefined,
      alarm: await state.storage.getAlarm(),
      userId: instance.userId,
    };
  });
}

/**
 * What a Sylo holds. Retried while the object restarts from a reset: a call that reaches the aborted instance is refused with the abort's own
 * error (workerd's `broken.outputGateBroken`), which is what a wait that runs out rethrows.
 */
function held(userId: User): Promise<Held> {
  return vi.waitFor(() => read(userId), { timeout: RESTART_MS });
}

/**
 * A Sylo with a message from its person, a note and an alarm set, and a device still connected. Only with no model does the message stay
 * waiting: its batch closes on a timer, which on a busy machine comes due before the alarm here replaces it.
 */
async function filled(userId: User): Promise<Device> {
  const device = await connect(userId);
  await device.open();
  // The object's first alarm has begun, so only an alarm can drive the message that waits: until then a Sylo drives its own work (`restart-drive.test.ts`).
  await runInDurableObject(syloStub(env, userId), (instance) => instance.alarm());
  device.send({ type: "send", clientMessageId: "hi", text: "Hi" });
  await device.until((frame) => frame.type === "ack");
  await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    await new PlainStore(state.storage, "local").notes.add("Dentist on Friday", Date.now(), { outside: false });
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  return device;
}

const EMPTY: Held = { said: [], notes: 0, pending: 0, checkpoint: false, alarm: null, userId: undefined };

/** Waits for the Sylo to have restarted from its reset, holding nothing. One wait, so no inner one's budget cuts the other short. */
function emptied(userId: User): Promise<void> {
  return vi.waitFor(async () => expect(await read(userId)).toEqual(EMPTY), { timeout: RESTART_MS });
}

function use(scripted: ScriptedModel | undefined): ScriptedModel | undefined {
  model.streamFn = scripted?.streamFn;
  return scripted;
}

describe("resetting a dev user's Sylo", () => {
  it("clears the caller's own Sylo, closes its connections as for a restart, and leaves everyone else's alone", async () => {
    use(undefined);
    const hana = await filled("hana");
    const igor = await filled("igor");
    expect((await reset("hana")).status).toBe(204);
    const closed = await hana.closed;
    expect([closed.code, closed.reason]).toEqual([1001, "reset"]);
    await emptied("hana");
    expect(await held("igor")).toMatchObject({ said: ["Hi"], notes: 1, pending: 1, userId: "igor" });
    // Still connected: the queued ping is answered.
    await igor.drain();
    igor.close(1000);
  });

  it("gives a device that reconnects the empty thread, as from a server whose transcript was reset", { timeout: 40_000 }, async () => {
    // A turn for the message filled() sends would take the reply meant for the one below.
    use(undefined);
    await filled("jun");
    use(scriptedModel([{ text: ["Hello."] }]));
    expect((await reset("jun")).status).toBe(204);
    await emptied("jun");
    const again = await connect("jun");
    const sync = await again.open(1);
    expect(sync[0]).toMatchObject({ type: "welcome", latestSeq: 0 });
    expect(sync.filter((frame) => frame.type === "message")).toEqual([]);
    again.send({ type: "send", clientMessageId: "fresh", text: "Hello again" });
    expect((await again.until((frame) => frame.type === "ack")).frame).toMatchObject({ seq: 1 });
    // The turn the message starts ends here, so it can't call a later test's model.
    expect((await again.until((frame) => frame.type === "message" && frame.from === "sylo", 20_000)).frame).toMatchObject({ seq: 2, text: "Hello." });
    again.close(1000);
  });

  it("ends a turn in progress, and nothing of it comes back", { timeout: 40_000 }, async () => {
    const stalled = use(scriptedModel([{ text: [`${PAST_HOLD}Let me think about`], stall: true }]));
    const device = await connect("kai");
    await device.open(0, CAPS_MINOR, "test/1.0", ["delta_replace"]);
    device.send({ type: "send", clientMessageId: "think", text: "Plan my week" });
    await device.until((frame) => frame.type === "delta", 20_000);
    expect(await held("kai")).toMatchObject({ checkpoint: true });
    expect((await reset("kai")).status).toBe(204);
    await emptied("kai");
    const again = await connect("kai");
    const sync = await again.open();
    expect(sync.find((frame) => frame.type === "presence")).toMatchObject({ state: "idle" });
    expect(sync.some((frame) => frame.type === "delta")).toBe(false);
    expect(stalled?.calls).toHaveLength(1);
    again.close(1000);
  });

  it("takes only a POST with a good dev token", async () => {
    use(undefined);
    await filled("lena");
    const token = tokenOf("lena");
    const refused = [
      undefined,
      "",
      "Bearer",
      "Bearer ",
      `Bearer ${token.slice(0, -1)}`,
      `Bearer ${token}0`,
      `bearer ${token}`,
      `Basic ${token}`,
      `Bearer ${token} x`,
    ];
    for (const authorization of refused) {
      const response = await worker.fetch(resetRequest(authorization), edgeEnv());
      expect(response.status).toBe(401);
      expect(await response.text()).toBe("Unauthorized\n");
    }
    const got = await worker.fetch(resetRequest(`Bearer ${token}`, "GET"), edgeEnv());
    expect(got.status).toBe(405);
    expect(got.headers.get("allow")).toBe("POST");
    const { DEV_TOKENS: _tokens, ...unbound } = edgeEnv();
    expect((await worker.fetch(resetRequest(`Bearer ${token}`), unbound)).status).toBe(401);
    expect(await held("lena")).toMatchObject({ said: ["Hi"], notes: 1, userId: "lena" });
  });

  it("doesn't exist in production, or anywhere it can't tell where it runs, even with dev tokens bound", async () => {
    use(undefined);
    await filled("mira");
    const { SYLO_ENV: _known, ...unmarked } = edgeEnv();
    for (const deployment of [edgeEnv({ SYLO_ENV: "production" }), edgeEnv({ SYLO_ENV: "Production" }), edgeEnv({ SYLO_ENV: "development" }), unmarked]) {
      const response = await worker.fetch(resetRequest(`Bearer ${tokenOf("mira")}`), deployment);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not found\n");
    }
    expect(await held("mira")).toMatchObject({ said: ["Hi"], notes: 1, userId: "mira" });
  });

  it("is refused by a Sylo the name doesn't belong to", async () => {
    use(undefined);
    await filled("noor");
    const noor = syloStub(env, "noor");
    expect(await noor.clearForDev("hana")).toBe("refused");
    await noor.restartForDev("hana");
    expect(await held("noor")).toMatchObject({ said: ["Hi"], notes: 1, userId: "noor" });
  });
});
