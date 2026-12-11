import { thumbContext } from "@sylo/protocol/client/thumbs";
import { afterEach, describe, expect, it } from "vitest";

import type { ThumbEvent } from "../chat/store.ts";
import {
  type AppFront,
  holdThumbs,
  jpegAddress,
  type Later,
  linkThumbs,
  looksBlank,
  THUMBS_SETTLE_MS,
  type ThumbChat,
  type ThumbOpener,
  type ThumbSink,
  thumbHolds,
} from "./thumbs.ts";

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
/** What every tell says it is (90 x 180), with the weight of a page that has something on it. */
const JPEG = jpeg(90, 180, 3000);

class FakeChat implements ThumbChat {
  readonly sent: boolean[] = [];
  readonly #listeners = new Set<(event: ThumbEvent) => void>();
  watchThumbs(on: boolean): void {
    this.sent.push(on);
  }
  onThumb(listener: (event: ThumbEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  get listening(): number {
    return this.#listeners.size;
  }
  tell(runId: string, at: number, sealed: Uint8Array = Uint8Array.of(9)): void {
    for (const listener of [...this.#listeners]) {
      listener({ kind: "thumb", runId, at, w: 90, h: 180, sealed });
    }
  }
}

class FakeFront implements AppFront {
  front = true;
  readonly #listeners = new Set<() => void>();
  isFront = () => this.front;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  set(front: boolean): void {
    this.front = front;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

class FakeSink implements ThumbSink {
  readonly held = new Map<string, { uri: string; at: number; w: number; h: number }>();
  heldAt = (runId: string) => this.held.get(runId)?.at;
  set = (runId: string, uri: string, meta: { at: number; w: number; h: number }) => {
    this.held.set(runId, { uri, ...meta });
  };
}

/** Hands back `plain` for anything it is asked, and keeps what it was asked (scope, context, envelope) for the tests to read. */
function opener(plain: Uint8Array | undefined = JPEG): ThumbOpener & { readonly asked: unknown[] } {
  const asked: unknown[] = [];
  return {
    asked,
    openRecord: (scope, ctx, envelope) => {
      asked.push({ scope, ctx, envelope });
      return plain;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const releases: (() => void)[] = [];
afterEach(() => {
  for (const release of releases.splice(0)) {
    release();
  }
  expect(thumbHolds()).toBe(0);
});

/** A timer by hand: what is waiting runs when `settle` is called, and a cancelled one never does. */
class Clock {
  #waiting: { run: () => void; ms: number }[] = [];
  readonly later: Later = (run, ms) => {
    const entry = { run, ms };
    this.#waiting.push(entry);
    return () => {
      this.#waiting = this.#waiting.filter((each) => each !== entry);
    };
  };
  get waiting(): number {
    return this.#waiting.length;
  }
  get ms(): number[] {
    return this.#waiting.map((each) => each.ms);
  }
  settle(): void {
    const due = this.#waiting;
    this.#waiting = [];
    for (const entry of due) {
      entry.run();
    }
  }
}

function link(chat: FakeChat, device: () => Promise<ThumbOpener | undefined>, front = new FakeFront(), sink = new FakeSink(), clock = new Clock()) {
  releases.push(linkThumbs(chat, device, front, sink, clock.later));
  return { front, sink, clock };
}

describe("asking for the stills", () => {
  it("asks once for several screens, and stops when the last one goes", () => {
    const chat = new FakeChat();
    const { clock } = link(chat, async () => opener());
    clock.settle();
    expect(chat.sent).toEqual([]);
    const a = holdThumbs();
    const b = holdThumbs();
    clock.settle();
    expect(chat.sent).toEqual([true]);
    a();
    clock.settle();
    expect(chat.sent).toEqual([true]);
    b();
    clock.settle();
    expect(chat.sent).toEqual([true, false]);
  });

  it("settles a change for THUMBS_SETTLE_MS, so a screen that comes and goes within it sends nothing at all", () => {
    const chat = new FakeChat();
    const { clock } = link(chat, async () => opener());
    clock.settle();
    holdThumbs()();
    expect(clock.ms).toEqual([THUMBS_SETTLE_MS]);
    expect(clock.waiting).toBe(1);
    clock.settle();
    expect(chat.sent).toEqual([]);
    // on, then off then on again within the wait: one frame
    const release = holdThumbs();
    release();
    const again = holdThumbs();
    clock.settle();
    expect(chat.sent).toEqual([true]);
    again();
    clock.settle();
    expect(chat.sent).toEqual([true, false]);
  });

  it("counts a release once, however often it is called", () => {
    const chat = new FakeChat();
    const { clock } = link(chat, async () => opener());
    const a = holdThumbs();
    const b = holdThumbs();
    a();
    a();
    expect(thumbHolds()).toBe(1);
    clock.settle();
    expect(chat.sent).toEqual([true]);
    b();
    clock.settle();
    expect(chat.sent).toEqual([true, false]);
  });

  it("asks only while the app is in front", () => {
    const chat = new FakeChat();
    const { front, clock } = link(chat, async () => opener());
    const release = holdThumbs();
    clock.settle();
    front.set(false);
    clock.settle();
    front.set(false);
    clock.settle();
    front.set(true);
    clock.settle();
    expect(chat.sent).toEqual([true, false, true]);
    release();
    clock.settle();
    expect(chat.sent).toEqual([true, false, true, false]);
  });

  it("asks when it is linked while a screen already shows them, and in the background it asks for none", () => {
    const release = holdThumbs();
    const chat = new FakeChat();
    const { clock } = link(chat, async () => opener());
    clock.settle();
    expect(chat.sent).toEqual([true]);
    const hidden = new FakeChat();
    const front = new FakeFront();
    front.front = false;
    const other = link(hidden, async () => opener(), front);
    other.clock.settle();
    expect(hidden.sent).toEqual([]);
    release();
  });

  it("says nothing after it is let go, not even what was waiting", () => {
    const chat = new FakeChat();
    const clock = new Clock();
    const stop = linkThumbs(chat, async () => opener(), new FakeFront(), new FakeSink(), clock.later);
    const release = holdThumbs();
    stop();
    expect(clock.waiting).toBe(0);
    release();
    clock.settle();
    expect(chat.sent).toEqual([]);
    expect(chat.listening).toBe(0);
  });
});

describe("opening a still", () => {
  it("opens it under the run and time the frame names, and holds it as a data address with its time and size", async () => {
    const chat = new FakeChat();
    const device = opener();
    const { sink } = link(chat, async () => device);
    chat.tell("run-1", 5000, Uint8Array.of(7, 7));
    await settle();
    expect(device.asked).toEqual([{ scope: "conversation", ctx: thumbContext("run-1", 5000), envelope: Uint8Array.of(7, 7) }]);
    expect(sink.held.get("run-1")).toEqual({ uri: `data:image/jpeg;base64,${btoa(String.fromCharCode(...JPEG))}`, at: 5000, w: 90, h: 180 });
  });

  it("never lets an older still replace a newer one, whichever arrives last", async () => {
    const chat = new FakeChat();
    const device = opener();
    const { sink } = link(chat, async () => device);
    chat.tell("run-1", 8000);
    await settle();
    chat.tell("run-1", 4000);
    await settle();
    expect(sink.heldAt("run-1")).toBe(8000);
    // the older one was not even opened
    expect(device.asked).toHaveLength(1);
    // two in flight at once settle on the newer
    chat.tell("run-2", 1000);
    chat.tell("run-2", 2000);
    chat.tell("run-2", 1500);
    await settle();
    expect(sink.heldAt("run-2")).toBe(2000);
  });

  it("holds no still of a page that had not painted, and keeps the last one with something on it", async () => {
    const chat = new FakeChat();
    let plain: Uint8Array = JPEG;
    const device: ThumbOpener = { openRecord: () => plain };
    const { sink } = link(chat, async () => device);
    // a task whose first still is a cream page has none: its row keeps its placeholder
    plain = jpeg(90, 180, 200);
    chat.tell("run-1", 1000);
    await settle();
    expect(sink.held.has("run-1")).toBe(false);
    // one with something on it is held, and a blank one after it (the end's, taken before the page painted) does not replace it
    plain = JPEG;
    chat.tell("run-1", 2000);
    await settle();
    plain = jpeg(90, 180, 200);
    chat.tell("run-1", 3000);
    await settle();
    expect(sink.heldAt("run-1")).toBe(2000);
  });

  it("calls a still blank by its weight against its size, not by its size alone", () => {
    // flat pages measured at the widths the box takes (128 x 256: about 1.1 kB; 256 x 512: 2.7 kB), and busy ones at several times that
    expect(looksBlank(1140, 128, 256)).toBe(true);
    expect(looksBlank(2700, 256, 512)).toBe(true);
    // a sparse page (a sign-in form) at the lowest quality the box takes is not blank
    expect(looksBlank(2200, 128, 256)).toBe(false);
    expect(looksBlank(4300, 256, 512)).toBe(false);
    expect(looksBlank(4500, 128, 256)).toBe(false);
    // a page at near full size has its own figure: flat 18.7 kB and the sparse page 24.3 kB at 768 x 1491
    expect(looksBlank(18_700, 768, 1491)).toBe(true);
    expect(looksBlank(24_300, 768, 1491)).toBe(false);
    expect(looksBlank(9800, 256, 512)).toBe(false);
  });

  it("keeps the greatest time it has opened: one that did not open blocks nothing after it, and is tried again", async () => {
    const chat = new FakeChat();
    let plain: Uint8Array | undefined;
    const device = {
      asked: 0,
      openRecord: () => {
        device.asked += 1;
        return plain;
      },
    };
    const { sink } = link(chat, async () => device);
    // a junk envelope that claims a huge time, and a real one that fails once
    plain = undefined;
    chat.tell("a", 9_000_000_000_000);
    await settle();
    expect(sink.held.size).toBe(0);
    plain = JPEG;
    chat.tell("a", 5000);
    await settle();
    expect(sink.heldAt("a")).toBe(5000);
    // the same time sent again after a failure is opened again
    plain = undefined;
    chat.tell("b", 7000);
    await settle();
    plain = JPEG;
    chat.tell("b", 7000);
    await settle();
    expect(sink.heldAt("b")).toBe(7000);
    // and once opened, an older or the same one is not opened at all
    const before = device.asked;
    chat.tell("b", 7000);
    chat.tell("b", 6000);
    await settle();
    expect(device.asked).toBe(before);
  });

  it("holds no entry for a still it can't open, one that isn't a JPEG, or one that is too big", async () => {
    const chat = new FakeChat();
    let plain: Uint8Array | undefined;
    const { sink } = link(chat, async () => ({ openRecord: () => plain }));
    plain = undefined;
    chat.tell("a", 1);
    plain = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 1, 2);
    chat.tell("b", 1);
    plain = jpeg(90, 180, 12_300);
    chat.tell("c", 1);
    // a small file that declares a huge picture, one that declares another size than the frame, one cut short of its end
    plain = jpeg(65535, 65535);
    chat.tell("d", 1);
    plain = jpeg(120, 180);
    chat.tell("e", 1);
    plain = jpeg(90, 180).slice(0, -2);
    chat.tell("f", 1);
    await settle();
    expect(sink.held.size).toBe(0);
  });

  it("survives a core that throws", async () => {
    const chat = new FakeChat();
    const { sink } = link(chat, async () => ({
      openRecord: () => {
        throw new Error("core");
      },
    }));
    chat.tell("a", 1);
    await settle();
    expect(sink.held.size).toBe(0);
  });

  it("holds nothing where this device has no keys, and tries again when they come", async () => {
    const chat = new FakeChat();
    let keys: ThumbOpener | undefined;
    let resolved = 0;
    const { sink } = link(chat, async () => {
      resolved += 1;
      return keys;
    });
    chat.tell("a", 1);
    await settle();
    expect(sink.held.size).toBe(0);
    keys = opener();
    chat.tell("a", 2);
    await settle();
    chat.tell("b", 3);
    await settle();
    expect(sink.heldAt("a")).toBe(2);
    expect(sink.heldAt("b")).toBe(3);
    // the keys are looked for once they were found
    expect(resolved).toBe(2);
  });

  it("tells the connection it no longer asks when it is let go while it was asking, and says nothing when it was not", () => {
    const chat = new FakeChat();
    const clock = new Clock();
    const stop = linkThumbs(chat, async () => opener(), new FakeFront(), new FakeSink(), clock.later);
    const release = holdThumbs();
    clock.settle();
    expect(chat.sent).toEqual([true]);
    stop();
    expect(chat.sent).toEqual([true, false]);
    release();
    // one that never asked has nothing to take back
    const quiet = new FakeChat();
    linkThumbs(quiet, async () => opener(), new FakeFront(), new FakeSink(), new Clock().later)();
    expect(quiet.sent).toEqual([]);
  });

  it("takes none after it is let go", async () => {
    const chat = new FakeChat();
    const sink = new FakeSink();
    const stop = linkThumbs(chat, async () => opener(), new FakeFront(), sink, new Clock().later);
    chat.tell("a", 1);
    stop();
    await settle();
    expect(sink.held.size).toBe(0);
  });
});

describe("a data address", () => {
  const address = (bytes: Uint8Array) => `data:image/jpeg;base64,${btoa(String.fromCharCode(...bytes))}`;
  it("is made only of a JPEG within the limit", () => {
    expect(jpegAddress(JPEG)).toBe(address(JPEG));
    expect(jpegAddress(JPEG, { w: 90, h: 180 })).toBe(address(JPEG));
    expect(jpegAddress(Uint8Array.of(0xff, 0xd8))).toBeUndefined();
    expect(jpegAddress(new Uint8Array(0))).toBeUndefined();
  });

  it("refuses a size past 256 x 1024, a size the frame did not say, a missing end and a missing frame header", () => {
    expect(jpegAddress(jpeg(256, 1024))).toBe(address(jpeg(256, 1024)));
    expect(jpegAddress(jpeg(257, 100))).toBeUndefined();
    expect(jpegAddress(jpeg(100, 1025))).toBeUndefined();
    expect(jpegAddress(jpeg(0, 100))).toBeUndefined();
    expect(jpegAddress(jpeg(65535, 65535))).toBeUndefined();
    expect(jpegAddress(JPEG, { w: 90, h: 181 })).toBeUndefined();
    expect(jpegAddress(JPEG, { w: 91, h: 180 })).toBeUndefined();
    expect(jpegAddress(JPEG.slice(0, -2))).toBeUndefined();
    // SOI, EOI and padding alone declare no size
    expect(jpegAddress(Uint8Array.of(0xff, 0xd8, 1, 2, 3, 4, 0xff, 0xd9))).toBeUndefined();
    expect(jpegAddress(Uint8Array.of(0xff, 0xd8, 0xff, 0xda, 0, 4, 1, 2, 0xff, 0xd9))).toBeUndefined();
  });
});
