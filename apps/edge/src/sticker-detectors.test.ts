// Where each sticker is seen, end to end in workerd on a dev user's own Durable Object: every commit point a device's frame or a turn reaches
// tells the sticker desk what it did once it is done, and the book in the object's store shows it. Each fact is checked with the ways it
// must not earn anything: a refused op, an import that brought nothing, a change that earns nothing now (a message, a reaction, a stop, the
// name, a side chat). What a change didn't earn is read after a later award, which the object's one order writes after it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import type { SearchRequest, SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeHostFrame } from "@sylo/protocol/client/codec";
import { AUTONOMY_MINOR, type ClientFrame, type NoteSubject, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { PlainStore } from "./plain-store.ts";
import type { StickerBook } from "./sticker-book.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// The web as the tests' own: a query of "fail" fails as the search service can.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: async (request: SearchRequest): Promise<SearchResult[]> => {
      if (request.query === "fail") {
        throw new CommandError({ code: "unavailable", message: "Web search isn't available right now." });
      }
      return [{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }];
    },
  }),
}));

/** Moves the clock to `at`, running on from there: only `Date.now` moves, by a fixed amount, so every wait and timer keeps its pace. */
function pinClockTo(at: number): void {
  const real = Date.now.bind(Date);
  const offset = at - real();
  vi.spyOn(Date, "now").mockImplementation(() => real() + offset);
}

beforeEach(() => {
  // Every turn answers, from a script of its own: a test waits for its turns to end (`answered`), so none is left to take the next one's.
  model.streamFn = (...args) => scriptedModel([], { text: ["Okay."] }).streamFn(...args);
});

afterEach(() => {
  model.streamFn = undefined;
  vi.restoreAllMocks();
});

const WAIT_MS = 15_000;
const TEST_MS = 40_000;

/** A dev user of its own for each test, so no award of another test is in its book. */
function someone(): string {
  return `stickers ${crypto.randomUUID()}`;
}

interface Opened {
  readonly name: string;
  readonly device: Device;
  /** The notes' marker, which the notes', the setting's, the level's and the pages' ops name. */
  readonly store: string;
  readonly sync: readonly ServerFrame[];
}

/** A device of the newest minor, its sync read. */
async function opened(name = someone(), caps?: readonly string[]): Promise<Opened> {
  const device = await connect(name);
  const sync = caps === undefined ? await device.open(0, AUTONOMY_MINOR + 1) : await device.open(0, CAPS_MINOR, "test/1.0", caps);
  const notes = sync.find((frame) => frame.type === "notes");
  if (notes?.type !== "notes") {
    throw new Error("no notes in the sync");
  }
  return { name, device, store: notes.store, sync };
}

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

/** The person's book as the object's store holds it; undefined while none is kept. */
function bookOf(name: string): Promise<StickerBook | undefined> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const read = await new PlainStore(state.storage, "local").stickers.get();
    return read.state === "set" ? read.book : undefined;
  });
}

async function earnedOf(name: string): Promise<string[]> {
  return [...((await bookOf(name))?.earned.keys() ?? [])];
}

/** Waits until the book holds each of `ids`, and answers every id it holds, in the order earned. */
async function earns(name: string, ...ids: string[]): Promise<string[]> {
  return vi.waitFor(
    async () => {
      const earned = await earnedOf(name);
      expect(earned).toEqual(expect.arrayContaining(ids));
      return earned;
    },
    { timeout: WAIT_MS },
  );
}

/**
 * Sets what their Sylo keeps, and waits for its sticker: every award queued before it is written by then, so what the book holds after it
 * is all that came before. The setting is the person's, and a test that sets it itself closes with `noted` instead.
 */
async function keptUp({ name, device, store, sync }: Opened): Promise<string[]> {
  const keeping = sync.find((frame) => frame.type === "keeping");
  const version = keeping?.type === "keeping" ? keeping.version : 0;
  device.send({ type: "keeping_set", opId: "barrier", keeping: { remember: true, say: true, leaveOut: [] }, version, store });
  return earns(name, "mem-house-rules");
}

/** Keeps a note, and waits for the first note's sticker: the other way to close a test, for one that sets what their Sylo keeps itself. */
async function noted(name: string, device: Device): Promise<string[]> {
  device.send({ type: "note_add", opId: "barrier-note", text: "Takes tea with milk" });
  return earns(name, "mem-noted");
}

function message(device: Device, text: string): void {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
}

async function acked(device: Device, text: string, thread?: string): Promise<{ readonly seq: number; readonly at: number }> {
  const clientMessageId = crypto.randomUUID();
  device.send({ type: "send", clientMessageId, text, ...(thread === undefined ? {} : { thread }) });
  const { frame } = await device.until((each) => each.type === "ack" && each.clientMessageId === clientMessageId);
  return frame.type === "ack" ? { seq: frame.seq, at: frame.at } : { seq: 0, at: 0 };
}

/** Waits for your Sylo's answer to the person's message `seq`, and for it to go idle: no turn of this test is left for the next. */
async function answered(device: Device, seq: number): Promise<void> {
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.seq > seq, WAIT_MS);
  await vi.waitFor(
    () => {
      const states = device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
      expect(states.at(-1)).toBe("idle");
    },
    { timeout: WAIT_MS },
  );
}

const ana: NoteSubject = { name: "Ana", kind: "person" };

describe("the hello pack", { timeout: TEST_MS }, () => {
  it("takes an import that brought notes, as the import's and the first note's, and nothing for the person's own words", async () => {
    const { name, device } = await opened();
    await ask(device, { type: "notes_import", opId: "import", batch: "batch-1", from: "chatgpt", lines: ["Likes tea", "Has a cat named Rex"] });
    expect(await earns(name, "hello-imported", "mem-noted")).toEqual(["hello-imported", "mem-noted"]);
  });

  it("earns nothing for naming your Sylo, what the person would like to be called, or their choice of how much it does on its own", async () => {
    const opening = await opened();
    const { device, sync } = opening;
    const level = sync.find((frame) => frame.type === "autonomy");
    if (level?.type !== "autonomy") {
      throw new Error("no autonomy in the sync");
    }
    device.send({ type: "profile", name: "Pip", character: "hedgehog" });
    device.send({ type: "profile", name: "Pip", character: "hedgehog", personName: "Sam" });
    await ask(device, { type: "autonomy_set", opId: "set", level: "conservative", version: level.version, store: level.store });
    // The most your Sylo does on its own had a secret of its own once.
    await ask(device, { type: "autonomy_set", opId: "all-in", level: "transcendence", version: level.version + 1, store: level.store });
    expect(await keptUp(opening)).toEqual(["mem-house-rules"]);
  });
});

describe("a message earns nothing, whatever it is or when it is sent", { timeout: TEST_MS }, () => {
  it("keeps no day and awards nothing for the person's first words, a reply, a reaction or a second message", async () => {
    const opening = await opened();
    const { name, device } = opening;
    const first = await acked(device, "Hi");
    await answered(device, first.seq);
    const reply = await acked(device, "> Okay.\n\nThanks, that helps");
    await answered(device, reply.seq);
    device.send({ type: "reaction", seq: first.seq, emoji: "👍" }, { type: "reaction", seq: first.seq });
    expect(await keptUp(opening)).toEqual(["mem-house-rules"]);
    // The book's days are the record's own, and nothing counts them now.
    expect((await bookOf(name))?.days).toEqual([]);
    expect((await bookOf(name))?.zone).toBeUndefined();
  });

  it.each([
    { when: "half past one at night", at: "2026-03-17T01:30:00Z" },
    { when: "half past six in the morning", at: "2026-03-17T06:30:00Z" },
    { when: "New Year's Day", at: "2026-01-01T12:00:00Z" },
  ])("awards nothing for a message at $when, in UTC or in the zone the book keeps", async ({ at }) => {
    pinClockTo(Date.parse(at));
    const opening = await opened();
    const { name, device } = opening;
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await new PlainStore(state.storage, "local").stickers.update((book) => ({ ...book, zone: "Pacific/Kiritimati" }));
    });
    const { seq } = await acked(device, "Hello at this hour");
    await answered(device, seq);
    expect(await keptUp(opening)).toEqual(["mem-house-rules"]);
    expect((await bookOf(name))?.days).toEqual([]);
  });
});

describe("the memory pack", { timeout: TEST_MS }, () => {
  it("takes the first note and nothing more for the person's own notes, ten kept, or ten subjects in use", async () => {
    const opening = await opened();
    const { name, device } = opening;
    const kinds = ["person", "pet", "place", "event", "project", "decision", "work", "org", "interest", "concept"] as const;
    for (const [index, kind] of kinds.entries()) {
      await ask(device, { type: "note_add", opId: `add-${index}`, text: `Note ${index}`, about: [{ name: `Subject ${index}`, kind }] });
      if (index === 0) {
        expect(await earns(name, "mem-noted")).toEqual(["mem-noted"]);
      }
    }
    expect(await keptUp(opening)).toEqual(["mem-noted", "mem-house-rules"]);
  });

  it("earns nothing for an import that brought nothing: every line left out by the person's setting", async () => {
    const { name, device, store, sync } = await opened();
    const keeping = sync.find((frame) => frame.type === "keeping");
    const version = keeping?.type === "keeping" ? keeping.version : 0;
    await ask(device, { type: "keeping_set", opId: "keep", keeping: { remember: true, say: true, leaveOut: ["cats"] }, version, store });
    await earns(name, "mem-house-rules");
    await ask(device, { type: "notes_import", opId: "left-out", batch: "batch-1", from: "chatgpt", lines: ["I have two cats"] });
    expect(await noted(name, device)).toEqual(["mem-house-rules", "mem-noted"]);
  });

  it("earns nothing for a note put back or a removal, and nothing more for a note corrected, or one refused", async () => {
    const opening = await opened();
    const { name, device, store } = opening;
    const added = await ask(device, { type: "note_add", opId: "add", text: "Likes tea" });
    const result = added.find((frame) => frame.type === "note_result");
    const note = result?.type === "note_result" ? (result.notes?.[0] ?? 0) : 0;
    await earns(name, "mem-noted");
    await ask(device, { type: "note_edit", opId: "stale", store, note, version: 7, text: "Likes green tea" });
    await ask(device, { type: "note_edit", opId: "fix", store, note, version: 1, text: "Likes green tea" });
    await ask(device, { type: "notes_remove", opId: "remove", store, notes: [{ note, version: 2 }] });
    await ask(device, { type: "note_restore", opId: "restore", store, note, text: "Likes green tea" });
    expect(await keptUp(opening)).toEqual(["mem-noted", "mem-house-rules"]);
  });

  it("takes the person's setting of what their Sylo keeps, and nothing for a refused one", async () => {
    const { name, device, store, sync } = await opened();
    const keeping = sync.find((frame) => frame.type === "keeping");
    const version = keeping?.type === "keeping" ? keeping.version : 0;
    const setting = { remember: true, say: true, leaveOut: ["work"] };
    await ask(device, { type: "keeping_set", opId: "stale", keeping: setting, version: version + 5, store });
    expect(await noted(name, device)).toEqual(["mem-noted"]);
    await ask(device, { type: "keeping_set", opId: "keep", keeping: setting, version, store });
    expect(await earns(name, "mem-house-rules")).toEqual(["mem-noted", "mem-house-rules"]);
  });

  it("takes a Mepedia page made, and nothing for an edit refused, nor for the person writing it themselves or keeping ten", async () => {
    const opening = await opened();
    const { name, device, store } = opening;
    const added = await ask(device, { type: "note_add", opId: "add", text: "Ana designs lamps", about: [ana] });
    const result = added.find((frame) => frame.type === "note_result");
    const cited = result?.type === "note_result" ? (result.notes?.[0] ?? 0) : 0;
    const article = `Ana designs lamps.[^n${cited}]`;
    await ask(device, { type: "page_edit", opId: "stale", store: "x".repeat(22), subject: ana, version: 0, article });
    expect(await keptUp(opening)).toEqual(["mem-noted", "mem-house-rules"]);
    await ask(device, { type: "page_edit", opId: "make", store, subject: ana, version: 0, article });
    // Written by the person: the first page, and no sticker for their own hand in it.
    expect(await earns(name, "mem-page-one")).toEqual(["mem-noted", "mem-house-rules", "mem-page-one"]);
  });
});

describe("the together pack, retired", { timeout: TEST_MS }, () => {
  it("earns nothing for a message in a side chat, a reply that quotes their Sylo, a pin, a rename, or their Sylo's own reaction", async () => {
    const opening = await opened();
    const { name, device } = opening;
    const side = await acked(device, "Plans for the party", "side-1");
    await answered(device, side.seq);
    const reply = await acked(device, "> Okay.\n\nThanks, that helps");
    await answered(device, reply.seq);
    device.send({ type: "thread_set", thread: "side-1", title: "Party" }, { type: "thread_set", thread: "side-1", pinned: true });
    const stub = syloStub(env, name);
    expect(await runInDurableObject(stub, (instance) => instance.reactAsSylo(reply.seq, "🎉"))).toBe("kept");
    expect(await keptUp(opening)).toEqual(["mem-house-rules"]);
  });
});

describe("the everyday pack and the secrets", { timeout: TEST_MS }, () => {
  it("earns nothing for a stop of a turn mid-reply, or for a stop with nothing running", async () => {
    // A script of its own for every call: a turn another test left behind that asks the model now can't take this one's.
    model.streamFn = (...args) => scriptedModel([{ text: [`${PAST_HOLD}Here is a very long`], stall: true }]).streamFn(...args);
    const opening = await opened(someone(), ["delta_replace"]);
    const { device } = opening;
    device.send({ type: "stop" }, { type: "stop", runId: "no-such-run" });
    await device.drain();
    message(device, "Tell me everything");
    await device.until((frame) => frame.type === "delta", WAIT_MS);
    device.send({ type: "stop" });
    expect(await keptUp(opening)).toEqual(["mem-house-rules"]);
  });

  it("earns nothing for a web search the person's turn ran, nor for one that failed", async () => {
    const scripted = scriptedModel([
      { commands: ['sylo web search --query "fail"'] },
      { text: ["Search is down."] },
      { commands: ['sylo web search --query "opening hours"'] },
      { text: ["Open daily."] },
    ]);
    model.streamFn = scripted.streamFn;
    const opening = await opened();
    const { device } = opening;
    message(device, "When is the museum open?");
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Search is down.", WAIT_MS);
    // A bare "try again" with nothing open reads as a plain yes, which code answers with no model turn: the ask is made in full.
    message(device, "Please look up the opening hours once more");
    // The page the search read is named after the reply, as a line of sources.
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Open daily."), WAIT_MS);
    expect(await keptUp(opening)).toEqual(["mem-house-rules"]);
  });

  it("takes a Mac linked as a device host", async () => {
    const name = someone();
    const opening = await opened(name);
    const response = await syloStub(env, name).fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: name, [ROLE_HEADER]: "host" },
    });
    const host = response.webSocket;
    if (host === null) {
      throw new Error("no host connection");
    }
    host.accept();
    host.send(encodeHostFrame({ type: "hello", minor: 1, afterSeq: 0, client: "sylo-mac/0.1.0" }));
    host.send(
      encodeHostFrame({
        type: "host_hello",
        hostId: "mac-a",
        secret: "s".repeat(43),
        platform: "macos",
        label: "Kitchen Mac",
        app: "x/1",
        ops: [],
        state: "ready",
      }),
    );
    expect(await earns(name, "link-mac")).toEqual(["link-mac"]);
    host.close(1000);
    // The host going is no change of the book; the setting after it is the next award.
    expect(await keptUp(opening)).toEqual(["link-mac", "mem-house-rules"]);
  });

  it("takes a Windows PC linked as a device host, as it takes a Mac", async () => {
    const name = someone();
    const opening = await opened(name);
    const response = await syloStub(env, name).fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: name, [ROLE_HEADER]: "host" },
    });
    const host = response.webSocket;
    if (host === null) {
      throw new Error("no host connection");
    }
    host.accept();
    host.send(encodeHostFrame({ type: "hello", minor: 1, afterSeq: 0, client: "sylo-desktop/0.1.0", caps: ["windows_host"] }));
    host.send(
      encodeHostFrame({
        type: "host_hello",
        hostId: "pc-a",
        secret: "s".repeat(43),
        platform: "windows",
        label: "Den PC",
        app: "x/1",
        ops: [],
        state: "ready",
      }),
    );
    expect(await earns(name, "link-mac")).toEqual(["link-mac"]);
    host.close(1000);
    expect(await keptUp(opening)).toEqual(["link-mac", "mem-house-rules"]);
  });
});
