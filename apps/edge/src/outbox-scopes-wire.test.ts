// The outbox sends each scope's records under an intent that names it (backend API spec, rules 37 to 40 and 62), end to end in workerd: a song kept under `files` waits
// for an intent naming `files` and holds up nothing of the conversation, whose changesets go under the session's, and the backend is sent no changeset that mixes them.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { scriptedModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Sylo, syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as unknown }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

const FAKE_SONG_MS = 20_000;

afterEach(() => {
  vi.restoreAllMocks();
});

interface Change {
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly envelope?: string;
}

interface Wire {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  /** The connection now, a new one after `reconnect`. */
  device: Device;
  /** The scopes each changeset posted named, in the order they were posted. */
  readonly posted: string[][];
  /** The scopes whose changesets the backend can't take now, and the kinds whose changesets it never answers. */
  readonly shut: Set<string>;
  readonly hung: Set<string>;
  /** The scopes whose changesets the backend has no room for. */
  readonly full: Set<string>;
  /** The account's heads as the backend serves them: spoilt ones don't verify, and `parted, then none` serves those and nothing when the whole chain is asked for. */
  heads: "as they are" | "spoilt" | "parted, then none";
  /** The records another hand moves on before each changeset that carries them, so that it conflicts. */
  readonly moving: Set<string>;
  /** How many changesets conflicted for them. */
  conflicted: number;
  /** What the backend refused for good, by its code. */
  readonly refused: string[];
  reconnect(): Promise<void>;
  /** Sends a session naming the conversation and `core`, or a sub-intent naming `files`. */
  sign(what: "session" | "files", scopes?: readonly { readonly scope: string; readonly epoch: number }[]): Promise<void>;
  say(text: string): void;
  messages(): string[];
}

async function wire(): Promise<Wire> {
  model.streamFn = scriptedModel([{ text: ["Noted."] }, { text: ["Noted."] }, { text: ["Noted."] }]).streamFn;
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  const backend = new TestBackend(person);
  const posted: string[][] = [];
  const shut = new Set<string>();
  const hung = new Set<string>();
  const full = new Set<string>();
  const moving = new Set<string>();
  const refused: string[] = [];
  // The backend's rule 33: a put sealed to an epoch that is no longer its scope's current one refuses its changeset.
  const isOld = (scope: string, envelope: string): boolean => {
    const read = person.crypto.decodeObject("envelope", decodeBase64url(envelope) ?? new Uint8Array());
    const kid = read.ok ? read.object.kid : undefined;
    const current = person.chain.currentEpoch(scope, Date.now());
    return kid instanceof Uint8Array && current.ok && encodeBase64url(kid) !== encodeBase64url(current.kid);
  };
  const refusalOf = (changes: readonly Change[]): Response | undefined => {
    if (changes.some((change) => shut.has(change.scope))) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    if (changes.some((change) => full.has(change.scope))) {
      return Response.json({ error: "quota_exceeded" }, { status: 413 });
    }
    if (changes.some((change) => change.envelope !== undefined && isOld(change.scope, change.envelope))) {
      refused.push("wrong_epoch");
      return Response.json({ error: "wrong_epoch" }, { status: 400 });
    }
    const conflicts = changes.flatMap((change, index) => (moving.has(change.id) ? [{ index, version: change.version + 1 }] : []));
    if (conflicts.length > 0) {
      w.conflicted += 1;
      return Response.json({ error: "version_conflict", conflicts }, { status: 409 });
    }
    return undefined;
  };
  const headsFrom = (from: number): Response | undefined => {
    if (shut.has("bundle") || (w.heads === "parted, then none" && from === 0)) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    // Its signature is broken, so it extends nothing.
    const spoil = (head: Uint8Array) => head.map((byte, index) => (index === head.length - 1 ? byte ^ 1 : byte));
    return w.heads === "as they are" ? undefined : Response.json({ heads: person.heads.slice(from).map((head) => encodeBase64url(spoil(head))) });
  };
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return real(input, init);
    }
    if (request.method === "POST" && new URL(request.url).pathname === "/v1/changesets") {
      const { changes } = (await request.clone().json()) as { readonly changes: readonly Change[] };
      posted.push([...new Set(changes.map((change) => change.scope))].sort());
      if (changes.some((change) => hung.has(change.kind))) {
        return new Promise(() => undefined);
      }
      const refusal = refusalOf(changes);
      if (refusal !== undefined) {
        return refusal;
      }
    }
    const url = new URL(request.url);
    const heads = url.pathname === "/v1/bundle" ? headsFrom(Number(url.searchParams.get("from") ?? "0")) : undefined;
    return heads ?? backend.handle(request);
  });
  // The stand-in for the song service answers after 20 seconds, as the service would: at once here.
  const later = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => later(run, ms === FAKE_SONG_MS ? 0 : ms)) as never);
  let welcome: Extract<ServerFrame, { type: "welcome" }> | undefined;
  const greet = async (): Promise<Device> => {
    const device = await connect(person.name, modes as never);
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["music"] } as never);
    welcome = (await device.drain()).find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
    return device;
  };
  let said = 0;
  const w: Wire = {
    person,
    backend,
    device: await greet(),
    posted,
    shut,
    hung,
    full,
    heads: "as they are",
    moving,
    conflicted: 0,
    refused,
    async reconnect() {
      w.device = await greet();
    },
    async sign(what, scopes) {
      const named = scopes ?? [person.current(what === "files" ? "files" : "conversation"), ...(what === "files" ? [] : [person.current("core")])];
      const { id: _, ...frame } = person.session(welcome?.activationKey ?? "", { ...(what === "files" ? { kind: "sub" as const } : {}), scopes: named });
      w.device.send(frame);
      await w.device.drain();
    },
    say: (text) => w.device.send({ type: "send", clientMessageId: `m-${++said}`, text }),
    messages: () =>
      backend
        .recordsOf(person)
        .filter((record) => record.kind === "message" && record.deleted !== true)
        .map((record) =>
          JSON.parse(
            person.open(record.scope, { use: "record", scope: record.scope, kind: record.kind, id: record.id, version: record.version }, record.envelope),
          ),
        )
        .flatMap((message: { readonly from: string; readonly text: string }) => (message.from === "person" ? [message.text] : [])),
  };
  return w;
}

const songs = (w: Wire) => w.backend.recordsOf(w.person).filter((record) => record.scope === "files" && ["track", "playlist"].includes(record.kind));

const inside = <T>(w: Wire, use: (instance: Sylo, state: DurableObjectState) => T | Promise<T>): Promise<T> =>
  runInDurableObject(syloStub(modes, w.person.name), use);

const waiting = (w: Wire) =>
  inside(w, (_instance, state) =>
    state.storage.sql
      .exec("SELECT DISTINCT scope FROM outbox")
      .toArray()
      .map((row) => row.scope),
  );

/** Your Sylo makes a song and keeps it, its `track` queued beside the conversation's records. */
async function keepSong(w: Wire): Promise<void> {
  w.device.send({ type: "music_make", ask: "a".repeat(22), prompt: "harbour lights", length: 60, takes: 1 });
  await w.device.until((frame) => frame.type === "music_track", 15_000);
}

describe("a song kept and the conversation", () => {
  it("a song kept, then a message: both reach the backend, in no changeset together", { timeout: 60_000 }, async () => {
    const w = await wire();
    await w.sign("session");
    await w.sign("files");
    await keepSong(w);
    w.say("After the song");
    await vi.waitFor(() => expect(w.messages()).toEqual(["After the song"]), { timeout: 8000 });
    await vi.waitFor(() => expect(songs(w).map((record) => record.kind)).toEqual(["track"]), { timeout: 8000 });
    expect(w.posted.filter((scopes) => scopes.includes("files") && scopes.length > 1)).toEqual([]);
    await vi.waitFor(async () => expect(await waiting(w)).toEqual([]));
  });

  it("a song that waits for its intent across a restart holds up no message, tells no device the history lags and keeps nothing awake, and goes when the intent comes", {
    timeout: 90_000,
  }, async () => {
    const w = await wire();
    await w.sign("session");
    await w.sign("files");
    // The backend takes nothing of `files` meanwhile, so the song's copy is still here when the object goes.
    w.shut.add("files");
    await keepSong(w);
    await vi.waitFor(() => expect(w.posted).toContainEqual(["files"]));
    await inside(w, (_instance, state) => state.abort("deploy")).catch(() => undefined);
    w.shut.clear();

    await w.reconnect();
    await w.sign("session");
    w.say("After the restart");
    await vi.waitFor(() => expect(w.messages()).toEqual(["After the restart"]), { timeout: 8000 });
    await vi.waitFor(async () => expect(await waiting(w)).toEqual(["files"]));
    expect(songs(w)).toEqual([]);
    // Nothing is tried for it while no intent names `files`, however often the awake timer looks, and no device is asked for one.
    const tries = w.posted.length;
    for (let tick = 1; tick <= 5; tick += 1) {
      await inside(w, (instance) => instance.settleKeys(Date.now() + tick * 1000));
    }
    expect(w.posted.length).toBe(tries);
    expect(w.device.arrivals.map(({ frame }) => frame).filter((frame) => frame.type === "history")).toEqual([]);

    await w.sign("files");
    await vi.waitFor(() => expect(songs(w).map((record) => record.kind)).toEqual(["track"]), { timeout: 8000 });
    await vi.waitFor(async () => expect(await waiting(w)).toEqual([]));

    // The object sleeps once its tail has passed, the last device gone.
    w.device.close();
    await w.device.closed;
    expect(await inside(w, (instance) => instance.settleKeys(Date.now() + 4 * IDLE_TAIL_MS))).toBe(false);
  });

  it("the object sleeps while a song still waits", { timeout: 60_000 }, async () => {
    const w = await wire();
    await w.sign("session");
    await w.sign("files");
    w.shut.add("files");
    await keepSong(w);
    await vi.waitFor(() => expect(w.posted).toContainEqual(["files"]));
    expect(w.device.arrivals.map(({ frame }) => frame).filter((frame) => frame.type === "history")).toEqual([]);
    await vi.waitFor(() => expect(w.device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1)).toBe("idle"));
    w.device.close();
    await w.device.closed;
    expect(await inside(w, (instance) => instance.settleKeys(Date.now() + 4 * IDLE_TAIL_MS))).toBe(false);
    expect(await waiting(w)).toContain("files");
  });

  it("an answer that never comes for a song keeps no message waiting", { timeout: 60_000 }, async () => {
    const w = await wire();
    await w.sign("session");
    await w.sign("files");
    w.hung.add("track");
    await keepSong(w);
    await vi.waitFor(() => expect(w.posted).toContainEqual(["files"]));
    w.say("While the song hangs");
    await vi.waitFor(() => expect(w.messages()).toEqual(["While the song hangs"]), { timeout: 8000 });
  });
});

describe("an epoch that turned before your Sylo heard of it", () => {
  it.each(["as they are", "not at all", "spoilt", "parted, then none"] as const)(
    "costs no message sealed before, which waits, the history lagging, for a chain that says so (the heads are served %s)",
    {
      timeout: 60_000,
    },
    async (heads) => {
      const w = await wire();
      await w.sign("session");
      const old = w.person.current("conversation");
      w.person.addEpoch("conversation", 2);
      if (heads === "not at all") {
        w.shut.add("bundle");
      } else {
        w.heads = heads;
      }
      w.say("Across the turn");
      await vi.waitFor(() => expect(w.refused.length).toBeGreaterThan(0), { timeout: 8000 });
      await vi.waitFor(() => expect(w.device.arrivals.map(({ frame }) => frame).filter((frame) => frame.type === "history")).not.toEqual([]), {
        timeout: 8000,
      });
      const isKept = () => inside(w, (_instance, state) => state.storage.sql.exec("SELECT 1 FROM outbox WHERE kind = 'message'").toArray().length > 0);
      for (let tick = 1; tick <= 3; tick += 1) {
        await inside(w, (instance) => instance.settleKeys(Date.now() + tick * 200_000));
        await inside(w, async () => undefined);
      }
      expect(w.messages()).toEqual([]);
      expect(await isKept()).toBe(true);
      expect(w.device.arrivals.flatMap(({ frame }) => (frame.type === "history" ? [frame.state] : []))).toEqual(["lagging"]);
      // Heads that verify are taken with the refusal, before any device signs again: nothing more is sealed to the epoch that turned.
      const headsHeld = await inside(w, (_instance, state) => Number(state.storage.sql.exec("SELECT count(*) AS held FROM chain_heads").one().held));
      expect(headsHeld).toBe(heads === "as they are" ? w.person.heads.length : w.person.heads.length - 1);

      w.shut.clear();
      w.heads = "as they are";
      await w.sign("session", [old, w.person.current("conversation"), w.person.current("core")]);
      for (let tick = 1; tick <= 5; tick += 1) {
        await inside(w, (instance) => instance.settleKeys(Date.now() + 600_000 + tick * 200_000));
      }
      await vi.waitFor(() => expect(w.messages()).toEqual(["Across the turn"]), { timeout: 8000 });
    },
  );

  it("sets a message aside that no key held opens, and sends it once a session that names its epoch is opened", { timeout: 60_000 }, async () => {
    const w = await wire();
    await w.sign("session");
    const old = w.person.current("conversation");
    w.shut.add("conversation");
    w.say("Before the turn");
    await vi.waitFor(() => expect(w.posted).toContainEqual(["conversation"]), { timeout: 8000 });
    w.person.addEpoch("conversation", 2);
    await inside(w, (_instance, state) => state.abort("deploy")).catch(() => undefined);
    w.shut.clear();

    await w.reconnect();
    await w.sign("session");
    const aside = () =>
      inside(w, (_instance, state) => state.storage.sql.exec("SELECT kind FROM outbox WHERE kind = 'message' AND parked_at IS NOT NULL").toArray().length);
    await vi.waitFor(async () => expect(await aside()).toBeGreaterThan(0), { timeout: 8000 });
    expect(w.messages()).toEqual([]);

    await w.sign("session", [old, w.person.current("conversation"), w.person.current("core")]);
    await vi.waitFor(() => expect(w.messages()).toEqual(["Before the turn"]), { timeout: 8000 });
    expect(await aside()).toBe(0);
  });
});

describe("a change the backend refuses with another version at every try", () => {
  it("waits on its own: a message said meanwhile goes at once, and the history lags until the change has gone", { timeout: 60_000 }, async () => {
    const w = await wire();
    await w.sign("session");
    const states = () => w.device.arrivals.flatMap(({ frame }) => (frame.type === "history" ? [frame.state] : []));
    const tries = () => w.conflicted;
    w.moving.add("desk-1");
    await inside(w, (_instance, state) => {
      state.storage.sql.exec("INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('delete', 'core', 'call-settings', 'desk-1', 2, X'')");
    });
    const start = Date.now();
    await inside(w, (instance) => instance.settleKeys(start));
    w.say("The first");
    await vi.waitFor(() => expect(states()).toEqual(["lagging"]), { timeout: 8000 });
    await vi.waitFor(() => expect(w.messages()).toEqual(["The first"]), { timeout: 8000 });
    expect(tries()).toBe(3);

    w.say("The second");
    await vi.waitFor(() => expect(w.messages()).toEqual(["The first", "The second"]), { timeout: 8000 });
    expect(tries()).toBe(3);
    expect(states()).toEqual(["lagging"]);

    await inside(w, (instance) => instance.settleKeys(Date.now() + 20_000));
    await vi.waitFor(() => expect(tries()).toBe(4), { timeout: 8000 });
    expect(await waiting(w)).toEqual(["core"]);

    w.moving.clear();
    // The backend never held it, so what was made again after another version conflicts once more, and then it is over.
    for (let tick = 1; tick <= 3; tick += 1) {
      await inside(w, (instance) => instance.settleKeys(Date.now() + tick * 200_000));
    }
    await vi.waitFor(() => expect(states()).toEqual(["lagging", "current"]), { timeout: 8000 });
    expect(await waiting(w)).toEqual([]);
  });
});

describe("a change parked for want of room", () => {
  it("is offered again within the hour by an alarm of its own, when nothing else has set one", { timeout: 60_000 }, async () => {
    const w = await wire();
    await w.sign("session");
    const alarm = () => inside(w, (_instance, state) => state.storage.getAlarm());
    // Every alarm of the object's own start has run, so what is set below is the parked change's.
    for (let run = 0; run < 10 && (await runDurableObjectAlarm(syloStub(modes, w.person.name))); run += 1) {
      await inside(w, async () => undefined);
    }
    expect(await alarm()).toBeNull();

    w.full.add("files");
    await inside(w, (_instance, state) => {
      state.storage.sql.exec("INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('put', 'files', 'track', 'song-1', 1, X'00')");
    });
    // An intent that names `files` sends what waits for it.
    await w.sign("files");
    const parked = () => inside(w, (_instance, state) => state.storage.sql.exec("SELECT 1 FROM outbox WHERE parked_at IS NOT NULL").toArray().length);
    await vi.waitFor(async () => expect(await parked()).toBe(1), { timeout: 8000 });
    await vi.waitFor(async () => expect(await alarm()).not.toBeNull());
    expect(await alarm()).toBeLessThanOrEqual(Date.now() + 60 * 60_000);

    // An alarm that comes for something else half an hour in finds it too young, and asks for the rest of its hour, not another whole one.
    await inside(w, (_instance, state) => {
      state.storage.sql.exec("UPDATE outbox SET parked_at = parked_at - 1800000 WHERE parked_at IS NOT NULL");
    });
    expect(await runDurableObjectAlarm(syloStub(modes, w.person.name))).toBe(true);
    await vi.waitFor(async () => expect(await alarm()).not.toBeNull());
    expect(await parked()).toBe(1);
    expect(await alarm()).toBeLessThanOrEqual(Date.now() + 30 * 60_000);

    // The hour has passed and the plan has room: the alarm alone sends it.
    const tries = w.posted.length;
    w.full.clear();
    await inside(w, (_instance, state) => {
      state.storage.sql.exec("UPDATE outbox SET parked_at = parked_at - 3600000 WHERE parked_at IS NOT NULL");
    });
    expect(await runDurableObjectAlarm(syloStub(modes, w.person.name))).toBe(true);
    await vi.waitFor(() => expect(w.posted.length).toBeGreaterThan(tries), { timeout: 8000 });
    expect(w.posted.at(-1)).toEqual(["files"]);
  });
});
