// The sample-data walk ends with the greeting due: Chat's first focus plays the pretend Sylo's opening once, never beside a real session.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const started = vi.fn();
const session = { chat: undefined as unknown };
const onboarding = { greetingDueAt: null as number | null };

vi.mock("@/api", () => ({ MOCK: true }));
vi.mock("@/core/chat/store", () => ({
  ChatStore: class {
    start = started;
  },
}));
vi.mock("@/features/mepedia/noted/live-link", () => ({ linkNotes: vi.fn() }));
vi.mock("@/features/onboarding/connect/connectors", () => ({ useConnectors: { getState: () => ({ seed: vi.fn() }), subscribe: vi.fn() } }));
vi.mock("@/session/session", () => ({ useSession: { getState: () => session } }));
vi.mock("@/state/onboarding", () => ({
  greetingDue: () => onboarding.greetingDueAt !== null,
  greetingSettled: () => {
    onboarding.greetingDueAt = null;
  },
  useOnboarding: { getState: () => ({ agentName: "Otto", personName: "Jack" }) },
}));
vi.mock("../link", () => ({ linkChat: vi.fn() }));
vi.mock("../ui/samples", () => ({ fenced: (text: string) => text }));
vi.mock("./live", () => ({ linkOnboarding: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  started.mockClear();
  session.chat = undefined;
  onboarding.greetingDueAt = null;
  vi.stubGlobal("__DEV__", true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("standInOpening", () => {
  test("plays the opening once where the greeting is due, and spends it", async () => {
    const { standInOpening } = await import("./dev");
    onboarding.greetingDueAt = Date.now();
    expect(standInOpening()).toBe(true);
    expect(started).toHaveBeenCalledTimes(1);
    expect(onboarding.greetingDueAt).toBeNull();
    expect(standInOpening()).toBe(false);
    expect(started).toHaveBeenCalledTimes(1);
  });

  test("does nothing where no greeting is due", async () => {
    const { standInOpening } = await import("./dev");
    expect(standInOpening()).toBe(false);
    expect(started).not.toHaveBeenCalled();
  });

  test("leaves a real session's greeting to the real Sylo", async () => {
    const { standInOpening } = await import("./dev");
    session.chat = {};
    onboarding.greetingDueAt = Date.now();
    expect(standInOpening()).toBe(false);
    expect(started).not.toHaveBeenCalled();
    expect(onboarding.greetingDueAt).not.toBeNull();
  });
});

describe("the pretend Sylo's connections", () => {
  // A reconnect (a drop, a restart of the store) is told what the first connection heard, in the state it reached, and the opening does not play again.
  const wire = (socket: { onmessage: ((event: { readonly data: unknown }) => void) | null }) => {
    const heard: { type: string; text?: string; email?: string }[] = [];
    socket.onmessage = (event) => heard.push(JSON.parse(String(event.data)));
    return heard;
  };

  test("tells a later connection what was said, and does not begin the opening again", async () => {
    vi.useFakeTimers();
    const { PretendSocket, Story } = await import("./dev");
    const story = new Story();
    const first = new PretendSocket("opening", story);
    const firstHeard = wire(first);
    first.open();
    vi.advanceTimersByTime(600);
    const said = firstHeard.filter((frame) => frame.type === "message").length;
    expect(said).toBe(3);
    first.drop();

    const second = new PretendSocket("opening", story);
    const secondHeard = wire(second);
    second.open();
    vi.advanceTimersByTime(5000);
    expect(secondHeard.filter((frame) => frame.type === "message")).toHaveLength(said);
    expect(secondHeard.map((frame) => frame.type)).toEqual(["welcome", "presence", "message", "message", "message", "onboarding", "pong"]);
    expect(secondHeard.find((frame) => frame.type === "onboarding")).toMatchObject({ email: "asked" });
    vi.useRealTimers();
  });

  test("a later connection is told the state the person's answers took it to", async () => {
    vi.useFakeTimers();
    const { PretendSocket, Story } = await import("./dev");
    const story = new Story();
    const first = new PretendSocket("opening", story);
    wire(first);
    first.open();
    vi.advanceTimersByTime(600);
    first.connected();
    first.drop();
    const second = new PretendSocket("opening", story);
    const heard = wire(second);
    second.open();
    expect(heard.find((frame) => frame.type === "onboarding")).toMatchObject({ email: "checked", import: "asked" });
    expect(heard.filter((frame) => frame.type === "message")).toHaveLength(5);
    vi.useRealTimers();
  });

  test("opens in your Sylo's own name and the person's, never as Sylo", async () => {
    vi.useFakeTimers();
    const { PretendSocket } = await import("./dev");
    const socket = new PretendSocket("opening");
    const heard = wire(socket);
    socket.open();
    vi.advanceTimersByTime(600);
    const said = heard.filter((frame) => frame.type === "message").map((frame) => frame.text ?? "");
    expect(said[0]).toMatch(/^Nice to meet you, Jack\. I'm Otto, and I'm here to take care of everything\./);
    expect(said[2]).toMatch(/^Don't worry, I never send anything unless you ask me to\./);
    expect(said.join("\n")).not.toMatch(/I'm Sylo|;/);
    vi.useRealTimers();
  });

  test("answers the app's ping, so a quiet minute is not taken for a dead connection", async () => {
    const { PretendSocket } = await import("./dev");
    const socket = new PretendSocket("opening");
    const heard = wire(socket);
    socket.open();
    heard.length = 0;
    socket.send('{"v":1,"type":"ping"}');
    expect(heard.map((frame) => frame.type)).toEqual(["pong"]);
  });

  test("keeps what is pasted under the Import card, and moves the story on once it is in", async () => {
    vi.useFakeTimers();
    const { PretendSocket, Story } = await import("./dev");
    const { PretendSylo } = await import("../../mepedia/noted/pretend");
    const { encodeClientFrame } = await import("@sylo/protocol/client/codec");
    const story = new Story();
    story.opened = true;
    story.played = true;
    story.import = "asked";
    const notes = new PretendSylo({ now: () => Date.now(), notes: [], minor: 24, after: 400 });
    const socket = new PretendSocket("skipped", story, notes);
    const heard = wire(socket);
    socket.open();
    socket.send(encodeClientFrame({ type: "hello", minor: 24, afterSeq: 0 }));
    heard.length = 0;
    socket.send(
      encodeClientFrame({
        type: "notes_import",
        opId: "op-1",
        batch: "batch-1",
        from: "chatgpt",
        lines: ["Lives in Lisbon", "Prefers concise answers"],
      } as never),
    );
    vi.advanceTimersByTime(1000);
    // the notes it tells on the way are the notes' own; the import's answer comes before the story moves
    expect(heard.map((frame) => frame.type).filter((type) => ["note_result", "onboarding", "message"].includes(type))).toEqual([
      "note_result",
      "onboarding",
      "message",
    ]);
    expect(heard.find((frame) => frame.type === "onboarding")).toMatchObject({ import: "imported" });
    expect(notes.notes).toHaveLength(2);
    expect(story.import).toBe("imported");
    vi.useRealTimers();
  });
  test("keeps a side chat's words in its own thread, its keeping with it, and erases it as the real Sylo does", async () => {
    const { PretendSocket, Story } = await import("./dev");
    const { encodeClientFrame } = await import("@sylo/protocol/client/codec");
    const story = new Story();
    story.opened = true;
    story.played = true;
    const socket = new PretendSocket("skipped", story);
    const heard = wire(socket);
    socket.open();
    heard.length = 0;
    socket.send(encodeClientFrame({ type: "send", clientMessageId: "c-1", text: "hello side", thread: "t-side" }));
    socket.send(encodeClientFrame({ type: "send", clientMessageId: "c-2", text: "hello main" }));
    const said = heard.filter((frame) => frame.type === "message");
    expect(said[0]).toMatchObject({ text: "hello side", thread: "t-side" });
    expect(said[1]).not.toHaveProperty("thread");

    socket.send(encodeClientFrame({ type: "thread_set", thread: "t-side", title: "Side words" }));
    socket.send(encodeClientFrame({ type: "thread_set", thread: "t-side", pinned: true }));
    expect(heard.filter((frame) => frame.type === "thread").at(-1)).toMatchObject({ thread: "t-side", title: "Side words", pinned: true, archived: false });

    heard.length = 0;
    socket.send(encodeClientFrame({ type: "erase_thread", thread: "t-side" }));
    expect(heard.map((frame) => frame.type)).toEqual(["thread_erased"]);
    // a connection after this one is told the main chat only
    expect(story.told.filter((frame) => frame.type === "message").map((frame) => frame.text)).toEqual(["hello main"]);
    expect(story.threads.size).toBe(0);
  });
});
