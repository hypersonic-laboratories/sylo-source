// sylo-chat end to end: Node's own WebSocket against a fake Sylo on a local port that speaks the protocol through the shared codec.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { PAGES_MINOR, TURN_NAMES_MINOR } from "@sylo/protocol/client/frames";
import { type ChatEvent, ChatSession } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChatIo, chosenIds, runChat } from "./chat.ts";
import { Connection } from "./connection.ts";
import { FAKE_AT, FakeSylo } from "./fake-sylo.ts";
import { parseChatArgs } from "./options.ts";
import { keyboard, VirtualTerminal } from "./virtual-terminal.ts";

const TOKEN = "t".repeat(43);
const STRANGER = "s".repeat(43);

let fake: FakeSylo;
let home: string;

beforeEach(async () => {
  fake = await FakeSylo.start([TOKEN]);
  home = mkdtempSync(join(tmpdir(), "sylo-chat-"));
  mkdirSync(join(home, ".sylo"));
  writeTokens({ [TOKEN]: "dev-test" });
});

afterEach(async () => {
  await fake.stop();
  rmSync(home, { recursive: true, force: true });
});

function writeTokens(tokens: Readonly<Record<string, string>>): void {
  writeFileSync(join(home, ".sylo", "dev-tokens-local.json"), JSON.stringify(tokens));
}

/** One run of sylo-chat, with the person's lines piped in and what it prints collected. */
class Run {
  output = "";
  readonly input = new PassThrough();
  readonly done: Promise<number>;

  constructor(argv: readonly string[]) {
    const command = parseChatArgs(["--url", fake.url, "--user", "dev-test", "--timeout", "5", ...argv]);
    if (command.kind !== "chat") {
      throw new Error("expected options");
    }
    const output = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        this.output += chunk.toString("utf8");
        callback();
      },
    });
    const io: ChatIo = { home, environ: {}, input: this.input, output };
    this.done = runChat(command.options, io);
  }
}

async function chat(argv: readonly string[], lines: readonly string[] = []): Promise<{ code: number; output: string }> {
  const run = new Run(argv);
  for (const line of lines) {
    run.input.write(`${line}\n`);
  }
  run.input.end();
  const code = await run.done;
  return { code, output: run.output };
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** `text` in pieces of `size` code points, as a stream might cut it. */
function slices(text: string, size: number): string[] {
  const characters = [...text];
  return Array.from({ length: Math.ceil(characters.length / size) }, (_, index) => characters.slice(index * size, (index + 1) * size).join(""));
}

/** Another of the person's devices, connected and synced. */
async function listen(): Promise<{ readonly events: ChatEvent[]; readonly stop: () => void }> {
  const session = new ChatSession({ afterSeq: 0, newId: () => crypto.randomUUID() });
  const events: ChatEvent[] = [];
  return await new Promise((resolve) => {
    const connection = new Connection({
      url: fake.url,
      token: TOKEN,
      session,
      onStatus: () => undefined,
      onStep: (step) => {
        events.push(...step.events);
        if (step.events.some((event) => event.kind === "synced")) {
          resolve({ events, stop: () => connection.stop() });
        }
      },
    });
    connection.start();
  });
}

describe("sylo-chat", () => {
  it("sends in order, each acknowledged once, and every connection gets the messages", async () => {
    const device = await listen();
    const { code, output } = await chat(["--send", "first", "--send", "second"]);
    expect(code).toBe(0);
    expect(fake.framesOf("send")).toEqual([
      expect.objectContaining({ type: "send", text: "first" }),
      expect.objectContaining({ type: "send", text: "second" }),
    ]);
    expect(output).toContain("· delivered as #1\n");
    expect(output).toContain("· delivered as #2\n");
    expect(count(output, "#1 you: first")).toBe(1);
    expect(count(output, "#2 you: second")).toBe(1);
    await vi.waitFor(() => expect(device.events.filter((event) => event.kind === "message")).toHaveLength(2));
    device.stop();
  });

  it("sends into a side thread, and waits for the reply there, not one in the main thread", async () => {
    const run = new Run(["--send", "what did I say?", "--thread", "side-1", "--wait-reply"]);
    run.input.end();
    await vi.waitFor(() => expect(fake.framesOf("send")).toEqual([expect.objectContaining({ text: "what did I say?", thread: "side-1" })]));
    await vi.waitFor(() => expect(run.output).toContain("· delivered as #1"));
    let ended = false;
    void run.done.then(() => {
      ended = true;
    });
    fake.commit("m-main", "A report from the main thread.");
    await vi.waitFor(() => expect(run.output).toContain("#2 your Sylo"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(ended).toBe(false);
    fake.commitInThread("m-side", "You said peonies.", "side-1");
    expect(await run.done).toBe(0);
    expect(run.output).toContain("#3 your Sylo");
    expect(fake.transcript[0]).toMatchObject({ from: "person", thread: "side-1" });
  });

  it("resends a message whose ack a restart lost, with the same id, and shows it once", async () => {
    fake.shouldRestartAfterNextStore = true;
    const { code, output } = await chat(["--send", "survives a deploy"]);
    expect(code).toBe(0);
    expect(output).toContain("your Sylo restarted; trying again");
    expect(count(output, "you: survives a deploy")).toBe(1);
    await vi.waitFor(() => expect(fake.framesOf("send")).toHaveLength(2));
    const [first, again] = fake.framesOf("send");
    expect(again).toEqual(first);
    expect(fake.transcript).toHaveLength(1);
  });

  it("replays the thread and picks up where this machine left off", async () => {
    expect((await chat(["--send", "one", "--send", "two"])).code).toBe(0);
    const since = await chat(["--replay"]);
    expect(since.code).toBe(0);
    expect(since.output).not.toContain("you: one");
    expect(fake.framesOf("hello").at(-1)).toMatchObject({ afterSeq: 2 });
    const all = await chat(["--replay", "--after", "0"]);
    expect(all.output).toContain("#1 you: one\n#2 you: two\n· your Sylo is free\n");
    expect(JSON.parse(readFileSync(join(home, ".sylo", "chat-state.json"), "utf8"))).toEqual({ afterSeq: { [`${fake.url} dev-test`]: 2 } });
  });

  it("says a reaction as it comes, and none of those your Sylo's sync repeats", async () => {
    fake.commit("m-1", "Two places have room.");
    fake.react(1, "👍");
    const replay = await chat(["--replay", "--after", "0"]);
    expect(replay.output).toContain("#1 your Sylo: Two places have room.\n");
    expect(replay.output).not.toContain("reacted");
    const run = new Run(["--after", "0"]);
    // the barrier's pong goes out as the ping is read, so a reaction sent after that comes once the sync is over
    await vi.waitFor(() => expect(fake.framesOf("ping")).toHaveLength(2));
    fake.react(1, "🔥");
    await vi.waitFor(() => expect(run.output).toContain("· you reacted 🔥 to #1\n"));
    run.input.end();
    expect(await run.done).toBe(0);
    expect(run.output).not.toContain("you reacted 👍");
  });

  it("chats from piped lines: sends each, never queues a stop, and leaves once they're delivered", async () => {
    const { code, output } = await chat([], ["hello", "/stop", "/dance", "bye"]);
    expect(code).toBe(0);
    expect(fake.framesOf("send").map((frame) => (frame.type === "send" ? frame.text : ""))).toEqual(["hello", "bye"]);
    expect(fake.framesOf("stop")).toEqual([]);
    expect(output).toContain("! not connected, so stop wasn't sent");
    expect(output).toContain("! there's no /dance");
    expect(output).toContain("#2 you: bye");
  });

  it("sends stop once on an open connection and never again after a reconnect", async () => {
    const run = new Run([]);
    run.input.write("hello\n");
    await vi.waitFor(() => expect(run.output).toContain("#1 you: hello"));
    run.input.write("/stop\n");
    await vi.waitFor(() => expect(fake.framesOf("stop")).toEqual([{ type: "stop" }]));
    fake.closeAll(1001);
    await vi.waitFor(() => expect(fake.framesOf("hello")).toHaveLength(2));
    await vi.waitFor(() => expect(fake.openConnections).toBe(1));
    run.input.end();
    expect(await run.done).toBe(0);
    expect(fake.framesOf("stop")).toHaveLength(1);
    expect(fake.framesOf("send")).toHaveLength(1);
  });

  it("lists, adds, corrects, removes and puts back a note from typed lines, and leaves once each is answered", async () => {
    fake.minor = 7;
    const run = new Run([]);
    await vi.waitFor(() => expect(fake.openConnections).toBe(1));
    const type = async (line: string, shown: string): Promise<void> => {
      run.input.write(`${line}\n`);
      await vi.waitFor(() => expect(run.output).toContain(shown));
    };
    await type("/notes", "your Sylo keeps no notes");
    await type("/note add The spare key is with Ana", "#1 v1 · you: The spare key is with Ana");
    await type("/note edit 1 The spare key is with Ben", "#1 v2 · you: The spare key is with Ben");
    await type("/note topic 1 Home", "#1 v3 · you · Home: The spare key is with Ben");
    await type("/note edit 9 nothing", "note #9 isn't listed here");
    await type("/note remove 1", "note #1 was removed by a device");
    run.input.write("/notes\n");
    await vi.waitFor(() => expect(count(run.output, "your Sylo keeps no notes")).toBe(2));
    await type("/note restore 1", "#1 v5 · you · Home: The spare key is with Ben");
    await type("/note restore 2", "holds no words for note #2");
    run.input.write("/note add One more for the road\n");
    run.input.end();
    expect(await run.done).toBe(0);
    expect(fake.notes.map((note) => `${note.note} v${note.version} ${note.text}`)).toEqual(["2 v1 One more for the road", "1 v5 The spare key is with Ben"]);
    expect(count(run.output, "done: #")).toBe(6);
    // Every op carried its own id, and each that names a note the marker of the store it was listed under.
    const ops = fake.received.flatMap(({ frame }) => ("opId" in frame ? [frame] : []));
    expect(new Set(ops.map((frame) => frame.opId)).size).toBe(ops.length);
    expect(ops.flatMap((frame) => ("store" in frame ? [frame.store] : []))).toEqual(["fake-store", "fake-store", "fake-store", "fake-store"]);
  });

  it("lists the pages and prints one page's article, by its id and by its address, from typed lines", async () => {
    fake.minor = PAGES_MINOR;
    fake.pages.push({
      page: "AAECAwQFBgcICQoLDA0ODw",
      address: "person/ana",
      title: "Ana",
      version: 2,
      by: "you",
      at: FAKE_AT,
      size: 31,
      article: "Ana designs lamps.\n\n## Work\nAt a studio.",
    });
    const run = new Run([]);
    await vi.waitFor(() => expect(fake.openConnections).toBe(1));
    const type = async (line: string, shown: string): Promise<void> => {
      run.input.write(`${line}\n`);
      await vi.waitFor(() => expect(run.output).toContain(shown));
    };
    await type("/pages", "person/ana v2 · you · 31 B · AAECAwQFBgcICQoLDA0ODw: Ana");
    await type("/page AAECAwQFBgcICQoLDA0ODw", "   ## Work");
    expect(run.output).toContain("person/ana v2 · you: Ana");
    await type("/page person/nobody", "your Sylo keeps no such page");
    run.input.write("/page person/ana\n");
    await vi.waitFor(() => expect(count(run.output, "   At a studio.")).toBe(2));
    run.input.end();
    expect(await run.done).toBe(0);
  });

  it("wakes the session to give an op up at its time, with a socket open and with none, and sends it on no later connection", async () => {
    fake.minor = TURN_NAMES_MINOR;
    fake.mutesOps = true;
    const session = new ChatSession({ afterSeq: 0, newId: () => crypto.randomUUID() });
    const events: ChatEvent[] = [];
    const connection = new Connection({ url: fake.url, token: TOKEN, session, onStatus: () => undefined, onStep: (step) => events.push(...step.events) });
    connection.start();
    await vi.waitFor(() => expect(session.isOpen && !session.isSyncing).toBe(true));
    // the fake names its store only once notes change: tell it, as a sync of a real Sylo would
    fake.tell({ type: "notes", store: "fake-store", count: 0, changed: 1 });
    await vi.waitFor(() => expect(session.notes.store).toBe("fake-store"));
    const results = () => events.filter((event) => event.kind === "note_result");
    connection.apply(session.restoreNote("op-open", "fake-store", 1, { text: "words held" }, { giveUpAt: Date.now() + 150 }));
    expect(session.notes.ops.size).toBe(1);
    // no frame comes and none is needed: the connection's own timer wakes the session
    await vi.waitFor(() => expect(results()).toEqual([{ kind: "note_result", opId: "op-open", outcome: "unknown" }]), { timeout: 2000 });
    expect(session.notes.ops.size).toBe(0);
    // and with no socket: made while connected, then cut off before its time
    connection.apply(session.restoreNote("op-cut", "fake-store", 2, { text: "words held" }, { giveUpAt: Date.now() + 150 }));
    await vi.waitFor(() => expect(fake.framesOf("note_restore")).toHaveLength(2));
    fake.closeAll(1006);
    await vi.waitFor(() => expect(results().map((event) => event.opId)).toEqual(["op-open", "op-cut"]), { timeout: 2000 });
    expect(session.isOpen).toBe(false);
    await vi.waitFor(() => expect(fake.framesOf("hello")).toHaveLength(2), { timeout: 3000 });
    await vi.waitFor(() => expect(session.isOpen && !session.isSyncing).toBe(true));
    expect(fake.framesOf("note_restore")).toHaveLength(2);
    connection.stop();
  });

  it("shows the turn a note was changed in on the change and on that turn's reply, and what a removal for good took", async () => {
    fake.minor = TURN_NAMES_MINOR;
    const run = new Run([]);
    await vi.waitFor(() => expect(fake.openConnections).toBe(1));
    fake.tell({ type: "notes", store: "fake-store", count: 0, changed: 1 });
    fake.tell({ type: "note", note: 1, version: 1, at: 5, by: "sylo", text: "Likes oat milk", cause: "turn", turn: "turn-1" });
    fake.delta("m-1", "Noted.", "turn-1");
    fake.commit("m-1", "Noted.", "turn-1");
    fake.tell({ type: "notes", store: "fake-store", count: 0, changed: 3, after: 2, removed: { through: 1 } });
    await vi.waitFor(() => expect(run.output).toContain("every note up to #1 was removed for good"));
    expect(run.output).toContain("· note #1, from your Sylo, in turn turn-1");
    expect(run.output).toContain("#1 · turn turn-1 your Sylo: Noted.");
    run.input.end();
    expect(await run.done).toBe(0);
  });

  it("brings no history in to a Sylo whose welcome did not say history_import: it says how the import stood in one line, why, and exits 1", async () => {
    const path = join(home, "history.json");
    writeFileSync(path, JSON.stringify({ conversations: [{ day: "2023-05-20", messages: [{ role: "person", text: "I adopted a beagle called Juno." }] }] }));
    const { code, output } = await chat(["--import-history", path, "--wait-import"]);
    expect(code).toBe(1);
    expect(output).toContain('{"history_import":{"state":"refused","messages":1,"conversations":1,"parts":1,"cut":"unavailable","carriedOn":0,"seconds":');
    expect(output).toContain("! your Sylo doesn't take a history import on this connection (its welcome didn't say history_import)");
    expect(output).not.toContain("Juno");
    expect(fake.framesOf("source_import")).toEqual([]);
    // A file that is no history file is a bad argument, said before anything connects.
    writeFileSync(path, "{}");
    await expect(chat(["--import-history", path])).rejects.toThrow("--import-history: a history file is an object with conversations");
  });

  it("stops at a refused token with exit code 2, naming the file and the user but never the token", async () => {
    writeTokens({ [STRANGER]: "dev-test" });
    const { code, output } = await chat(["--replay"]);
    expect(code).toBe(2);
    expect(output).toContain(`refused the token for dev-test in ${join(home, ".sylo", "dev-tokens-local.json")} (HTTP 401)`);
    expect(output).not.toContain(STRANGER);
  });

  it("shows a long reply once in a terminal as it streams, and keeps what the person types out of it", async () => {
    const reply = [
      'Short answer: it depends on what you value. The 1990s side won "for decisive control of the midfield" in most accounts.',
      "",
      "The later side had:",
      "- more depth on the bench",
      "- a better record against the top sides",
      "",
      "Want the numbers?",
    ].join("\n");
    const cut = reply.indexOf("\n- a better");
    const terminal = new VirtualTerminal(40);
    const input = keyboard();
    const command = parseChatArgs(["--url", fake.url, "--user", "dev-test", "--timeout", "5"]);
    if (command.kind !== "chat") {
      throw new Error("expected options");
    }
    const done = runChat(command.options, { home, environ: {}, input, output: terminal });
    await vi.waitFor(() => expect(terminal.lines.at(-1)).toBe("idle ›"));
    input.write("who was better?\r");
    await vi.waitFor(() => expect(terminal.lines.at(-2)).toBe("#1 you: who was better?"));
    for (const part of slices(reply.slice(0, cut), 4)) {
      fake.delta("m-1", part);
    }
    await vi.waitFor(() => expect(terminal.lines.at(-1)).toBe("   - more depth on the bench"));
    input.write("hm");
    await vi.waitFor(() => expect(terminal.lines.at(-1)).toBe("idle › hm"));
    for (const part of slices(reply.slice(cut), 4)) {
      fake.delta("m-1", part);
    }
    fake.commit("m-1", reply);
    await vi.waitFor(() => expect(terminal.lines.at(-2)).toBe("   Want the numbers? #2"));
    expect(terminal.lines.slice(3)).toEqual([
      "#1 you: who was better?",
      'your Sylo: Short answer: it depends on what you value. The 1990s side won "for decisive control of the midfield" in most accounts.',
      "",
      "   The later side had:",
      "   - more depth on the bench",
      "your Sylo: …",
      "   - a better record against the top sides",
      "",
      "   Want the numbers? #2",
      "idle › hm",
    ]);
    input.write("\r");
    await vi.waitFor(() => expect(terminal.lines.at(-2)).toBe("#3 you: hm"));
    input.end();
    expect(await done).toBe(0);
  });

  it("stops with exit code 3 when your Sylo speaks a newer protocol", async () => {
    fake.welcomeWire = '{"v":2,"type":"welcome","minor":0,"latestSeq":0}';
    const { code, output } = await chat(["--replay"]);
    expect(code).toBe(3);
    expect(output).toContain("update sylo-chat");
    expect(fake.framesOf("hello")).toHaveLength(1);
  });
});

describe("answering a card by number", () => {
  it("takes the terminal's numbers from 1 for the ids of the latest card's options, or the named card's, and none past them", () => {
    const session = new ChatSession({ afterSeq: 0, newId: () => "c-1" });
    session.connected();
    for (const frame of [
      { v: 1, type: "welcome", minor: 0, latestSeq: 0 },
      { v: 1, type: "card", cardId: "k1", kind: "choice", state: "open", title: "Day?", options: [{ id: "tue", label: "Tue" }], multiple: false },
      {
        v: 1,
        type: "card",
        cardId: "k2",
        kind: "choice",
        state: "open",
        title: "Time?",
        options: [
          { id: "am", label: "Morning" },
          { id: "pm", label: "Evening" },
        ],
        multiple: false,
      },
    ]) {
      session.received(JSON.stringify(frame));
    }
    expect(chosenIds(session, [2], undefined)).toEqual(["pm"]);
    expect(chosenIds(session, [1], "k1")).toEqual(["tue"]);
    expect(chosenIds(session, [3], undefined)).toEqual(["no-option-3"]);
    expect(session.answerCard(undefined, chosenIds(session, [3], undefined)).events).toEqual([{ kind: "not_sent", problem: "bad_choice" }]);
  });
});
