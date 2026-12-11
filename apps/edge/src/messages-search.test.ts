// Searching the conversation, in workerd (client protocol, rules 509 to 517): a dev user's Sylo, whose store is plaintext, answers the
// connection that asked alone with the messages of every thread that hold all of a query's words, in any order, whatever their case and
// accents, newest first, each with an excerpt and its marks; an erased thread's messages are never found, and an older connection gets
// `unknown_frame`. At the desk: a page of 30 and where to go on from, the bound on what one search looks at, a Sylo without keys, the minute's
// lists counted with the notes', and no word of a query or an excerpt in a log line or in storage.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Older } from "@sylo/loop/store";
import {
  CHAT_SEARCH_MINOR,
  type ClientFrame,
  MAX_SEARCH_HITS,
  MAX_SEARCH_QUERY,
  type MessagesSearchFrame,
  type SearchPageFrame,
  type ServerFrame,
  searchPageFrameSchema,
} from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { MAX_SEARCH_LOOK, MessagesSearchDesk, type MessagesSearchHost } from "./messages-search.ts";
import { newAllowances } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { SERVER_MINOR, SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

// Without a model the person's messages wait in the queue, which is all these tests need of them.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function pageOf(frames: readonly ServerFrame[], requestId: string): SearchPageFrame {
  const found = frames.find((frame) => frame.type === "search_page" && frame.requestId === requestId);
  if (found?.type !== "search_page") {
    throw new Error(`no search_page for ${requestId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

const searching = (requestId: string, query: string, before?: number): MessagesSearchFrame => ({
  type: "messages_search",
  requestId,
  query,
  ...(before === undefined ? {} : { before }),
});

describe("searching the conversation, over the wire", () => {
  // seq 1 main, 2 side-1, 3 main, 4 side-2, 5 main
  async function seeded(name: string): Promise<Device> {
    const device = await connect(name);
    await device.open(0, CHAT_SEARCH_MINOR);
    device.send(
      { type: "send", clientMessageId: "c-1", text: "Book the CAFÉ in Lisbon for Friday" },
      { type: "send", clientMessageId: "c-2", text: "Lisbon trip: flights first", thread: "side-1" },
      { type: "send", clientMessageId: "c-3", text: "> Lisbon cafe\n\nThe dentist moved to Tuesday" },
      { type: "send", clientMessageId: "c-4", text: "Which **cafe** did we like in lisbon?", thread: "side-2" },
      { type: "send", clientMessageId: "c-5", text: "Groceries: eggs, oat milk" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 5);
    await device.drain();
    return device;
  }

  it("finds every thread's messages that hold all the words, in any order, newest first, each with its thread, time, author and marked excerpt", async () => {
    const device = await seeded("search-threads");
    const page = pageOf(await ask(device, searching("s-1", "lisbon Cafe")), "s-1");
    expect(page).toEqual({
      type: "search_page",
      requestId: "s-1",
      hits: [
        {
          seq: 4,
          at: expect.any(Number),
          from: "person",
          thread: "side-2",
          excerpt: "Which cafe did we like in lisbon?",
          marks: [
            [6, 10],
            [26, 32],
          ],
        },
        {
          seq: 1,
          at: expect.any(Number),
          from: "person",
          excerpt: "Book the CAFÉ in Lisbon for Friday",
          marks: [
            [9, 13],
            [17, 23],
          ],
        },
      ],
    });
    // A reply's quote is not the reply's words, and a part of a word is found.
    expect(pageOf(await ask(device, searching("s-2", "lisb")), "s-2").hits.map((hit) => hit.seq)).toEqual([4, 2, 1]);
    expect(pageOf(await ask(device, searching("s-3", "dentist tuesday")), "s-3").hits.map((hit) => hit.seq)).toEqual([3]);
    expect(pageOf(await ask(device, searching("s-4", "porto")), "s-4")).toEqual({ type: "search_page", requestId: "s-4", hits: [] });
    // Below where an earlier page stopped.
    expect(pageOf(await ask(device, searching("s-5", "lisbon", 4)), "s-5").hits.map((hit) => hit.seq)).toEqual([2, 1]);
  });

  it("never finds an erased thread's messages, and answers the asking connection alone", async () => {
    const device = await seeded("search-erased");
    const other = await connect("search-erased");
    await other.open(5, CHAT_SEARCH_MINOR);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    await other.drain();
    expect(pageOf(await ask(device, searching("s-1", "lisbon")), "s-1").hits.map((hit) => hit.seq)).toEqual([4, 1]);
    expect(await other.drain()).toEqual([]);
  });

  it("refuses a connection of minor 40 as an unknown frame, and a query empty, white space alone or past 200 code points as invalid", async () => {
    const device = await connect("search-minors");
    await device.open(0, CHAT_SEARCH_MINOR - 1);
    expect(await ask(device, searching("s-1", "lisbon"))).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
    const newer = await connect("search-minors");
    const welcome = await newer.open(0, CHAT_SEARCH_MINOR);
    expect(welcome[0]).toMatchObject({ type: "welcome", minor: CHAT_SEARCH_MINOR, serverMinor: SERVER_MINOR });
    for (const query of ["", "  \n", "a".repeat(MAX_SEARCH_QUERY + 1)]) {
      newer.sendText(JSON.stringify({ v: 1, type: "messages_search", requestId: "s-2", query }));
      expect(await newer.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION }]);
    }
    newer.sendText(JSON.stringify({ v: 1, type: "messages_search", requestId: "s-3", query: "lisbon", before: 0 }));
    expect(await newer.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION }]);
    expect(pageOf(await ask(newer, searching("s-4", "\u{1F994}".repeat(MAX_SEARCH_QUERY))), "s-4")).toEqual({
      type: "search_page",
      requestId: "s-4",
      hits: [],
    });
  });
});

describe("searching the conversation, at the desk", () => {
  async function withDesk(
    name: string,
    run: (
      desk: MessagesSearchDesk,
      seen: { sent: ServerFrame[]; logs: string[]; rekeys: number },
      store: PlainStore,
      room: { ready: boolean; allowances: ReturnType<typeof newAllowances>; storage: DurableObjectStorage },
    ) => Promise<void>,
    transcript?: (store: PlainStore) => MessagesSearchHost["transcript"],
  ): Promise<void> {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      const seen: { sent: ServerFrame[]; logs: string[]; rekeys: number } = { sent: [], logs: [], rekeys: 0 };
      const store = new PlainStore(state.storage, "local");
      const room = { ready: true, allowances: newAllowances(), storage: state.storage };
      const desk = new MessagesSearchDesk({
        log: (event: LogEvent, fields: LogFields) => seen.logs.push(JSON.stringify({ event, ...fields })),
        transcript: transcript === undefined ? store.transcript : transcript(store),
        now: () => Date.now(),
        ready: () => room.ready,
        sendTo: (_socket, frame) => seen.sent.push(frame),
        rekey: () => {
          seen.rekeys += 1;
        },
        get allowances() {
          return room.allowances;
        },
      });
      await run(desk, seen, store, room);
    });
  }

  function socket(): WebSocket {
    const { webSocket } = new Response(null, { status: 101, webSocket: new WebSocketPair()[0] });
    if (webSocket === null) {
      throw new Error("no socket");
    }
    return webSocket;
  }

  it("holds 30 hits at most, newest first, and says where to go on from; the last page says nothing more", async () => {
    await withDesk("search-pages", async (desk, seen, store) => {
      for (let n = 1; n <= 70; n++) {
        await store.transcript.admit({ from: "person", text: n % 2 === 0 ? `tea number ${n}` : `coffee ${n}`, clientMessageId: `c-${n}` }, n * 1000);
      }
      await desk.search(socket(), searching("p-1", "TEA"));
      const first = pageOf(seen.sent, "p-1");
      expect(first.hits).toHaveLength(MAX_SEARCH_HITS);
      expect(first.hits[0]).toMatchObject({ seq: 70, excerpt: "tea number 70", marks: [[0, 3]] });
      expect(first.next).toBe(12);
      expect(searchPageFrameSchema.safeParse(first).success).toBe(true);
      await desk.search(socket(), searching("p-2", "tea", first.next));
      const second = pageOf(seen.sent, "p-2");
      expect(second.hits.map((hit) => hit.seq)).toEqual([10, 8, 6, 4, 2]);
      expect(second.next).toBeUndefined();
    });
  });

  it("looks at 2000 messages at most in one search, and then says where it stopped", async () => {
    const message = (seq: number) => ({ from: "person" as const, text: seq === 1 ? "needle" : "hay", clientMessageId: `c-${seq}`, seq, at: seq });
    // A transcript of 2500 messages, newest first, as the store reads it.
    const older = async (beforeSeq: number | undefined, limit: number): Promise<Older> => {
      const top = Math.min(beforeSeq ?? 2501, 2501) - 1;
      const seqs = Array.from({ length: Math.max(0, Math.min(limit, top)) }, (_, index) => top - index);
      const lowest = seqs.at(-1);
      return { messages: seqs.map(message), looked: seqs.length, ...(lowest === undefined ? {} : { lowest }), more: (lowest ?? 1) > 1 };
    };
    await withDesk(
      "search-bound",
      async (desk, seen) => {
        await desk.search(socket(), searching("b-1", "needle"));
        expect(pageOf(seen.sent, "b-1")).toEqual({ type: "search_page", requestId: "b-1", hits: [], next: 2501 - MAX_SEARCH_LOOK });
        await desk.search(socket(), searching("b-2", "needle", 2501 - MAX_SEARCH_LOOK));
        expect(pageOf(seen.sent, "b-2")).toMatchObject({ hits: [{ seq: 1, excerpt: "needle" }] });
        expect(pageOf(seen.sent, "b-2").next).toBeUndefined();
        expect(seen.logs[0]).toBe(JSON.stringify({ event: "messages.search", hits: 0, looked: MAX_SEARCH_LOOK, more: true }));
      },
      () => ({ older }),
    );
  });

  it("answers a Sylo without keys no_keys, asks for a session, and reads nothing", async () => {
    const read = vi.fn<MessagesSearchHost["transcript"]["older"]>();
    await withDesk(
      "search-locked",
      async (desk, seen, _store, room) => {
        room.ready = false;
        await desk.search(socket(), searching("r-1", "hello"));
        expect(seen.sent).toEqual([{ type: "search_page", requestId: "r-1", hits: [], code: "no_keys" }]);
        expect(seen.rekeys).toBe(1);
        expect(read).not.toHaveBeenCalled();
      },
      () => ({ older: read }),
    );
  });

  it("answers no_keys, and asks for a session, when the store turns out to be locked", async () => {
    await withDesk(
      "search-store-locked",
      async (desk, seen) => {
        await desk.search(socket(), searching("r-1", "hello"));
        expect(seen.sent).toEqual([{ type: "search_page", requestId: "r-1", hits: [], code: "no_keys" }]);
        expect(seen.rekeys).toBe(1);
      },
      () => ({ older: () => Promise.reject(new SealedStoreLocked()) }),
    );
  });

  it("refuses past the minute's 300 lists, counted with the notes', the pages' and the messages around one", async () => {
    await withDesk("search-busy", async (desk, seen, store, room) => {
      await store.transcript.admit({ from: "person", text: "hello", clientMessageId: "c-1" }, 1000);
      for (let n = 0; n < 299; n++) {
        room.allowances.lists.take(Date.now());
      }
      await desk.search(socket(), searching("r-last", "hello"));
      await desk.search(socket(), searching("r-over", "hello"));
      expect(pageOf(seen.sent, "r-last").hits).toHaveLength(1);
      expect(pageOf(seen.sent, "r-over")).toEqual({ type: "search_page", requestId: "r-over", hits: [], code: "busy" });
    });
  });

  it("logs counts and codes, never the query or a word of an excerpt, and writes nothing to storage", async () => {
    await withDesk("search-content", async (desk, seen, store, room) => {
      await store.transcript.admit({ from: "person", text: "the canary-7f3e word, and more", clientMessageId: "c-1" }, 1000);
      const kept = (): string =>
        JSON.stringify([
          room.storage.sql
            .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf%' AND name NOT LIKE 'sqlite%' ORDER BY name")
            .toArray()
            .map((row) => [row.name, room.storage.sql.exec(`SELECT count(*) AS n FROM "${String(row.name)}"`).one().n]),
          [...room.storage.kv.list()].map(([key]) => key),
        ]);
      const before = kept();
      await desk.search(socket(), searching("r-1", "canary-7f3e"));
      await desk.search(socket(), searching("r-2", "query-9b1c"));
      room.ready = false;
      await desk.search(socket(), searching("r-3", "query-4d2a"));
      expect(pageOf(seen.sent, "r-1").hits).toEqual([{ seq: 1, at: 1000, from: "person", excerpt: "the canary-7f3e word, and more", marks: [[4, 15]] }]);
      expect(seen.logs).toEqual([
        JSON.stringify({ event: "messages.search", hits: 1, looked: 1, more: false }),
        JSON.stringify({ event: "messages.search", hits: 0, looked: 1, more: false }),
        JSON.stringify({ event: "messages.search", code: "no_keys" }),
      ]);
      for (const word of ["canary", "query", "word"]) {
        expect(seen.logs.join("\n")).not.toContain(word);
      }
      expect(kept()).toBe(before);
    });
  });
});
