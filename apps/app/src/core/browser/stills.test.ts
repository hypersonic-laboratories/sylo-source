import { MAX_THUMB_WIDTH, stillContext } from "@sylo/protocol/client/thumbs";
import { afterEach, describe, expect, it } from "vitest";

import type { StillEvent, StillNoneEvent } from "../chat/store.ts";
import { forgetStills, linkStills, openStill, requestStill, type StillChat, type StillSink } from "./stills.ts";
import type { ThumbOpener } from "./thumbs.ts";

/** A JPEG of the shape the checks look at: SOI, a baseline frame header declaring `w` x `h`, a scan's start, EOI. */
function jpeg(w: number, h: number, tail = 4): Uint8Array {
  return Uint8Array.of(
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x0b,
    8,
    h >> 8,
    h & 0xff,
    w >> 8,
    w & 0xff,
    1,
    1,
    0x11,
    0,
    0xff,
    0xda,
    0x00,
    0x04,
    1,
    2,
    ...new Array<number>(tail).fill(7),
    0xff,
    0xd9,
  );
}
const W = 400;
const H = 900;
const AT = 1_700_000_000_000;
/** What a sealed still holds: as packStill makes it, without its limit on the picture (so a server past it can be played). */
function plain(host = "example.com", picture = jpeg(W, H)): Uint8Array {
  const packed = new Uint8Array(1 + host.length + picture.length);
  packed[0] = host.length;
  packed.set(new TextEncoder().encode(host), 1);
  packed.set(picture, 1 + host.length);
  return packed;
}

class FakeChat implements StillChat {
  takesStills = true;
  readonly asked: string[] = [];
  readonly #stills = new Set<(event: StillEvent | StillNoneEvent) => void>();
  readonly #changes = new Set<() => void>();
  getStill(runId: string): void {
    this.asked.push(runId);
  }
  onStill(listener: (event: StillEvent | StillNoneEvent) => void): () => void {
    this.#stills.add(listener);
    return () => this.#stills.delete(listener);
  }
  subscribe(listener: () => void): () => void {
    this.#changes.add(listener);
    return () => this.#changes.delete(listener);
  }
  /** The connection opens or closes. */
  connection(open: boolean): void {
    this.takesStills = open;
    for (const listener of [...this.#changes]) {
      listener();
    }
  }
  tell(runId: string, at = AT, w = W, h = H): void {
    for (const listener of [...this.#stills]) {
      listener({ kind: "still", runId, at, w, h, sealed: Uint8Array.of(9) });
    }
  }
  tellNone(runId: string): void {
    for (const listener of [...this.#stills]) {
      listener({ kind: "still_none", runId });
    }
  }
}

class FakeSink implements StillSink {
  readonly held = new Map<string, { uri: string; host: string; at: number; w: number; h: number } | "none">();
  readonly waiting = new Set<string>();
  has = (runId: string) => this.held.has(runId);
  holdsFull = (runId: string) => {
    const held = this.held.get(runId);
    return held !== undefined && held !== "none" && held.w > MAX_THUMB_WIDTH;
  };
  heldAt = (runId: string) => {
    const held = this.held.get(runId);
    return held === undefined || held === "none" ? undefined : held.at;
  };
  set = (runId: string, still: { uri: string; host: string; at: number; w: number; h: number }) => {
    this.held.set(runId, still);
    this.waiting.delete(runId);
  };
  setNone = (runId: string) => {
    if (!this.held.has(runId)) {
      this.held.set(runId, "none");
    }
    this.waiting.delete(runId);
  };
  asked = (runId: string) => {
    this.waiting.add(runId);
  };
}

/** Hands back `bytes` for anything it is asked, and keeps what it was asked. */
function opener(bytes: Uint8Array | undefined = plain()): ThumbOpener & { readonly asked: { scope: string; ctx: unknown }[] } {
  const asked: { scope: string; ctx: unknown }[] = [];
  return {
    asked,
    openRecord: (scope, ctx) => {
      asked.push({ scope, ctx });
      return bytes;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
  forgetStills();
});

function link(keys: ThumbOpener | null = opener()) {
  const chat = new FakeChat();
  const sink = new FakeSink();
  stops.push(linkStills(chat, async () => keys ?? undefined, sink));
  return { chat, sink, keys };
}

describe("opening a page still", () => {
  const event = (): StillEvent => ({ kind: "still", runId: "run-1", at: AT, w: W, h: H, sealed: Uint8Array.of(9) });

  it("opens it as the conversation's, under its own context, and makes a data address and a host", () => {
    const keys = opener();
    const opened = openStill(keys, event());
    expect(opened?.host).toBe("example.com");
    expect(opened?.uri.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(keys.asked).toEqual([{ scope: "conversation", ctx: stillContext("run-1", AT) }]);
  });

  it("keeps a still with no host", () => {
    expect(openStill(opener(plain("")), event())?.host).toBe("");
  });

  it("refuses what the core refuses", () => {
    expect(openStill({ openRecord: () => undefined }, event())).toBeUndefined();
    expect(
      openStill(
        {
          openRecord: () => {
            throw new Error("bad seal");
          },
        },
        event(),
      ),
    ).toBeUndefined();
  });

  it("refuses what is not a JPEG, or does not open as a still", () => {
    expect(openStill(opener(plain("example.com", Uint8Array.of(1, 2, 3, 4, 5))), event())).toBeUndefined();
    const noEnd = jpeg(W, H).slice(0, -2);
    expect(openStill(opener(plain("example.com", noEnd)), event())).toBeUndefined();
    expect(openStill(opener(Uint8Array.of(200)), event())).toBeUndefined();
  });

  it("refuses a size past 768 x 1536, and one other than the frame said", () => {
    expect(openStill(opener(plain("example.com", jpeg(769, 900))), { ...event(), w: 769 })).toBeUndefined();
    expect(openStill(opener(plain("example.com", jpeg(400, 1537))), { ...event(), h: 1537 })).toBeUndefined();
    expect(openStill(opener(plain("example.com", jpeg(768, 1536))), { ...event(), w: 768, h: 1536 })).toBeDefined();
    expect(openStill(opener(plain("example.com", jpeg(W, H))), { ...event(), w: W + 1 })).toBeUndefined();
  });

  it("refuses a picture past 92000 bytes", () => {
    expect(openStill(opener(plain("example.com", jpeg(W, H, 92_001))), event())).toBeUndefined();
    expect(openStill(opener(plain("example.com", jpeg(W, H, 60_000))), event())).toBeDefined();
  });
});

describe("holding the stills of closed tasks", () => {
  it("asks once, opens the answer and holds it with its host and size", async () => {
    const { chat, sink } = link();
    requestStill("run-1");
    requestStill("run-1");
    expect(chat.asked).toEqual(["run-1"]);
    expect(sink.waiting.has("run-1")).toBe(true);
    chat.tell("run-1");
    await settle();
    const held = sink.held.get("run-1");
    expect(held).toMatchObject({ host: "example.com", at: AT, w: W, h: H });
    expect(sink.waiting.has("run-1")).toBe(false);
    // the answer is held: asking again sends nothing
    requestStill("run-1");
    expect(chat.asked).toEqual(["run-1"]);
  });

  it("holds nothing for a seal the core refuses, a non JPEG or an oversize size, and stops the wait", async () => {
    for (const [name, keys, w, h] of [
      ["bad", { openRecord: () => undefined } as ThumbOpener, W, H],
      ["junk", opener(plain("example.com", Uint8Array.of(1, 2, 3, 4, 5))), W, H],
      ["big", opener(plain("example.com", jpeg(800, 900))), 800, 900],
      ["none", null, W, H],
    ] as const) {
      const { chat, sink } = link(keys);
      requestStill(name);
      chat.tell(name, AT, w, h);
      await settle();
      expect(sink.held.get(name)).toBe("none");
      expect(sink.waiting.has(name)).toBe(false);
      for (const stop of stops.splice(0)) {
        stop();
      }
      forgetStills();
    }
  });

  it("asks again for a screen that draws the page whole when the answer held is none or the small picture, and not once the page at near full size is held", async () => {
    let bytes = plain("example.com", jpeg(256, 512));
    const { chat, sink } = link({ openRecord: () => bytes });
    // an ask made while the task worked: nothing was kept yet
    requestStill("run-1");
    chat.tellNone("run-1");
    requestStill("run-1");
    expect(chat.asked).toEqual(["run-1"]);
    requestStill("run-1", { urgent: true, whole: true });
    expect(chat.asked).toEqual(["run-1", "run-1"]);
    // the small picture of the end comes first
    chat.tell("run-1", AT, 256, 512);
    await settle();
    expect(sink.held.get("run-1")).toMatchObject({ w: 256 });
    requestStill("run-1", { urgent: true, whole: true });
    expect(chat.asked).toEqual(["run-1", "run-1", "run-1"]);
    // the page at near full size comes after it: held, and asked for no more
    bytes = plain();
    chat.tell("run-1", AT + 5);
    await settle();
    expect(sink.held.get("run-1")).toMatchObject({ w: W, at: AT + 5 });
    requestStill("run-1", { urgent: true, whole: true });
    requestStill("run-1", { urgent: true, whole: true, again: true });
    expect(chat.asked).toEqual(["run-1", "run-1", "run-1"]);
  });

  it("sends an ask again only when the screen says the one before came to nothing, never while it may still be answered", () => {
    const { chat } = link();
    requestStill("run-1", { urgent: true, whole: true });
    requestStill("run-1", { urgent: true, whole: true });
    expect(chat.asked).toEqual(["run-1"]);
    requestStill("run-1", { urgent: true, whole: true, again: true });
    expect(chat.asked).toEqual(["run-1", "run-1"]);
  });

  it("marks a task as none when the answer is still_none", async () => {
    const { chat, sink } = link();
    requestStill("run-1");
    chat.tellNone("run-1");
    expect(sink.held.get("run-1")).toBe("none");
    expect(sink.waiting.has("run-1")).toBe(false);
  });

  it("keeps the newest still of a task", async () => {
    const { chat, sink } = link();
    requestStill("run-1");
    chat.tell("run-1", AT + 10);
    await settle();
    chat.tell("run-1", AT);
    await settle();
    expect(sink.heldAt("run-1")).toBe(AT + 10);
  });

  it("asks again after the connection reopens when no answer came, and not when one did", async () => {
    const { chat } = link();
    requestStill("run-1");
    requestStill("run-2");
    chat.tell("run-2");
    await settle();
    chat.connection(false);
    chat.connection(true);
    expect(chat.asked).toEqual(["run-1", "run-2", "run-1"]);
  });

  it("asks when the connection comes, for a task asked of before it was open", () => {
    const chat = new FakeChat();
    chat.takesStills = false;
    const sink = new FakeSink();
    stops.push(linkStills(chat, async () => opener(), sink));
    requestStill("run-1");
    expect(chat.asked).toEqual([]);
    chat.connection(true);
    expect(chat.asked).toEqual(["run-1"]);
    chat.connection(true);
    expect(chat.asked).toEqual(["run-1"]);
  });

  it("asks nothing of a server below minor 95", () => {
    const chat = new FakeChat();
    chat.takesStills = false;
    stops.push(linkStills(chat, async () => opener(), new FakeSink()));
    requestStill("run-1");
    chat.connection(false);
    expect(chat.asked).toEqual([]);
  });

  it("stops hearing when it is stopped", async () => {
    const { chat, sink } = link();
    for (const stop of stops.splice(0)) {
      stop();
    }
    chat.tell("run-1");
    chat.tellNone("run-2");
    await settle();
    expect(sink.held.size).toBe(0);
  });
});

describe("a screen of finished tasks, each asking for its last page", () => {
  /** A clock the test moves, and the timers the link set on it. */
  function clocked() {
    let now = AT;
    const timers: { at: number; run: () => void }[] = [];
    return {
      clock: {
        now: () => now,
        later: (ms: number, run: () => void) => {
          const entry = { at: now + ms, run };
          timers.push(entry);
          return () => timers.splice(timers.indexOf(entry), 1);
        },
      },
      advance(ms: number) {
        now += ms;
        for (const due of timers.filter((each) => each.at <= now)) {
          timers.splice(timers.indexOf(due), 1);
          due.run();
        }
      },
    };
  }

  it("asks for 24 a minute and no more, and the rest as the minute passes, so the server never answers a row 'none' for being asked too often", () => {
    const chat = new FakeChat();
    const sink = new FakeSink();
    const time = clocked();
    stops.push(linkStills(chat, async () => opener(), sink, time.clock));
    for (let index = 0; index < 30; index++) {
      requestStill(`run-${index}`);
    }
    expect(chat.asked).toHaveLength(24);
    expect(chat.asked[0]).toBe("run-0");
    time.advance(30_000);
    expect(chat.asked).toHaveLength(24);
    time.advance(30_100);
    expect(chat.asked).toHaveLength(30);
    expect(chat.asked.slice(24)).toEqual(["run-24", "run-25", "run-26", "run-27", "run-28", "run-29"]);
  });

  it("does not wait on a task whose answer came: only the rows still without one are asked again", async () => {
    const chat = new FakeChat();
    const sink = new FakeSink();
    const time = clocked();
    stops.push(linkStills(chat, async () => opener(), sink, time.clock));
    for (let index = 0; index < 26; index++) {
      requestStill(`run-${index}`);
    }
    chat.tell("run-24");
    await settle();
    time.advance(60_100);
    expect(chat.asked).toEqual([...Array.from({ length: 24 }, (_, index) => `run-${index}`), "run-25"]);
  });

  it("sends the ask of the screen the person is looking at at once, past the 24 a list of rows has used", () => {
    const chat = new FakeChat();
    const sink = new FakeSink();
    const time = clocked();
    stops.push(linkStills(chat, async () => opener(), sink, time.clock));
    for (let index = 0; index < 30; index++) {
      requestStill(`run-${index}`);
    }
    expect(chat.asked).toHaveLength(24);
    requestStill("closed-view", { urgent: true });
    expect(chat.asked).toHaveLength(25);
    expect(chat.asked[24]).toBe("closed-view");
  });
});
