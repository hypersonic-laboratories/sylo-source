// A lost storage's read-back and the first-run seed of Mepedia, on a sealed Sylo in workerd: the seed waits while a read-back is owed, since a note
// or a page it wrote first would refuse every later read-back (`not_empty`) and leave the greeting `unavailable` for good. It runs once the
// read-back completes, at once for a new person (whose first read-back finds nothing), and once the person's own message makes a read-back
// impossible; that message is stored and answered as ever, and the skip says so in the log. A refusal of the request as it was built stays owed;
// one that comes back the same at every try ends the owing, under its code, which a later build may no longer count final.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { GREETING_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect as connectDevice, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const woken = new Set<string>();

afterEach(async () => {
  vi.useRealTimers();
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

async function connect(name: string): Promise<Device> {
  woken.add(name);
  return connectDevice(name);
}

/**
 * The backend of `person`, which can't be reached for the next `unreachable.count` listings of the conversation's messages (a read-back that fails
 * part way, after the session was taken), and refuses every such listing with `refusing.code` while it is set. Every log line is kept in `lines`.
 */
function world(): { person: TestPerson; backend: TestBackend; unreachable: { count: number }; refusing: { code?: string | undefined }; lines: string[] } {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const unreachable = { count: 0 };
  const refusing: { code?: string | undefined } = {};
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    const listing = request.url.startsWith(`${TEST_BACKEND_URL}/v1/records/conversation/message`);
    if (listing && unreachable.count > 0) {
      unreachable.count--;
      return Promise.reject(new TypeError("offline"));
    }
    if (listing && refusing.code !== undefined) {
      return Promise.resolve(Response.json({ error: refusing.code }, { status: 400 }));
    }
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  return { person, backend, unreachable, refusing, lines };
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
  const { id: _, ...frame } = person.session(activationKey, {});
  return frame;
}

function events(lines: readonly string[], event: string): Record<string, unknown>[] {
  return lines.flatMap((line) => {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return parsed.event === event ? [parsed] : [];
    } catch {
      return [];
    }
  });
}

function kept(name: string, key: string): Promise<unknown> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => state.storage.kv.get(key));
}

/** How many notes and pages this storage holds rows for, sealed as they are. */
function held(name: string): Promise<{ notes: number; pages: number }> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const count = (table: string) => Number(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);
    return { notes: count("notes"), pages: count("pages") };
  });
}

function atBackend(backend: TestBackend, person: TestPerson, kind: string): number {
  return backend.recordsOf(person).filter((record) => record.kind === kind).length;
}

/** Waits until what the outbox holds has gone to the backend: its count of records stands still. */
async function sent(backend: TestBackend, person: TestPerson): Promise<void> {
  let still = 0;
  for (let count = -1; still < 4; ) {
    await new Promise((done) => setTimeout(done, 100));
    const now = backend.recordsOf(person).length;
    still = now === count ? still + 1 : 0;
    count = now;
  }
}

/** A person who named their Sylo and was seeded, whose storage is then lost: the backend keeps the seed's notes and pages. */
async function seededThenLost(): Promise<ReturnType<typeof world> & { notes: number; pages: number }> {
  const made = world();
  const { person, backend } = made;
  const device = await connect(person.name);
  device.send(sessionFor(person, activationKeyOf(await device.open(0, GREETING_MINOR))));
  device.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
  await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
  await sent(backend, person);
  const notes = atBackend(backend, person, "note");
  const pages = atBackend(backend, person, "page");
  expect(pages).toBeGreaterThan(0);
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
  return { ...made, notes, pages };
}

describe("the first-run seed while a lost storage's history is owed", () => {
  it("writes nothing while the read-back fails, runs once after it completes, and the greeting then sees the history as whole", {
    timeout: 60_000,
  }, async () => {
    model.streamFn = scriptedModel([{ text: ["Hi, I'm Qxpip."] }]).streamFn;
    const { person, backend, unreachable, lines, notes, pages } = await seededThenLost();
    const again = await connect(person.name);
    const reopened = await again.open(0, GREETING_MINOR);
    unreachable.count = 1;
    again.send(sessionFor(person, activationKeyOf(reopened)));
    // The app holds no profile from its Sylo now, so it sends its own again: the seed is asked to run, and waits.
    again.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    await again.until((frame) => frame.type === "profile");
    await vi.waitFor(() => expect(events(lines, "mepedia.seed_skipped")).toContainEqual(expect.objectContaining({ why: "read_back_owed" })));
    expect(unreachable.count).toBe(0);
    expect(events(lines, "history.unrestored")).toHaveLength(1);
    expect(await kept(person.name, "mepedia.seeded")).toBeUndefined();
    expect(await held(person.name)).toEqual({ notes: 0, pages: 0 });
    again.send({ type: "greet", opId: "greet-1" });
    expect((await again.until((frame) => frame.type === "greeting_result" && frame.opId === "greet-1")).frame).toEqual({
      type: "greeting_result",
      opId: "greet-1",
      outcome: "refused",
      code: "unavailable",
    });

    // A later session, the keys still held: the read-back completes, and the seed runs after it, over what came back.
    again.send(sessionFor(person, activationKeyOf(reopened)));
    await vi.waitFor(() => expect(events(lines, "history.restored")).toHaveLength(1));
    await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
    expect(await held(person.name)).toEqual({ notes, pages });
    again.send({ type: "greet", opId: "greet-2" });
    expect((await again.until((frame) => frame.type === "greeting_result" && frame.opId === "greet-2")).frame).toEqual({
      type: "greeting_result",
      opId: "greet-2",
      outcome: "started",
    });
    await sent(backend, person);
    // Nothing of the seed's was written twice.
    expect(atBackend(backend, person, "note")).toBe(notes);
    expect(atBackend(backend, person, "page")).toBe(pages);
  });

  it("seeds a new person at their first session, as it always did: their first read-back finds nothing, and nothing is owed", { timeout: 40_000 }, async () => {
    const { person, lines } = world();
    const device = await connect(person.name);
    device.send(sessionFor(person, activationKeyOf(await device.open(0, GREETING_MINOR))));
    device.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
    expect(events(lines, "history.restored")).toHaveLength(1);
    expect(events(lines, "mepedia.seed_skipped")).toEqual([]);
    expect((await held(person.name)).pages).toBeGreaterThan(0);
  });

  it("stores and answers the person's own message while a read-back is owed; the next session's skip is logged, and the seed then runs", {
    timeout: 60_000,
  }, async () => {
    model.streamFn = scriptedModel([{ text: ["Here for you."] }]).streamFn;
    const { person, unreachable, lines } = await seededThenLost();
    const again = await connect(person.name);
    const reopened = await again.open(0, GREETING_MINOR);
    unreachable.count = 1;
    again.send(sessionFor(person, activationKeyOf(reopened)));
    await vi.waitFor(() => expect(events(lines, "history.unrestored")).toHaveLength(1));
    again.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    await vi.waitFor(() => expect(events(lines, "mepedia.seed_skipped")).toContainEqual(expect.objectContaining({ why: "read_back_owed" })));
    again.send({ type: "send", clientMessageId: "one", text: "Are you there?" });
    await vi.waitFor(() =>
      expect(again.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []))).toEqual(["Here for you."]),
    );
    expect(await kept(person.name, "mepedia.seeded")).toBeUndefined();
    again.send(sessionFor(person, activationKeyOf(reopened)));
    await vi.waitFor(() =>
      expect(events(lines, "history.unrestored")).toContainEqual({ event: "history.unrestored", code: "conversation_not_empty", seq: expect.any(Number) }),
    );
    // No read-back can come now, so the seed waits no more.
    await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
    expect(events(lines, "history.restored")).toHaveLength(1);
  });

  it.each(["invalid_request", "malformed", "caller_not_allowed", "not_found"])(
    "keeps owing a read-back the backend refused as %s, a request built wrong, and reads it back at the next session, the seed after it",
    { timeout: 60_000 },
    async (code) => {
      const { person, refusing, lines, notes, pages } = await seededThenLost();
      const again = await connect(person.name);
      const reopened = await again.open(0, GREETING_MINOR);
      refusing.code = code;
      again.send(sessionFor(person, activationKeyOf(reopened)));
      again.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
      await again.until((frame) => frame.type === "profile");
      await vi.waitFor(() => expect(events(lines, "mepedia.seed_skipped")).toContainEqual(expect.objectContaining({ why: "read_back_owed" })));
      expect(events(lines, "history.unrestored")).toEqual([{ event: "history.unrestored", code }]);
      expect(await kept(person.name, "freshStart")).toBeUndefined();
      expect(await kept(person.name, "mepedia.seeded")).toBeUndefined();
      expect(await held(person.name)).toEqual({ notes: 0, pages: 0 });

      // The next session, with the build's request right again: the history comes back, and the seed runs over it.
      refusing.code = undefined;
      again.send(sessionFor(person, activationKeyOf(reopened)));
      await vi.waitFor(() => expect(events(lines, "history.restored")).toHaveLength(2));
      await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
      expect(await held(person.name)).toEqual({ notes, pages });
      expect(await kept(person.name, "freshStart")).toBe(true);
    },
  );

  it("stops owing a read-back for an account the backend doesn't hold, keeps that code, and seeds then", { timeout: 60_000 }, async () => {
    const { person, refusing, lines } = await seededThenLost();
    const again = await connect(person.name);
    const reopened = await again.open(0, GREETING_MINOR);
    refusing.code = "unknown_account";
    again.send(sessionFor(person, activationKeyOf(reopened)));
    again.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    await again.until((frame) => frame.type === "profile");
    await vi.waitFor(() => expect(events(lines, "history.unrestored")).toContainEqual({ event: "history.unrestored", code: "unknown_account" }));
    await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
    expect(await kept(person.name, "freshStart")).toBe("unknown_account");
    // Not asked again at the next session: nothing is owed.
    again.send(sessionFor(person, activationKeyOf(reopened)));
    await again.drain();
    expect(events(lines, "history.unrestored")).toHaveLength(1);
    // The one read-back that completed is the first life's, which found nothing.
    expect(events(lines, "history.restored")).toHaveLength(1);
  });

  it("reads back again where an earlier build gave up on a code this one doesn't count final, and not where it does", { timeout: 60_000 }, async () => {
    const { person, lines, notes, pages } = await seededThenLost();
    // What a build that counted a request built wrong as final kept when it gave up.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.put("freshStart", "invalid_request"));
    const again = await connect(person.name);
    const reopened = await again.open(0, GREETING_MINOR);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    again.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    await vi.waitFor(() => expect(events(lines, "history.restored")).toHaveLength(2));
    await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
    expect(await held(person.name)).toEqual({ notes, pages });
    expect(await kept(person.name, "freshStart")).toBe(true);
  });

  it("reads nothing back where an earlier session gave up on a history too long to read", { timeout: 60_000 }, async () => {
    const { person, lines } = await seededThenLost();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.put("freshStart", "too_many_pages"));
    const again = await connect(person.name);
    const reopened = await again.open(0, GREETING_MINOR);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    again.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    await vi.waitFor(async () => expect(await kept(person.name, "mepedia.seeded")).toBe(1), { timeout: 20_000 });
    expect(events(lines, "history.restored")).toHaveLength(1);
    expect(events(lines, "history.unrestored")).toEqual([]);
  });
});
