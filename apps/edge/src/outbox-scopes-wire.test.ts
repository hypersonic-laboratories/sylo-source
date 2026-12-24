// The outbox sends each scope's records under an intent that names it (backend API spec, rules 37 to 40 and 62), end to end in workerd: a song kept under `files` waits
// for an intent naming `files` and holds up nothing of the conversation, whose changesets go under the session's, and the backend is sent no changeset that mixes them.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { scriptedModel } from "@sylo/loop/testing";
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
  reconnect(): Promise<void>;
  /** Sends a session naming the conversation and `core`, or a sub-intent naming `files`. */
  sign(what: "session" | "files"): Promise<void>;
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
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return real(input, init);
    }
    if (request.method === "POST" && new URL(request.url).pathname === "/v1/changesets") {
      const { changes } = (await request.clone().json()) as { readonly changes: readonly { readonly scope: string; readonly kind: string }[] };
      posted.push([...new Set(changes.map((change) => change.scope))].sort());
      if (changes.some((change) => hung.has(change.kind))) {
        return new Promise(() => undefined);
      }
      if (changes.some((change) => shut.has(change.scope))) {
        return Response.json({ error: { code: "unavailable" } }, { status: 503 });
      }
    }
    return backend.handle(request);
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
    async reconnect() {
      w.device = await greet();
    },
    async sign(what) {
      const options = what === "files" ? { kind: "sub" as const, scopes: [person.current("files")] } : {};
      const { id: _, ...frame } = person.session(welcome?.activationKey ?? "", options);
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
