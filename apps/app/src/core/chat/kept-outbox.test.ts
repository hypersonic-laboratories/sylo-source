// A message the person sent is never lost to the app being killed before your Sylo took it (client protocol, rule 19): the next launch sends it again,
// under the id it was written with, which your Sylo stores once (rule 18). Each launch is the app's own wiring on one shelf in memory (./test-launch.ts).
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "./fake-edge.ts";
import { OUTBOX_SLOT } from "./kept-outbox.ts";
import { ChatStore } from "./store.ts";
import { AT, DAY_MS, type FakeWebSocket, launch, memoryShelf, onTheirWay, SEALER, settle, welcome } from "./test-launch.ts";

const world = vi.hoisted(() => ({ os: "android", appState: (_state: string): void => undefined }));

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
  Platform: {
    get OS() {
      return world.os;
    },
  },
}));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("../diagnostics/start.ts", () => ({ chatObserver: undefined }));
// a phone asks the edge's health check while its socket isn't open: no network here
vi.mock("./health.ts", () => ({ healthUrlOf: () => undefined, healthCheck: () => undefined, healthProbe: () => undefined, chatProbe: () => undefined }));
// the app's presence, driven by the test as the platform's app state would
vi.mock("../app-presence-platform.ts", async () => {
  const { createAppPresence } = await import("../app-presence.ts");
  return {
    appPresence: createAppPresence({
      onState: (listener) => {
        world.appState = listener;
        return () => undefined;
      },
      later: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    }),
  };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
  world.os = "android";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a message written with no connection, and the app killed before your Sylo took it", () => {
  // breaks if the unsent queue lives only in the session's memory (nothing writes it to the device, or nothing reads it back at launch)
  it("is sent after the next launch's welcome, once, under the id it was written with", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf);
    first.store.send("Book the dentist for Tuesday");
    const [written] = onTheirWay(first.store);
    expect(written?.text).toBe("Book the dentist for Tuesday");
    // the bar says the message goes when the connection is back; then the system kills the app
    first.kill();

    const second = await launch(shelf);
    const socket = second.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    socket.receive(...welcome());
    expect(second.sent("send")).toEqual([{ type: "send", clientMessageId: written?.id, text: "Book the dentist for Tuesday" }]);
  });

  // breaks if an unsent message a day old is dropped, or sends itself with no one looking
  it("comes back as Not sent, and goes nowhere by itself, when the next launch is more than a day later", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf);
    first.store.send("Is the flight still on?");
    first.kill();

    vi.setSystemTime(AT + DAY_MS + 60_000);
    const second = await launch(shelf);
    const socket = second.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    socket.receive(...welcome());
    expect(second.sent("send")).toEqual([]);
    const rows = second.store.getSnapshot().items.flatMap((item) => (item.kind === "person" ? [{ text: item.text, status: item.status }] : []));
    expect(rows).toEqual([{ text: "Is the flight still on?", status: "not_sent" }]);
  });
});

/** What the outbox's slot holds now, as each message's words. */
function keptWords(cache: typeof import("../cache/cache.ts")): string[] {
  const kept = cache.readCached(OUTBOX_SLOT, (value): value is { sends: { text: string }[] } => typeof value === "object" && value !== null);
  return (kept?.sends ?? []).map((send) => send.text);
}

describe("what the device keeps of the messages your Sylo hasn't taken", () => {
  // breaks if the slot is written on the cache's timer, or after the frame: a kill between the frame and the write loses a message the server never stored
  it("holds a message before its frame goes on the wire, and lets go of it at its ack", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf);
    const socket = first.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    socket.receive(...welcome());
    const keptWhenSent: string[][] = [];
    const send = socket.send.bind(socket);
    socket.send = (data: string) => {
      send(data);
      if (socket.sent.at(-1)?.type === "send") {
        keptWhenSent.push(keptWords(first.cache));
      }
    };
    first.store.send("Pay the plumber");
    await settle();
    expect(keptWhenSent).toEqual([["Pay the plumber"]]);
    const [frame] = first.sent("send");
    socket.receive({ type: "ack", clientMessageId: frame?.type === "send" ? frame.clientMessageId : "", seq: 1, at: AT });
    expect(keptWords(first.cache)).toEqual([]);
  });

  // the queue is told on every step: a reply streamed word by word must not write the slot each time (the count the push pins)
  it("writes nothing to the device for a reply streamed while a message waits", async () => {
    const shelf = memoryShelf();
    let writes = 0;
    const setBytes = shelf.setBytes;
    shelf.setBytes = (key, value) => {
      writes += 1;
      setBytes(key, value);
    };
    const first = await launch(shelf);
    const socket = first.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    socket.receive(...welcome());
    first.store.send("Waiting on its ack");
    const before = writes;
    for (let word = 0; word < 500; word += 1) {
      socket.receive({ type: "delta", messageId: "reply-1", text: "word " });
    }
    expect(writes - before).toBe(0);
  });

  // a ghost chat's words are held only in the app's process (AGENTS.md): they are never in the queue, so never kept
  it("never holds a ghost chat's words, sent or not", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf);
    // with no connection a ghost's message is not sent, nor kept for the next one
    expect(first.store.ghostSend("ghost-chat-1", "ghost-msg-1", "Ghost words offline", 0, true, false)).toBe(false);
    first.store.send("Ordinary words");
    const socket = first.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    socket.receive(...welcome());
    expect(first.store.ghostSend("ghost-chat-1", "ghost-msg-2", "Ghost words online", 0, true, false)).toBe(true);
    expect(first.sent("ghost_send")).toHaveLength(1);
    expect(keptWords(first.cache)).toEqual(["Ordinary words"]);
    first.kill();

    const second = await launch(shelf);
    const again = second.sockets.at(-1) as FakeWebSocket;
    again.accept();
    again.receive(...welcome());
    expect(second.sent("ghost_send")).toEqual([]);
    expect(second.sent("send").map((frame) => (frame.type === "send" ? frame.text : ""))).toEqual(["Ordinary words"]);
  });

  // breaks if the outbox outlives a sign-out, or the last owner's chat writes into the next owner's shelf
  it("goes with the cache at sign-out, and the last owner's chat writes nothing to the next owner's", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf);
    first.store.send("Mine, not theirs");
    expect(keptWords(first.cache)).toEqual(["Mine, not theirs"]);
    first.cache.closeCache({ wipe: true });
    expect(first.cache.openCache({ ...SEALER, owner: "account-b.device-1" }, shelf)).toBe(true);
    expect(keptWords(first.cache)).toEqual([]);
    // the old chat is still being torn down, and a word is written in it
    first.store.send("Still mine");
    expect(keptWords(first.cache)).toEqual([]);
  });

  it("sends a message shown not sent again under its own id when the person presses Retry, and forgets one they delete", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf);
    first.store.send("Retry me");
    first.store.send("Delete me");
    const [retry, remove] = onTheirWay(first.store);
    first.kill();

    vi.setSystemTime(AT + 2 * DAY_MS);
    const second = await launch(shelf);
    expect(keptWords(second.cache)).toEqual(["Retry me", "Delete me"]);
    expect(second.store.discardRefused(`p:${remove?.id}`)).toBe(true);
    expect(keptWords(second.cache)).toEqual(["Retry me"]);
    expect(second.store.resend(`p:${retry?.id}`)).toBe(true);
    const socket = second.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    socket.receive(...welcome());
    expect(second.sent("send")).toEqual([{ type: "send", clientMessageId: retry?.id, text: "Retry me" }]);
    // pressed today: a kill before the ack now leaves it to go by itself
    second.kill();
    vi.setSystemTime(AT + 2 * DAY_MS + 60_000);
    const third = await launch(shelf);
    const last = third.sockets.at(-1) as FakeWebSocket;
    last.accept();
    last.receive(...welcome());
    expect(third.sent("send")).toEqual([{ type: "send", clientMessageId: retry?.id, text: "Retry me" }]);
  });

  it("takes a message shown not sent off the screen when the sync shows your Sylo stored it after all", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf);
    first.store.send("Did this go?");
    const [written] = onTheirWay(first.store);
    first.kill();

    vi.setSystemTime(AT + 2 * DAY_MS);
    const second = await launch(shelf);
    const socket = second.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    const stored: ServerFrame = { type: "message", seq: 1, at: AT, from: "person", text: "Did this go?", clientMessageId: written?.id ?? "" };
    socket.receive(welcome(1)[0] as ServerFrame, stored, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    const rows = second.store.getSnapshot().items.flatMap((item) => (item.kind === "person" ? [{ text: item.text, status: item.status }] : []));
    expect(rows).toEqual([{ text: "Did this go?", status: "sent" }]);
    expect(keptWords(second.cache)).toEqual([]);
  });

  // breaks if a restore that comes after the sync takes back a message the sync already showed stored: one key, two rows
  it("takes back nothing the sync already showed stored, when the cache opens after the chat has synced", async () => {
    for (const later of [0, 2 * DAY_MS]) {
      const shelf = memoryShelf();
      vi.setSystemTime(AT);
      const first = await launch(shelf);
      first.store.send("Stored before the ack came");
      const [written] = onTheirWay(first.store);
      first.kill();

      vi.setSystemTime(AT + later);
      const second = await launch(shelf, { cacheLater: true });
      const socket = second.sockets.at(-1) as FakeWebSocket;
      socket.accept();
      const stored: ServerFrame = { type: "message", seq: 1, at: AT, from: "person", text: "Stored before the ack came", clientMessageId: written?.id ?? "" };
      socket.receive(welcome(1)[0] as ServerFrame, stored, { type: "presence", state: "idle", since: AT }, { type: "pong" });
      second.openCache();
      const rows = second.store.getSnapshot().items.flatMap((item) => (item.kind === "person" ? [{ key: item.key, status: item.status }] : []));
      expect(rows).toEqual([{ key: `p:${written?.id}`, status: "sent" }]);
      expect(second.sent("send")).toEqual([]);
      expect(keptWords(second.cache)).toEqual([]);
      second.kill();
    }
  });
});

describe("a watcher of the outbox that throws", () => {
  // Breaks if a watcher's throw escapes the store: told before a message's frame goes, it would keep the frame off the wire and the watchers after it uninformed
  it("costs the message its frame nothing and the watchers after it nothing, and is reported once", async () => {
    const reported: unknown[] = [];
    const sockets: FakeSocket[] = [];
    let next = 0;
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      newId: () => `msg-${++next}`,
      random: () => 0.5,
      now: () => AT,
      reportError: (error) => void reported.push(error),
    });
    // the first word, at the watch, goes to the watcher's own caller: the fault is in what it hears after
    let told = 0;
    store.watchOutbox(() => {
      told += 1;
      if (told > 1) {
        throw new Error("a fault in a keeper");
      }
    });
    let heard = 0;
    store.watchOutbox(() => {
      heard += 1;
    });
    store.start();
    await settle();
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    socket.receive(...welcome());
    const before = heard;
    expect(() => {
      store.send("one");
      store.send("two");
    }).not.toThrow();
    expect(socket.sent.flatMap((frame) => (frame.type === "send" ? [frame.text] : []))).toEqual(["one", "two"]);
    expect(heard - before).toBe(2);
    expect(reported).toHaveLength(1);
    store.stop();
  });
});
