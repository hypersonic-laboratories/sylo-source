// An account's Sylo, sealed, and the person's Mepedia pages over the wire (client protocol, rules 186 to 195), in workerd with the tests'
// backend: without keys every page frame is answered the same way and nothing of it is held; with them, the person's edit is sealed and sent
// to the backend at once, leaving no word in the storage, the remembered ops or the logs; and once a lost storage is read back, the pages
// are told under another marker, so an edit a device drew from a version the lost storage gave is refused, never written over another page.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { PAGES_MINOR, type PageResultFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { type SessionOptions, TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect as connectDevice, type Device } from "./test-device.ts";

/** The Sylos a test connected to, each left with its sockets open, its timers and an alarm, and its backend calls on the global fetch. */
const woken = new Set<string>();

function connect(name: string): Promise<Device> {
  woken.add(name);
  return connectDevice(name);
}

afterEach(async () => {
  // Each goes as a deploy takes it, its sockets closed and no alarm left to wake it, before the fetch it calls is put back.
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;

/** What the tests' backend can be made to refuse: its changesets, so what your Sylo wrote waits in its outbox and is lost with its storage. */
interface Trouble {
  changesets: boolean;
  /** The backend lists no record: a lost storage reads nothing back. */
  listings?: boolean;
}

function serve(backend: TestBackend, trouble: Trouble): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return real(input, init);
    }
    const { pathname } = new URL(request.url);
    if (trouble.listings === true && request.method === "GET" && pathname.startsWith("/v1/records/")) {
      return Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 }));
    }
    if (trouble.changesets && pathname === "/v1/changesets") {
      return Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 }));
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

async function unlock(device: Device, person: TestPerson, frames: readonly ServerFrame[], options?: SessionOptions): Promise<ServerFrame[]> {
  const { id: _, ...session } = person.session(activationKeyOf(frames), options);
  device.send(session);
  return device.drain();
}

function ask(device: Device, ...frames: Parameters<Device["send"]>): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function resultOf(frames: readonly ServerFrame[], opId: string): PageResultFrame {
  const found = frames.find((frame) => frame.type === "page_result" && frame.opId === opId);
  if (found?.type !== "page_result") {
    throw new Error(`no answer to ${opId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

function markerOf(frames: readonly ServerFrame[]): string {
  const found = frames.findLast((frame) => frame.type === "pages");
  if (found?.type !== "pages") {
    throw new Error(`no pages among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found.store;
}

/** The person's pages as the backend holds them: each record's version, and whether it is a deletion. */
function pagesAt(backend: TestBackend, person: TestPerson): string[] {
  return backend
    .recordsOf(person)
    .filter((record) => record.scope === "core" && record.kind === "page")
    .map((record) => `v${record.version}${record.deleted === true ? " deleted" : ""}`);
}

async function restart(name: string): Promise<void> {
  await runInDurableObject(syloStub(env, name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
}

describe("the person's pages on a sealed Sylo", () => {
  it("answers every page frame no_keys while it holds none, asks for one session, and holds nothing of what it was sent", async () => {
    const person = new TestPerson();
    serve(new TestBackend(person), { changesets: false });
    const device = await connect(person.name);
    const opening = await device.open(0, PAGES_MINOR);
    expect(opening.some((frame) => frame.type === "pages")).toBe(false);
    const answered = await ask(
      device,
      { type: "pages_list", requestId: "list-1" },
      { type: "page_get", requestId: "get-1", address: "person/you" },
      { type: "page_edit", opId: "op-1", store: "store-a", you: true, version: 0, article: "Me cp-sealed-1f0e." },
    );
    expect(answered.filter((frame) => frame.type !== "rekey")).toEqual([
      { type: "pages_page", requestId: "list-1", pages: [], more: false, code: "no_keys" },
      { type: "page_article", requestId: "get-1", code: "no_keys" },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "no_keys" },
    ]);
    expect(answered.filter((frame) => frame.type === "rekey").length).toBeGreaterThan(0);
    const stored = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      [...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`).join("\n"),
    );
    expect(stored).not.toContain("cp-sealed-1f0e");
    // with keys the sync holds `pages`, under the notes' marker
    const synced = await unlock(device, person, [...opening, ...answered]);
    const notes = synced.findLast((frame) => frame.type === "notes");
    expect(synced.filter((frame) => frame.type === "pages")).toEqual([
      { type: "pages", store: notes?.type === "notes" ? notes.store : "", count: 0, changed: 0 },
    ]);
  });

  it("seals the person's edit and sends it at once, keeping no word of it in the storage, the remembered ops or the logs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend, { changesets: false });
    const device = await connect(person.name);
    const store = markerOf(await unlock(device, person, await device.open(0, PAGES_MINOR)));
    const made = await ask(device, { type: "page_edit", opId: "op-1", store, you: true, version: 0, article: "I collect cp-page-6a2c." });
    const page = resultOf(made, "op-1").page ?? "";
    await vi.waitFor(() => expect(pagesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    await ask(device, { type: "page_remove", opId: "op-2", store, page, version: 1 });
    await vi.waitFor(() => expect(pagesAt(backend, person)).toEqual(["v2 deleted"]), { timeout: WAIT_MS });
    const stored = await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
        .toArray()
        .map((row) => String(row.name));
      expect(tables).toContain("page_ops");
      return [
        ...tables.flatMap((table) =>
          state.storage.sql
            .exec(`SELECT * FROM ${table}`)
            .toArray()
            .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
        ),
        ...[...state.storage.kv.list()].flatMap(([key, value]) => [key, JSON.stringify(value)]),
      ].join("\n");
    });
    const logged = log.mock.calls.map((call) => call.join(" ")).join("\n");
    for (const where of [stored, logged]) {
      expect(where).not.toContain("cp-page-6a2c");
      expect(where).not.toContain("person/you");
    }
    expect(logged).toContain('"event":"pages.op"');
    const remembered = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql.exec("SELECT op, result FROM page_ops ORDER BY op").toArray(),
    );
    expect(remembered).toEqual([
      { op: "op-1", result: JSON.stringify({ outcome: "done", page, version: 1 }) },
      { op: "op-2", result: JSON.stringify({ outcome: "done", page, version: 2 }) },
    ]);
  });

  it("tells the pages read back under another marker, so an edit drawn from a version the lost storage gave is refused, not written over another", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const trouble: Trouble = { changesets: false };
    serve(backend, trouble);
    const device = await connect(person.name);
    const store = markerOf(await unlock(device, person, await device.open(0, PAGES_MINOR)));
    // a message, so the storage has a history to read back
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await ask(device);
    const page = resultOf(await ask(device, { type: "page_edit", opId: "op-1", store, you: true, version: 0, article: "I like walks." }), "op-1").page ?? "";
    await vi.waitFor(() => expect(pagesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    // the second version never reaches the backend, and the storage is lost with it
    trouble.changesets = true;
    expect(resultOf(await ask(device, { type: "page_edit", opId: "op-2", store, page, version: 1, article: "I like long walks." }), "op-2")).toMatchObject({
      version: 2,
    });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    trouble.changesets = false;
    const again = await connect(person.name);
    const synced = await unlock(again, person, await again.open(0, PAGES_MINOR));
    const renewed = markerOf(synced);
    expect(renewed).not.toBe(store);
    expect(synced.findLast((frame) => frame.type === "pages")).toMatchObject({ count: 1 });
    // the page read back is at the first version; another device writes a second, other than the one lost
    const read = await ask(again, { type: "page_get", requestId: "get-1", page });
    expect(read.find((frame) => frame.type === "page_article")).toMatchObject({ store: renewed, version: 1, article: "I like walks." });
    expect(resultOf(await ask(again, { type: "page_edit", opId: "op-3", store: renewed, page, version: 1, article: "I like runs." }), "op-3")).toMatchObject({
      version: 2,
    });
    // the device that drew the lost second version names the old marker: refused, though the versions match
    expect(resultOf(await ask(again, { type: "page_edit", opId: "op-4", store, page, version: 2, article: "I like long walks, really." }), "op-4")).toEqual({
      type: "page_result",
      opId: "op-4",
      outcome: "refused",
      code: "stale",
    });
    const kept = await ask(again, { type: "page_get", requestId: "get-2", page });
    expect(kept.find((frame) => frame.type === "page_article")).toMatchObject({ version: 2, article: "I like runs." });
  });

  it("tells a device still connected the marker a history read back in a later session brings, so its pages are listed again", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const trouble: Trouble = { changesets: false };
    serve(backend, trouble);
    const device = await connect(person.name);
    const store = markerOf(await unlock(device, person, await device.open(0, PAGES_MINOR)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await ask(device);
    resultOf(await ask(device, { type: "page_edit", opId: "op-1", store, you: true, version: 0, article: "I like walks." }), "op-1");
    await vi.waitFor(() => expect(pagesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    // the backend can't list records when the session comes: nothing is read back, and the storage starts empty under a new marker
    trouble.listings = true;
    const again = await connect(person.name);
    const sessionEnds = Date.now() + 2000;
    const empty = markerOf(await unlock(again, person, await again.open(0, PAGES_MINOR), { nbf: Date.now() - 1000, exp: sessionEnds }));
    expect(empty).not.toBe(store);
    trouble.listings = false;
    // the session ends and the keys go while the device stays connected (they are held while one is, so the idle tail never passes), and come again: the history is read back, and the device is told at once
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, sessionEnds - Date.now()) + 300));
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now()))).toBe(false);
    const asked = [...(await again.drain()), ...(await ask(again, { type: "pages_list", requestId: "wake" }))];
    const woke = await unlock(again, person, asked);
    const told = woke.filter((frame) => frame.type === "pages");
    expect(told).toEqual([{ type: "pages", store: expect.any(String), count: 1, changed: 0 }]);
    expect(markerOf(woke)).not.toBe(empty);
  });
});
