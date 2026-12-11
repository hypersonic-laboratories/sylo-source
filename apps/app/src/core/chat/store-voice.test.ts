// Voice messages and custom words through the chat store: a take goes out as its parts, the person's message comes back carrying it, a clip is
// asked for and put together, and the person's words ride the profile. The session's own rules are the protocol package's tests'; this proves the
// store hands them on to a screen.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, type ServerFrame, TRANSCRIBE_MINOR, VOICE_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SocketLike } from "./connection.ts";
import { ChatStore, type VoiceEvent } from "./store.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
  }

  close(): void {
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame) });
    }
  }
}

async function connected(minor = TRANSCRIBE_MINOR) {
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
    newId: () => `id-${++next}`,
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive(
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "profile", name: "Pip", character: "hedgehog", at: AT },
    { type: "pong" },
  );
  const heard: VoiceEvent[] = [];
  store.onVoice((event) => heard.push(event));
  return { store, socket, heard };
}

const take = (size: number) => ({ bytes: Uint8Array.from({ length: size }, (_, at) => at & 0xff), format: "webm" as const, ms: 4200, peak: 0.62 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a voice message through the store", () => {
  it("sends a take as the frames of one take and answers with the id it will be acknowledged under", async () => {
    const t = await connected();
    expect(t.store.takesVoice).toBe(true);
    const id = t.store.sendVoice(take(70_000));
    expect(id).toBeDefined();
    const parts = t.socket.sent.filter((frame) => frame.type === "voice");
    expect(parts.map((part) => [part.clientMessageId, part.part, part.parts, part.format, part.ms])).toEqual([
      [id, 1, 2, "webm", 4200],
      [id, 2, 2, "webm", 4200],
    ]);
  });

  it("shows the message the take became, with its length and clip, as the person's own", async () => {
    const t = await connected();
    const id = t.store.sendVoice(take(10)) ?? "";
    t.socket.receive({ type: "ack", clientMessageId: id, seq: 1, at: AT });
    t.socket.receive({
      type: "message",
      seq: 1,
      at: AT,
      from: "person",
      text: "Move my dentist to Thursday",
      clientMessageId: id,
      voice: { ms: 4200, clip: "clip-1" },
    });
    const item = t.store.getSnapshot().items.find((each) => each.kind === "person");
    expect(item).toMatchObject({ kind: "person", text: "Move my dentist to Thursday", voice: { ms: 4200, clip: "clip-1" } });
  });

  it("tells the screen why a take was turned away", async () => {
    const t = await connected();
    const id = t.store.sendVoice(take(10)) ?? "";
    t.socket.receive({ type: "voice_result", clientMessageId: id, code: "nothing_heard" });
    expect(t.heard).toEqual([{ kind: "voice_refused", clientMessageId: id, code: "nothing_heard" }]);
  });

  it("says a take cannot go, and sends nothing, for an empty one and for a Sylo from before voice", async () => {
    const t = await connected();
    const sent = t.socket.sent.length;
    expect(t.store.sendVoice({ ...take(1), bytes: new Uint8Array(0) })).toBeUndefined();
    expect(t.heard).toEqual([{ kind: "voice_not_sent", problem: "empty" }]);
    expect(t.socket.sent).toHaveLength(sent);
    const older = await connected(VOICE_MINOR - 1);
    expect(older.store.takesVoice).toBe(false);
    expect(older.store.sendVoice(take(10))).toBeUndefined();
    expect(older.heard).toEqual([{ kind: "voice_not_sent", problem: "unsupported" }]);
  });

  it("has a take written down, tells the screen its words and makes no message of it", async () => {
    const t = await connected();
    expect(t.store.transcribesVoice).toBe(true);
    const id = t.store.draftVoice(take(10)) ?? "";
    expect(t.socket.sent.filter((frame) => frame.type === "voice")).toMatchObject([{ clientMessageId: id, draft: true }]);
    t.socket.receive({ type: "voice_text", clientMessageId: id, text: "Move my dentist to Thursday" });
    expect(t.heard).toEqual([{ kind: "voice_text", clientMessageId: id, text: "Move my dentist to Thursday" }]);
    expect(t.store.getSnapshot().items.find((each) => each.kind === "person")).toBeUndefined();
  });

  it("does not wait for a drafted take the person let go, and says a Sylo from before minor 76 cannot write one down", async () => {
    const t = await connected();
    const id = t.store.draftVoice(take(10)) ?? "";
    t.store.dropVoiceDraft(id);
    t.socket.receive({ type: "voice_text", clientMessageId: id, text: "late" });
    expect(t.heard).toEqual([]);
    const older = await connected(TRANSCRIBE_MINOR - 1);
    expect(older.store.takesVoice).toBe(true);
    expect(older.store.transcribesVoice).toBe(false);
    expect(older.store.draftVoice(take(10))).toBeUndefined();
    expect(older.heard).toEqual([{ kind: "voice_not_sent", problem: "unsupported" }]);
  });

  it("asks for a clip, and hands the screen its bytes once the parts have all come", async () => {
    const t = await connected();
    const requestId = t.store.getVoice("clip-1") ?? "";
    expect(t.socket.sent.at(-1)).toEqual({ type: "voice_get", requestId, clip: "clip-1" });
    t.socket.receive({ type: "voice_audio", requestId, clip: "clip-1", part: 2, parts: 2, format: "webm", data: "BAU" });
    expect(t.heard).toEqual([]);
    t.socket.receive({ type: "voice_audio", requestId, clip: "clip-1", part: 1, parts: 2, format: "webm", data: "AQID" });
    expect(t.heard).toEqual([{ kind: "voice_clip", requestId, clip: "clip-1", format: "webm", bytes: Uint8Array.from([1, 2, 3, 4, 5]) }]);
  });

  it("says a clip is gone when your Sylo has none", async () => {
    const t = await connected();
    const requestId = t.store.getVoice("clip-1") ?? "";
    t.socket.receive({ type: "voice_audio", requestId, clip: "clip-1", code: "not_found" });
    expect(t.heard).toEqual([{ kind: "voice_clip_missing", requestId, clip: "clip-1", code: "not_found" }]);
  });

  it("builds no snapshot for what only a voice screen needs", async () => {
    const t = await connected();
    const before = t.store.getSnapshot();
    const requestId = t.store.getVoice("clip-1") ?? "";
    t.socket.receive({ type: "voice_audio", requestId, clip: "clip-1", code: "not_found" });
    expect(t.store.getSnapshot().items).toEqual(before.items);
  });
});

describe("custom words through the store", () => {
  it("sends the words whole in the profile and reads them back from the one your Sylo tells", async () => {
    const t = await connected();
    expect(t.store.words).toEqual([]);
    const words = [{ word: "Sylo", heard: ["silo"] }, { word: "Mepedia" }];
    expect(t.store.setWords(words)).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ type: "profile", name: "Pip", character: "hedgehog", words });
    t.socket.receive({ type: "profile", name: "Pip", character: "hedgehog", words, at: AT });
    expect(t.store.words).toEqual(words);
  });

  it("refuses a list your Sylo cannot keep, without sending it", async () => {
    const t = await connected();
    const sent = t.socket.sent.length;
    t.store.setWords([{ word: "Sylo" }, { word: "sylo" }]);
    expect(t.socket.sent).toHaveLength(sent);
    expect(t.store.words).toEqual([]);
  });
});
