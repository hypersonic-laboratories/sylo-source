import { describe, expect, test } from "vitest";
import { viewOfferFrameSchema } from "../client/frames.ts";
import {
  chunkWire,
  encodeDown,
  encodeUp,
  encodeViewMsg,
  isPageMoved,
  isViewGone,
  isViewMsg,
  MAX_COPIED_CHARS,
  MAX_VIEW_MESSAGE_BYTES,
  NOTE_BUCKET,
  pageMovedWire,
  Reassembly,
  readChunkWire,
  readDown,
  readPageMoved,
  readUp,
  readViewGone,
  readViewMsg,
  slices,
  VIEW_CHUNK_BYTES,
  viewGoneWire,
} from "./view.ts";

describe("the sealed view's link frames", () => {
  test("a chunk round-trips and is recognised by its prefix", () => {
    const text = encodeViewMsg({ view: "view-1", more: true, data: new Uint8Array([1, 2, 3]) });
    expect(isViewMsg(text)).toBe(true);
    expect(readViewMsg(text)).toEqual({ view: "view-1", more: true, data: new Uint8Array([1, 2, 3]) });
  });

  test("a chunk with another member, a bad view id, a bad flag or too much data is refused", () => {
    const good = { v: 1, type: "view_msg", view: "view-1", more: false, data: "AQID" };
    expect(readViewMsg(JSON.stringify(good))?.data).toEqual(new Uint8Array([1, 2, 3]));
    for (const bad of [
      { ...good, extra: 1 },
      { ...good, view: "a b" },
      { ...good, more: 1 },
      { ...good, data: "!" },
      { ...good, v: 2 },
    ]) {
      expect(readViewMsg(JSON.stringify(bad))).toBeUndefined();
    }
    expect(readViewMsg(JSON.stringify({ ...good, data: Buffer.alloc(VIEW_CHUNK_BYTES + 1).toString("base64url") }))).toBeUndefined();
    expect(readViewMsg("not json")).toBeUndefined();
  });

  test("a message is cut into slices, carried with a flag byte, and put back together", () => {
    const message = Uint8Array.from({ length: VIEW_CHUNK_BYTES * 2 + 5 }, (_, at) => at % 251);
    const parts = slices(message);
    expect(parts.map((part) => part.length)).toEqual([VIEW_CHUNK_BYTES, VIEW_CHUNK_BYTES, 5]);
    const whole = new Reassembly();
    let done: unknown;
    parts.forEach((part, at) => {
      const wire = readChunkWire(chunkWire(part, at < parts.length - 1));
      done = whole.push(wire?.data ?? new Uint8Array(), wire?.more ?? false);
    });
    expect(done).toEqual(message);
    expect(slices(new Uint8Array())).toHaveLength(1);
    expect(readChunkWire(new Uint8Array([2, 1]))).toBeUndefined();
    expect(readChunkWire(new Uint8Array())).toBeUndefined();
  });

  test("a message past the cap is refused and the next one starts clean", () => {
    const whole = new Reassembly();
    const slice = new Uint8Array(VIEW_CHUNK_BYTES);
    let result: unknown;
    for (let at = 0; at <= MAX_VIEW_MESSAGE_BYTES / VIEW_CHUNK_BYTES + 1 && result !== "too_big"; at++) {
      result = whole.push(slice, true);
    }
    expect(result).toBe("too_big");
    expect(whole.push(new Uint8Array([7]), false)).toEqual(new Uint8Array([7]));
  });
});

describe("what a sealed message holds", () => {
  test("a frame and a control note go down; a tap, text and a key go up", () => {
    const frame = {
      kind: "frame",
      width: 390,
      height: 844,
      seq: 7,
      at: 1_790_000_000_123,
      doc: "A1B2.c-3_d",
      jpeg: new Uint8Array([0xff, 0xd8, 1, 2]),
    } as const;
    expect(readDown(encodeDown(frame))).toEqual(frame);
    expect(() => encodeDown({ ...frame, doc: "has space" })).toThrow(RangeError);
    expect(readDown(encodeDown({ kind: "stale" }))).toEqual({ kind: "stale" });
    expect(readDown(encodeDown({ kind: "control", control: "person" }))).toEqual({ kind: "control", control: "person" });
    expect(readDown(encodeDown({ kind: "closed" }))).toEqual({ kind: "closed" });
    // An extension that takes scrolls and drags says so in its control note; one that doesn't, says nothing, and reads as before.
    expect(readDown(encodeDown({ kind: "control", control: "sylo", gestures: true }))).toEqual({ kind: "control", control: "sylo", gestures: true });
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"control","control":"person","gestures":"yes"}')]))).toEqual({
      kind: "control",
      control: "person",
    });
    // An extension that takes the shape of the device's picture says so too, and a flag that is not exactly true reads as none.
    expect(readDown(encodeDown({ kind: "control", control: "person", gestures: true, shape: true }))).toEqual({
      kind: "control",
      control: "person",
      gestures: true,
      shape: true,
    });
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"control","control":"person","shape":1}')]))).toEqual({
      kind: "control",
      control: "person",
    });
    // An extension that sends what the page copied says so too (`copy`), and a flag that is not exactly true reads as none.
    expect(readDown(encodeDown({ kind: "control", control: "person", copy: true }))).toEqual({ kind: "control", control: "person", copy: true });
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"control","control":"person","copy":"yes"}')]))).toEqual({
      kind: "control",
      control: "person",
    });
    // What the page copied is plain text of at most MAX_COPIED_CHARS; a longer one is said to be too long and carries none of the text.
    expect(readDown(encodeDown({ kind: "copied", text: "sk-fixture-1234" }))).toEqual({ kind: "copied", text: "sk-fixture-1234" });
    expect(readDown(encodeDown({ kind: "copied", text: "x".repeat(MAX_COPIED_CHARS) }))).toEqual({ kind: "copied", text: "x".repeat(MAX_COPIED_CHARS) });
    expect(readDown(encodeDown({ kind: "copied", text: "x".repeat(MAX_COPIED_CHARS + 1) }))).toBeUndefined();
    expect(readDown(encodeDown({ kind: "copied", text: "" }))).toBeUndefined();
    expect(readDown(encodeDown({ kind: "copied", tooLong: true }))).toEqual({ kind: "copied", tooLong: true });
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"copied","text":5}')]))).toBeUndefined();
    // a note that says too long carries none of the text it may also hold
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"copied","tooLong":true,"text":"x"}')]))).toEqual({
      kind: "copied",
      tooLong: true,
    });
    // A refusal of the device's take is a `sylo` note with `refused`; it means nothing on any other note, and a reader that does not know it reads a plain `sylo` note.
    expect(readDown(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true, refused: true }))).toEqual({
      kind: "control",
      control: "sylo",
      gestures: true,
      shape: true,
      refused: true,
    });
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"control","control":"person","refused":true}')]))).toEqual({
      kind: "control",
      control: "person",
    });
    // `moved` (another view's take moved the window's control away) is read only on a `sylo` note; a reader that does not know it reads a plain `sylo` note
    expect(readDown(encodeDown({ kind: "control", control: "sylo", gestures: true, moved: true }))).toEqual({
      kind: "control",
      control: "sylo",
      gestures: true,
      moved: true,
    });
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"control","control":"person","moved":true}')]))).toEqual({
      kind: "control",
      control: "person",
    });
    expect(readDown(new Uint8Array([2, ...new TextEncoder().encode('{"kind":"control","control":"sylo","moved":"yes"}')]))).toEqual({
      kind: "control",
      control: "sylo",
    });
    for (const up of [
      { kind: "tap", x: 10, y: 20.5, seen: 7 },
      { kind: "scroll", x: 10, y: 20.5, dx: 0, dy: -360, seen: 7 },
      { kind: "drag", phase: "start", x: 10, y: 20, seen: 7 },
      { kind: "drag", phase: "move", x: 12, y: 24, seen: 7 },
      { kind: "drag", phase: "end", x: 12, y: 24, seen: 7 },
      { kind: "text", text: "hello", seen: 0 },
      { kind: "key", key: "Enter", seen: 4_294_967_295 },
      { kind: "take", seen: 3 },
      { kind: "shape", width: 391, height: 612 },
      { kind: "copies" },
      { kind: "copy" },
      { kind: "end" },
    ] as const) {
      expect(readUp(encodeUp(up))).toEqual(up);
    }
  });

  test("a note is padded to a bucket so its size says nothing of a typed word, and still reads", () => {
    const sizes = new Set(["a", "hello", "a longer word than that one"].map((text) => encodeUp({ kind: "text", text, seen: 1 }).length));
    expect([...sizes]).toEqual([NOTE_BUCKET]);
    expect(encodeUp({ kind: "end" }).length).toBe(NOTE_BUCKET);
    expect(encodeDown({ kind: "control", control: "sylo" }).length % NOTE_BUCKET).toBe(0);
    expect(encodeUp({ kind: "text", text: "x".repeat(300), seen: 1 }).length % NOTE_BUCKET).toBe(0);
  });

  test("an input that is not one of those is refused", () => {
    const send = (value: unknown) => readUp(new Uint8Array([2, ...new TextEncoder().encode(JSON.stringify(value))]));
    expect(send({ kind: "tap", x: -1, y: 2, seen: 1 })).toBeUndefined();
    expect(send({ kind: "tap", x: "1", y: 2, seen: 1 })).toBeUndefined();
    expect(send({ kind: "text", text: "", seen: 1 })).toBeUndefined();
    expect(send({ kind: "scroll", x: 1, y: 2, dx: 0, dy: 10_001, seen: 1 })).toBeUndefined();
    expect(send({ kind: "scroll", x: 1, y: 2, dx: 0, seen: 1 })).toBeUndefined();
    expect(send({ kind: "scroll", x: -1, y: 2, dx: 0, dy: 1, seen: 1 })).toBeUndefined();
    expect(send({ kind: "drag", phase: "over", x: 1, y: 2, seen: 1 })).toBeUndefined();
    expect(send({ kind: "drag", phase: "move", x: 1, seen: 1 })).toBeUndefined();
    expect(send({ kind: "key", key: "Meta", seen: 1 })).toBeUndefined();
    // A shape's sides are whole points from 100 to 8192, and it names no picture.
    expect(send({ kind: "shape", width: 99, height: 600 })).toBeUndefined();
    expect(send({ kind: "shape", width: 400, height: 8193 })).toBeUndefined();
    expect(send({ kind: "shape", width: 400.5, height: 600 })).toBeUndefined();
    expect(send({ kind: "shape", width: "400", height: 600 })).toBeUndefined();
    expect(send({ kind: "shape", width: 400 })).toBeUndefined();
    // An input names the picture it was made on: one that doesn't, or names a number that can't be one, is refused.
    expect(send({ kind: "tap", x: 1, y: 2 })).toBeUndefined();
    expect(send({ kind: "take" })).toBeUndefined();
    expect(send({ kind: "tap", x: 1, y: 2, seen: -1 })).toBeUndefined();
    expect(send({ kind: "tap", x: 1, y: 2, seen: 1.5 })).toBeUndefined();
    expect(send({ kind: "control", control: "person" })).toBeUndefined();
    expect(send({ kind: "navigate", url: "https://example.com" })).toBeUndefined();
    expect(readUp(new Uint8Array([9, 1]))).toBeUndefined();
    expect(readUp(new Uint8Array([2, 0xff]))).toBeUndefined();
    expect(readDown(new Uint8Array([1, 0, 0, 0, 0]))).toBeUndefined();
  });
});

describe("the tabs of a window a view shows", () => {
  const note = (value: object): Uint8Array => new Uint8Array([2, ...new TextEncoder().encode(JSON.stringify(value))]);

  test("a tabs note goes down whole, and a control note says whether the extension lists tabs", () => {
    const tabs = [
      { id: "t1", title: "Shop", host: "shop.example.com", current: false },
      { id: "t2", title: "", host: "", current: true },
    ];
    expect(readDown(encodeDown({ kind: "tabs", tabs }))).toEqual({ kind: "tabs", tabs });
    expect(readDown(encodeDown({ kind: "tabs", tabs: [] }))).toEqual({ kind: "tabs", tabs: [] });
    expect(readDown(encodeDown({ kind: "control", control: "person", tabs: true }))).toEqual({ kind: "control", control: "person", tabs: true });
    // a flag that is not exactly true reads as none
    expect(readDown(note({ kind: "control", control: "person", tabs: "yes" }))).toEqual({ kind: "control", control: "person" });
    // the padded note is a multiple of the bucket, so the edge learns little of the list
    expect(encodeDown({ kind: "tabs", tabs }).length % NOTE_BUCKET).toBe(0);
  });

  test("a tabs note that is not exactly a list of tabs is not read", () => {
    const one = { id: "t1", title: "a", host: "b", current: false };
    expect(readDown(note({ kind: "tabs" }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: "t1" }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: [{ ...one, id: "has space" }] }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: [{ ...one, id: "" }] }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: [{ ...one, title: "x".repeat(121) }] }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: [{ ...one, host: "x".repeat(121) }] }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: [{ ...one, current: "yes" }] }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: [{ id: "t1", title: "a", host: "b" }] }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: [null] }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: Array.from({ length: 25 }, (_, n) => ({ ...one, id: `t${n}` })) }))).toBeUndefined();
    expect(readDown(note({ kind: "tabs", tabs: Array.from({ length: 24 }, (_, n) => ({ ...one, id: `t${n}` })) }))?.kind).toBe("tabs");
  });

  test("a choice of a tab goes up, names no picture, and only a name a tab can have", () => {
    expect(readUp(encodeUp({ kind: "tab", id: "t3" }))).toEqual({ kind: "tab", id: "t3" });
    expect(readUp(note({ kind: "tab" }))).toBeUndefined();
    expect(readUp(note({ kind: "tab", id: 3 }))).toBeUndefined();
    expect(readUp(note({ kind: "tab", id: "t 3" }))).toBeUndefined();
    expect(readUp(note({ kind: "tab", id: "t".repeat(17) }))).toBeUndefined();
    // and the ask for the list, which names nothing
    expect(readUp(encodeUp({ kind: "tabs" }))).toEqual({ kind: "tabs" });
  });
});

describe("the acknowledgement of an input", () => {
  const note = (value: object) => encodeUp(value as never);

  test("a tap, a word and a key may carry a number, and come back with it, and one without is as before", () => {
    expect(readUp(encodeUp({ kind: "tap", x: 4, y: 5, seen: 2, n: 7 }))).toEqual({ kind: "tap", x: 4, y: 5, seen: 2, n: 7 });
    expect(readUp(encodeUp({ kind: "text", text: "a", seen: 2, n: 8 }))).toEqual({ kind: "text", text: "a", seen: 2, n: 8 });
    expect(readUp(encodeUp({ kind: "key", key: "Enter", seen: 2, n: 9 }))).toEqual({ kind: "key", key: "Enter", seen: 2, n: 9 });
    expect(readUp(encodeUp({ kind: "tap", x: 4, y: 5, seen: 2 }))).toEqual({ kind: "tap", x: 4, y: 5, seen: 2 });
  });

  test("a number that is not a whole number from 1 up is not read, the input with it is not read", () => {
    for (const n of [0, -1, 1.5, "7", null, 0x1_0000_0000]) {
      expect(readUp(note({ kind: "tap", x: 4, y: 5, seen: 2, n }))).toBeUndefined();
    }
  });

  test("a number on any other note is not read: the note opens without it, whatever the number is, so an extra field never ends a view", () => {
    const others = [
      { kind: "scroll", x: 4, y: 5, dx: 0, dy: 40, seen: 2 },
      { kind: "drag", phase: "move", x: 4, y: 5, seen: 2 },
      { kind: "take", seen: 2 },
      { kind: "shape", width: 390, height: 760 },
      { kind: "tabs" },
      { kind: "tab", id: "t2" },
      { kind: "copies" },
      { kind: "copy" },
      { kind: "end" },
    ];
    for (const other of others) {
      const plain = readUp(note(other));
      expect(plain).toEqual(other);
      for (const n of [7, 0, -1, 1.5, "7", null]) {
        expect(readUp(note({ ...other, n }))).toEqual(plain);
      }
    }
  });

  test("the extension's answer names the input and says whether it landed, and the control note says it answers", () => {
    for (const result of ["landed", "not_held", "stale", "failed"] as const) {
      expect(readDown(encodeDown({ kind: "ack", n: 7, result }))).toEqual({ kind: "ack", n: 7, result });
    }
    expect(encodeDown({ kind: "ack", n: 7, result: "landed" }).length % NOTE_BUCKET).toBe(0);
    expect(readDown(encodeDown({ kind: "control", control: "person", acks: true }))).toEqual({ kind: "control", control: "person", acks: true });
    expect(readDown(encodeDown({ kind: "control", control: "person" }))).toEqual({ kind: "control", control: "person" });
    expect(readDown(note({ kind: "control", control: "person", acks: "yes" }))).toEqual({ kind: "control", control: "person" });
  });

  test("an answer that is not a number with a word the viewer knows is not read", () => {
    expect(readDown(note({ kind: "ack", n: 7, result: "maybe" }))).toBeUndefined();
    expect(readDown(note({ kind: "ack", n: 0, result: "landed" }))).toBeUndefined();
    expect(readDown(note({ kind: "ack", n: "7", result: "landed" }))).toBeUndefined();
    expect(readDown(note({ kind: "ack", result: "landed" }))).toBeUndefined();
    expect(readDown(note({ kind: "ack", n: 7 }))).toBeUndefined();
  });
});

describe("the offer of a sealed view", () => {
  const offer = {
    type: "view_offer",
    requestId: "r1",
    runId: "run1",
    view: "v1",
    session: "s".repeat(43),
    expires: 1_700_000_000_000,
    iceExpires: 1_700_000_100_000,
  };
  const relay = { urls: ["turns:relay.example.com:443?transport=tcp"], username: "u", credential: "c" };

  test("is sealed with no relay, and a relayed one is not sealed", () => {
    expect(viewOfferFrameSchema.safeParse({ ...offer, ice: [], sealed: true }).success).toBe(true);
    expect(viewOfferFrameSchema.safeParse({ ...offer, ice: [relay] }).success).toBe(true);
  });

  test("a sealed offer with a relay, or an unsealed one without, is refused", () => {
    expect(viewOfferFrameSchema.safeParse({ ...offer, ice: [relay], sealed: true }).success).toBe(false);
    expect(viewOfferFrameSchema.safeParse({ ...offer, ice: [] }).success).toBe(false);
    expect(viewOfferFrameSchema.safeParse({ ...offer, ice: [], sealed: false }).success).toBe(false);
  });
});

describe("the note that the extension ended a view itself", () => {
  test("is a closed frame naming one view, told from a chunk by its prefix", () => {
    const note = viewGoneWire("cAbC_-1234567890");
    expect(isViewGone(note)).toBe(true);
    expect(isViewMsg(note)).toBe(false);
    expect(isViewGone(encodeViewMsg({ view: "c1", more: false, data: new Uint8Array() }))).toBe(false);
    expect(readViewGone(note)).toBe("cAbC_-1234567890");
  });

  test("reads nothing else: no extra member, no id that is none", () => {
    expect(readViewGone('{"v":1,"type":"view_gone","view":"c1","extra":1}')).toBeUndefined();
    expect(readViewGone('{"v":1,"type":"view_gone","view":"a b"}')).toBeUndefined();
    expect(readViewGone('{"v":1,"type":"view_gone","view":7}')).toBeUndefined();
    expect(readViewGone('{"v":2,"type":"view_gone","view":"c1"}')).toBeUndefined();
    expect(readViewGone("not json")).toBeUndefined();
  });
});

describe("the note that the page of a window moved on", () => {
  test("names the window and an age and nothing of the page, told from a chunk by its prefix", () => {
    const note = pageMovedWire("w2", 1500.4);
    expect(JSON.parse(note)).toEqual({ v: 1, type: "page_moved", window: "w2", ago: 1500 });
    expect(isPageMoved(note)).toBe(true);
    expect(isViewGone(note)).toBe(false);
    expect(isViewMsg(note)).toBe(false);
    expect(readPageMoved(note)).toEqual({ window: "w2", ago: 1500 });
  });

  test("never says an age below nothing", () => {
    expect(readPageMoved(pageMovedWire("w1", -20))).toEqual({ window: "w1", ago: 0 });
  });

  test("reads nothing else: no extra member, no window that is none, no age that is none", () => {
    expect(readPageMoved('{"v":1,"type":"page_moved","window":"w1","ago":5,"url":"https://a.example/"}')).toBeUndefined();
    expect(readPageMoved('{"v":1,"type":"page_moved","window":"a b","ago":5}')).toBeUndefined();
    expect(readPageMoved('{"v":1,"type":"page_moved","window":"w1","ago":-1}')).toBeUndefined();
    expect(readPageMoved('{"v":1,"type":"page_moved","window":"w1","ago":1.5}')).toBeUndefined();
    expect(readPageMoved('{"v":1,"type":"page_moved","window":"w1","ago":99999999999}')).toBeUndefined();
    expect(readPageMoved('{"v":2,"type":"page_moved","window":"w1","ago":5}')).toBeUndefined();
    expect(readPageMoved("not json")).toBeUndefined();
  });
});
