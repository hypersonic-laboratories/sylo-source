import { type KeyRole, type PlatformDevice, type Result, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { chunkWire, encodeDown, linkWire, Reassembly, readChunkWire, readUp, slices, VIEW_LINK_SUBPROTOCOL } from "@sylo/protocol/box/view";
import type { ViewOffer } from "@sylo/protocol/client/session";
import { describe, expect, it, vi } from "vitest";
import type { ViewSocket } from "./neko.ts";
import { type Picture, SealedStream, type SealedViewDevice } from "./sealed.ts";

const T0 = 1_790_000_000_000;
const subtle = globalThis.crypto.subtle;
type Pair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}
async function keyPair(): Promise<{ readonly pair: Pair; readonly pk: Uint8Array }> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as Pair;
  return { pair, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}
async function sign(key: Pair, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, message.slice()));
}
function der(raw: Uint8Array): Uint8Array {
  const integer = (value: Uint8Array): number[] => {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) {
      start += 1;
    }
    const digits = [...value.subarray(start)];
    const padded = (digits[0] ?? 0) & 0x80 ? [0, ...digits] : digits;
    return [0x02, padded.length, ...padded];
  };
  const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
  return Uint8Array.of(0x30, body.length, ...body);
}

/** The extension, standing at the other end of the edge: the same core, the head the person's pairing pinned, and its session key. */
async function world() {
  const module = await loadModule();
  const phone = SyloCrypto.instantiate(module, { environment: "staging" });
  const extension = SyloCrypto.instantiate(module, { environment: "staging" });
  const keys = { background: await keyPair(), biometric: await keyPair() };
  const device = ok(
    phone.createDevice({
      keys: [
        { role: "background", pk: keys.background.pk },
        { role: "biometric", pk: keys.biometric.pk },
      ],
    }),
  ).device;
  const head = ok(device.genesis({ at: T0, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const account = ok(phone.openChain({ heads: [head], pinned: null })).account;
  const session = await keyPair();
  const sealedDevice: SealedViewDevice = {
    begin: async ({ view, run, now }) => {
      const begun = ok(phone.beginView({ browser: session.pk }));
      const role: KeyRole = "biometric";
      const prepared = ok(
        (device as PlatformDevice).prepare("view-offer", { account, view, run, browser: begun.browser, pk: begun.pk, at: now, exp: now + 60_000 }, role),
      );
      const signed = ok(
        device.finish({ type: "view-offer", role, body: prepared.body, signature: der(await sign(keys.biometric.pair, prepared.message)) }),
      ).signed;
      ok(begun.sealedView.offered(signed));
      return { sealed: begun.sealedView, offer: signed };
    },
    computer: () => ({ label: "Bison", browser: session.pk }),
    forget: () => undefined,
  };
  return { extension, head, account, session, sealedDevice };
}

/** A socket the test plays the edge and the extension on: what the stream writes is read by `onWrite`, and `receive` is what comes to it. */
function socketPair() {
  const written: Uint8Array[] = [];
  const socket = {
    readyState: 1,
    binaryType: "blob",
    onopen: null as ((event: unknown) => void) | null,
    onmessage: null as ((event: { readonly data: unknown }) => void) | null,
    onclose: null as ((event: { readonly code: number }) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
    send: (data: Uint8Array) => void written.push(data),
    close: () => void socket.onclose?.({ code: 1000 }),
  };
  return { socket, written };
}

const offer: ViewOffer = { view: "view-1", runId: "run-1", session: "s".repeat(43), expires: T0 + 60_000, ice: [], iceExpires: T0 + 60_000, sealed: true };

async function opened(clock: () => number = () => T0 + 1000, ackMs?: number) {
  const w = await world();
  const { socket, written } = socketPair();
  const seen = {
    stale: [] as boolean[],
    phases: [] as string[],
    pictures: [] as Picture[],
    holds: [] as boolean[],
    settling: [] as boolean[],
    links: [] as string[],
    screens: [] as { width: number; height: number }[],
    tabs: [] as unknown[],
    copied: [] as string[],
    inputs: [] as string[],
  };
  const offered: string[][] = [];
  const stream = new SealedStream({
    url: "wss://edge.example.com/view",
    token: "t",
    offer,
    runId: "run-1",
    host: "grant-1",
    device: w.sealedDevice,
    socket: (_url, protocols) => {
      offered.push(protocols);
      return socket as unknown as ViewSocket;
    },
    now: clock,
    ...(ackMs === undefined ? {} : { ackMs }),
    events: {
      phase: (phase) => seen.phases.push(phase),
      link: (state) => seen.links.push(state),
      lost: () => void seen.phases.push("lost"),
      picture: (picture) => seen.pictures.push(picture),
      host: (holds) => seen.holds.push(holds),
      screen: (screen) => seen.screens.push(screen),
      stale: (stale) => seen.stale.push(stale),
      settling: (settling) => seen.settling.push(settling),
      tabs: (tabs) => seen.tabs.push(tabs),
      clipboard: (text) => seen.copied.push(text),
      copiedTooLong: () => seen.copied.push("too long"),
      input: (result) => seen.inputs.push(result),
    },
  });
  stream.start();
  for (let tries = 0; tries < 50 && written.length === 0; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // The extension reads the offer, as the edge would hand it over, and answers.
  const parts = new Reassembly();
  let message: Uint8Array | undefined;
  for (const wire of written.splice(0)) {
    const chunk = readChunkWire(wire);
    const whole = parts.push(chunk?.data ?? new Uint8Array(), chunk?.more ?? false);
    message = whole instanceof Uint8Array ? whole : message;
  }
  const accepted = ok(
    w.extension.acceptView({ offer: message as Uint8Array, head: w.head, view: "view-1", run: "run-1", browser: w.session.pk, now: T0 + 1000 }),
  );
  const reply = ok(accepted.sealedView.finishReply(await sign(w.session.pair, accepted.message))).reply;
  const toStream = (payload: Uint8Array): void => {
    const sealed = ok(accepted.sealedView.seal(payload)).message;
    const pieces = slices(sealed);
    pieces.forEach((data, at) => {
      const wire = chunkWire(data, at < pieces.length - 1);
      socket.onmessage?.({ data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
    });
  };
  const plain = (reply2: Uint8Array): void => {
    const pieces = slices(reply2);
    pieces.forEach((data, at) => {
      const wire = chunkWire(data, at < pieces.length - 1);
      socket.onmessage?.({ data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
    });
  };
  /** What the stream sent after the handshake, opened as the extension opens it. */
  const fromStream = (): unknown[] => {
    const inputs: unknown[] = [];
    const more = new Reassembly();
    for (const wire of written.splice(0)) {
      const chunk = readChunkWire(wire);
      const whole = more.push(chunk?.data ?? new Uint8Array(), chunk?.more ?? false);
      if (whole instanceof Uint8Array) {
        inputs.push(readUp(ok(accepted.sealedView.open(whole)).payload));
      }
    }
    return inputs;
  };
  return { stream, socket, seen, reply, plain, toStream, fromStream, written, w, offered };
}

/** The whole messages that chunk wires carry, in order. */
function wholeMessages(wires: readonly Uint8Array[]): Uint8Array[] {
  const parts = new Reassembly();
  const wholes: Uint8Array[] = [];
  for (const wire of wires) {
    const chunk = readChunkWire(wire);
    const whole = parts.push(chunk?.data ?? new Uint8Array(), chunk?.more ?? false);
    if (whole instanceof Uint8Array) {
      wholes.push(whole);
    }
  }
  return wholes;
}

const neko = (op: number, ...fields: [number, number][]): ArrayBuffer => {
  const length = fields.reduce((sum, [width]) => sum + width, 0);
  const view = new DataView(new ArrayBuffer(3 + length));
  view.setUint8(0, op);
  view.setUint16(1, length);
  let at = 3;
  for (const [width, value] of fields) {
    if (width === 2) {
      view.setUint16(at, value);
    } else {
      view.setUint32(at, value);
    }
    at += width;
  }
  return view.buffer;
};

/** neko's wheel message: two signed 16-bit click counts and a byte. */
const nekoWheel = (x: number, y: number): ArrayBuffer => {
  const view = new DataView(new ArrayBuffer(8));
  view.setUint8(0, 2);
  view.setUint16(1, 5);
  view.setInt16(3, x);
  view.setInt16(5, y);
  return view.buffer;
};

describe("a sealed view in the app", () => {
  it("opens the channel from the extension's reply, draws its pictures and tells who holds the browser", async () => {
    const t = await opened();
    expect(t.socket.binaryType).toBe("arraybuffer");
    t.plain(t.reply);
    expect(t.seen.phases).toEqual(["live"]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg }));
    expect(t.seen.pictures).toEqual([{ jpeg, width: 390, height: 844, seq: 1, at: T0, doc: "doc-1" }]);
    expect(t.seen.screens).toEqual([{ width: 390, height: 844 }]);
    t.toStream(encodeDown({ kind: "control", control: "person" }));
    t.toStream(encodeDown({ kind: "control", control: "sylo" }));
    expect(t.seen.holds).toEqual([true, false]);
  });

  it("seals a tap and a key for the extension, and what it sends is not the plaintext", async () => {
    const t = await opened();
    t.plain(t.reply);
    // Input made before any picture was drawn names none, so it goes nowhere.
    t.stream.send([neko(1, [2, 1], [2, 1]), neko(6, [4, 1])]);
    expect(t.written).toHaveLength(0);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.stream.send([neko(1, [2, 120], [2, 300]), neko(5, [4, 1]), neko(6, [4, 1]), neko(3, [4, 0xff0d]), neko(3, [4, 0x61])]);
    const wire = [...t.written].map((chunk) => new TextDecoder().decode(chunk)).join("");
    expect(wire).not.toContain("tap");
    // Each names the last picture the person saw, which is the page the extension holds it to.
    expect(t.fromStream()).toEqual([
      { kind: "tap", x: 120, y: 300, seen: 5 },
      { kind: "key", key: "Enter", seen: 5 },
      { kind: "text", text: "a", seen: 5 },
    ]);
    // A newer picture moves it on.
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 6, at: T0 + 10, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 2]) }));
    t.stream.input({ kind: "key", key: "Tab" });
    expect(t.fromStream()).toEqual([{ kind: "key", key: "Tab", seen: 6 }]);
  });

  it("sends a swipe as a scroll at the pointer, a click of the wheel being as far as the cloud browser's, and a drag as the button held down", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true }));
    // the first picture of the new stretch the extension sends after its control note
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 6, at: T0 + 5, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 2]) }));
    // neko's wheel is positive upward and to the left: a finger moving down is positive, and the page scrolls up.
    t.stream.send([neko(1, [2, 100], [2, 200]), nekoWheel(0, -2), nekoWheel(1, 0)]);
    expect(t.fromStream()).toEqual([
      { kind: "scroll", x: 100, y: 200, dx: 0, dy: 360, seen: 6 },
      { kind: "scroll", x: 100, y: 200, dx: -180, dy: 0, seen: 6 },
    ]);
    // A fast fling is many clicks at once: each axis stops at what the extension takes (10,000), since it ends the view for a wheel past that.
    t.stream.send([nekoWheel(0, -30000), nekoWheel(32767, 0)]);
    expect(t.fromStream()).toEqual([
      { kind: "scroll", x: 100, y: 200, dx: 0, dy: 10000, seen: 6 },
      { kind: "scroll", x: 100, y: 200, dx: -10000, dy: 0, seen: 6 },
    ]);
    // A press that stays near where it went down is a tap, at the end, as before.
    t.stream.send([neko(1, [2, 50], [2, 60]), neko(5, [4, 1]), neko(1, [2, 52], [2, 61]), neko(6, [4, 1])]);
    expect(t.fromStream()).toEqual([{ kind: "tap", x: 52, y: 61, seen: 6 }]);
    // One that moves far is a drag from where it went down to where it lets go.
    t.stream.send([
      neko(1, [2, 50], [2, 60]),
      neko(5, [4, 1]),
      neko(1, [2, 52], [2, 61]),
      neko(1, [2, 90], [2, 80]),
      neko(1, [2, 120], [2, 90]),
      neko(6, [4, 1]),
    ]);
    expect(t.fromStream()).toEqual([
      { kind: "drag", phase: "start", x: 50, y: 60, seen: 6 },
      { kind: "drag", phase: "move", x: 90, y: 80, seen: 6 },
      { kind: "drag", phase: "move", x: 120, y: 90, seen: 6 },
      { kind: "drag", phase: "end", x: 120, y: 90, seen: 6 },
    ]);
  });

  it("sends no scroll or drag to an extension that doesn't say it takes them, which would end the view on an input it doesn't know", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "control", control: "person" }));
    // the first picture of the new stretch the extension sends after its control note
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 6, at: T0 + 5, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 2]) }));
    t.stream.send([neko(1, [2, 100], [2, 200]), nekoWheel(0, -2), neko(5, [4, 1]), neko(1, [2, 190], [2, 260]), neko(6, [4, 1])]);
    // Only the tap its release makes, as an older extension takes it.
    expect(t.fromStream()).toEqual([{ kind: "tap", x: 190, y: 260, seen: 6 }]);
  });

  it("tells an extension that takes it the shape of its picture, once for each shape, whoever holds the browser, and not again when the hands change", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    // before the extension says it takes a shape nothing is sent: an older one would end the view for it. The last shape asked for is kept.
    t.stream.viewport(391.4, 612);
    t.stream.viewport(391.4, 640);
    expect(t.fromStream()).toEqual([]);
    // the extension says it takes one, and nobody holds the browser: the shape goes all the same
    t.toStream(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true }));
    expect(t.fromStream()).toEqual([{ kind: "shape", width: 391, height: 640 }]);
    t.stream.viewport(391.4, 640);
    t.stream.viewport(391, 640);
    expect(t.fromStream()).toEqual([]);
    // a new shape is told; one that is no picture (a sliver, a size nobody draws) is not
    t.stream.viewport(391, 700);
    t.stream.viewport(50, 700);
    t.stream.viewport(391, 9000);
    expect(t.fromStream()).toEqual([{ kind: "shape", width: 391, height: 700 }]);
    // the hands came and went: the page keeps the phone's shape through them, so nothing is told
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true }));
    t.toStream(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true }));
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true }));
    t.stream.viewport(391, 700);
    expect(t.fromStream()).toEqual([]);
  });

  it("hears the tabs of the window the extension lists, and chooses one only when the extension takes it and the person holds the browser", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    const tabs = [
      { id: "t1", title: "Shop", host: "shop.example.com", current: false },
      { id: "t2", title: "Sign in", host: "login.example.com", current: true },
    ];
    t.toStream(encodeDown({ kind: "tabs", tabs }));
    expect(t.seen.tabs).toEqual([tabs]);
    // an extension that did not say it lists tabs is asked for none and sent no choice, held or not
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true }));
    expect(t.stream.chooseTab("t1")).toBe(false);
    expect(t.fromStream()).toEqual([]);
    // it says so, and Sylo holds the browser: the list is asked for (once), and the choice is the person's, so none is sent
    t.toStream(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true, tabs: true }));
    expect(t.stream.chooseTab("t1")).toBe(false);
    expect(t.fromStream()).toEqual([{ kind: "tabs" }]);
    t.toStream(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true, tabs: true }));
    expect(t.fromStream()).toEqual([]);
    // the person holds it: the choice goes, naming the tab and no picture
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true, tabs: true }));
    expect(t.stream.chooseTab("t1")).toBe(true);
    expect(t.fromStream()).toEqual([{ kind: "tab", id: "t1" }]);
  });

  it("says it takes what the page copies only to an extension that says it sends it, once for each channel, and passes on what comes", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    // an older extension would end the view for a note it doesn't know
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true }));
    expect(t.fromStream()).toEqual([]);
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true, copy: true }));
    expect(t.fromStream()).toEqual([{ kind: "copies" }]);
    t.toStream(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true, copy: true }));
    expect(t.fromStream()).toEqual([]);
    t.toStream(encodeDown({ kind: "copied", text: "sk-fixture-1234" }));
    t.toStream(encodeDown({ kind: "copied", tooLong: true }));
    expect(t.seen.copied).toEqual(["sk-fixture-1234", "too long"]);
  });

  it("asks the extension to copy the selection when the person presses Control and C, and not for any other letter or without Control", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true }));
    t.stream.send([neko(3, [4, 0xffe3]), neko(3, [4, 0x63]), neko(4, [4, 0x63]), neko(4, [4, 0xffe3])]);
    expect(t.fromStream()).toEqual([]);
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true, copy: true }));
    expect(t.fromStream()).toEqual([{ kind: "copies" }]);
    t.stream.send([neko(3, [4, 0xffe3]), neko(3, [4, 0x63]), neko(4, [4, 0x63]), neko(3, [4, 0x76]), neko(4, [4, 0x76]), neko(4, [4, 0xffe3])]);
    expect(t.fromStream()).toEqual([{ kind: "copy" }]);
  });

  describe("the answer to each numbered input", () => {
    const frame = (seq: number) => encodeDown({ kind: "frame", width: 390, height: 844, seq, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) });
    const holding = (t: Awaited<ReturnType<typeof opened>>, acks: boolean) => {
      t.plain(t.reply);
      t.toStream(frame(5));
      t.toStream(encodeDown({ kind: "control", control: "person", gestures: true, shape: true, ...(acks ? { acks: true as const } : {}) }));
      t.toStream(frame(6));
      t.fromStream();
    };

    it("numbers a tap, a word and a key once the extension said it answers, and tells what the extension answered", async () => {
      const t = await opened();
      holding(t, true);
      t.stream.input({ kind: "tap", x: 4, y: 5 });
      t.stream.input({ kind: "text", text: "a" });
      t.stream.input({ kind: "key", key: "Enter" });
      t.stream.input({ kind: "scroll", x: 4, y: 5, dx: 0, dy: 10 });
      expect(t.fromStream()).toEqual([
        { kind: "tap", x: 4, y: 5, seen: 6, n: 1 },
        { kind: "text", text: "a", seen: 6, n: 2 },
        { kind: "key", key: "Enter", seen: 6, n: 3 },
        { kind: "scroll", x: 4, y: 5, dx: 0, dy: 10, seen: 6 },
      ]);
      t.toStream(encodeDown({ kind: "ack", n: 1, result: "landed" }));
      t.toStream(encodeDown({ kind: "ack", n: 2, result: "stale" }));
      t.toStream(encodeDown({ kind: "ack", n: 3, result: "not_held" }));
      expect(t.seen.inputs).toEqual(["landed", "stale", "not_held"]);
    });

    it("numbers nothing for an extension that did not say it answers", async () => {
      const t = await opened();
      holding(t, false);
      t.stream.input({ kind: "tap", x: 4, y: 5 });
      expect(t.fromStream()).toEqual([{ kind: "tap", x: 4, y: 5, seen: 6 }]);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(t.seen.inputs).toEqual([]);
    });

    it("says an input nobody answered in time has not been answered yet, and once it was answered says nothing late", async () => {
      const t = await opened(undefined, 40);
      holding(t, true);
      t.stream.input({ kind: "tap", x: 4, y: 5 });
      t.stream.input({ kind: "tap", x: 6, y: 5 });
      t.toStream(encodeDown({ kind: "ack", n: 2, result: "landed" }));
      expect(t.seen.inputs).toEqual(["landed"]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(t.seen.inputs).toEqual(["landed", "silent"]);
      // (a late answer for the one that was told silent still settles it, so the screen takes the words back)
      t.toStream(encodeDown({ kind: "ack", n: 1, result: "landed" }));
      expect(t.seen.inputs).toEqual(["landed", "silent", "landed"]);
    });

    it("says nothing of an answer for an input it does not wait on: one never sent, or one answered already", async () => {
      const t = await opened(undefined, 1000);
      holding(t, true);
      t.stream.input({ kind: "tap", x: 4, y: 5 });
      t.toStream(encodeDown({ kind: "ack", n: 9, result: "failed" }));
      expect(t.seen.inputs).toEqual([]);
      t.toStream(encodeDown({ kind: "ack", n: 1, result: "landed" }));
      t.toStream(encodeDown({ kind: "ack", n: 1, result: "failed" }));
      expect(t.seen.inputs).toEqual(["landed"]);
    });

    it("forgets what waits for an answer when the view ends or goes away", async () => {
      const t = await opened(undefined, 40);
      holding(t, true);
      t.stream.input({ kind: "tap", x: 4, y: 5 });
      t.stream.release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(t.seen.inputs).toEqual([]);
    });
  });

  it("offers the subprotocol that says it understands a paused view", async () => {
    const t = await opened();
    expect(t.offered[0]).toContain(VIEW_LINK_SUBPROTOCOL);
  });

  // viewer-build-9: a view the edge offers again after its object restarted is a new connection whose first handshake the extension takes. A `back` told to it made the device
  // handshake a second time, which the extension read as a sealed message of the channel it had just made (`out_of_order`) and ended the view.
  it("makes no second handshake for a `back` on a connection that was never away", async () => {
    const t = await opened();
    t.plain(t.reply);
    const before = t.written.length;
    t.socket.onmessage?.({ data: linkWire("back") });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(t.written).toHaveLength(before);
    expect(t.seen.phases).not.toContain("ended");
  });

  // viewer-build-9b (rig case 5, one run in ten): a connection made for a view offered again meets, before the extension's reply, what the extension sent on the channel it
  // still had while it read the offer. Those messages are not the reply; the view ended on the first of them.
  it("lets go of a message that is not the reply while the reply is awaited, and goes live on the reply that follows", async () => {
    const t = await opened();
    t.plain(new Uint8Array(64).fill(7));
    t.plain(new Uint8Array(300).fill(9));
    expect(t.seen.phases).not.toContain("ended");
    expect(t.seen.phases).not.toContain("live");
    t.plain(t.reply);
    expect(t.seen.phases).toContain("live");
    expect(t.seen.phases).not.toContain("ended");
  });

  it("a view that joined while the link was away is live once the link is back and a fresh handshake is answered, though its first never was", async () => {
    const t = await opened();
    // the first offer reached nobody: the edge says away as the view joins, and back when the extension is
    t.socket.onmessage?.({ data: linkWire("away") });
    expect(t.seen.links).toEqual(["away"]);
    t.socket.onmessage?.({ data: linkWire("back") });
    for (let tries = 0; tries < 50 && t.written.length === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const parts = new Reassembly();
    let message: Uint8Array | undefined;
    for (const wire of t.written.splice(0)) {
      const chunk = readChunkWire(wire);
      const whole = parts.push(chunk?.data ?? new Uint8Array(), chunk?.more ?? false);
      message = whole instanceof Uint8Array ? whole : message;
    }
    const again = ok(
      t.w.extension.acceptView({ offer: message as Uint8Array, head: t.w.head, view: "view-1", run: "run-1", browser: t.w.session.pk, now: T0 + 2000 }),
    );
    const reply = ok(again.sealedView.finishReply(await sign(t.w.session.pair, again.message))).reply;
    for (const [at, data] of slices(reply).entries()) {
      const wire = chunkWire(data, at < slices(reply).length - 1);
      t.socket.onmessage?.({ data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
    }
    expect(t.seen.links).toEqual(["away", "back"]);
    expect(t.seen.phases).toContain("live");
    expect(t.seen.phases).not.toContain("ended");
  });

  it("keeps the view when the edge says the link is away, and serves it again after a fresh handshake that the extension accepts for the same view", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.socket.onmessage?.({ data: linkWire("away") });
    expect(t.seen.links).toEqual(["away"]);
    expect(t.seen.stale).toEqual([true]);
    // input made while the link is away goes nowhere
    t.stream.input({ kind: "key", key: "Tab" });
    expect(t.written).toHaveLength(0);
    t.socket.onmessage?.({ data: linkWire("back") });
    for (let tries = 0; tries < 50 && t.written.length === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // the extension reads the second offer, for the same view and run, with a key of its own, and answers
    const parts = new Reassembly();
    let message: Uint8Array | undefined;
    for (const wire of t.written.splice(0)) {
      const chunk = readChunkWire(wire);
      const whole = parts.push(chunk?.data ?? new Uint8Array(), chunk?.more ?? false);
      message = whole instanceof Uint8Array ? whole : message;
    }
    const again = ok(
      t.w.extension.acceptView({ offer: message as Uint8Array, head: t.w.head, view: "view-1", run: "run-1", browser: t.w.session.pk, now: T0 + 2000 }),
    );
    const reply = ok(again.sealedView.finishReply(await sign(t.w.session.pair, again.message))).reply;
    for (const [at, data] of slices(reply).entries()) {
      const wire = chunkWire(data, at < slices(reply).length - 1);
      t.socket.onmessage?.({ data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
    }
    expect(t.seen.links).toEqual(["away", "back"]);
    expect(t.seen.phases).not.toContain("ended");
    // pictures and input go on, sealed under the new key
    const sealed = ok(
      again.sealedView.seal(encodeDown({ kind: "frame", width: 390, height: 844, seq: 2, at: T0 + 5, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 2]) })),
    ).message;
    const wire = chunkWire(sealed, false);
    t.socket.onmessage?.({ data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
    expect(t.seen.pictures.map((picture) => picture.seq)).toEqual([1, 2]);
    expect(t.seen.stale).toEqual([true, false]);
    t.stream.input({ kind: "key", key: "Tab" });
    const sent = new Reassembly();
    const written = t.written.splice(0).map((each) => readChunkWire(each));
    const whole = sent.push(written[0]?.data ?? new Uint8Array(), written[0]?.more ?? false);
    expect(readUp(ok(again.sealedView.open(whole as Uint8Array)).payload)).toEqual({ kind: "key", key: "Tab", seen: 2 });
  });

  // viewer-build-11 (Slice C): the viewport is written on every attach. A view served again after its link came back is a new channel: the phone's shape is said again on it,
  // whatever the extension kept, so a tab the Chrome laid out otherwise in between gets the phone's shape back.
  it("re-sends the shape on every channel open, not once for the stream's life", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.stream.viewport(391, 640);
    t.toStream(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true }));
    expect(t.fromStream()).toEqual([{ kind: "shape", width: 391, height: 640 }]);
    t.socket.onmessage?.({ data: linkWire("away") });
    t.socket.onmessage?.({ data: linkWire("back") });
    for (let tries = 0; tries < 50 && t.written.length === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const message = wholeMessages(t.written.splice(0)).at(-1);
    const again = ok(
      t.w.extension.acceptView({ offer: message as Uint8Array, head: t.w.head, view: "view-1", run: "run-1", browser: t.w.session.pk, now: T0 + 2000 }),
    );
    const reply = ok(again.sealedView.finishReply(await sign(t.w.session.pair, again.message))).reply;
    for (const [at, data] of slices(reply).entries()) {
      const wire = chunkWire(data, at < slices(reply).length - 1);
      t.socket.onmessage?.({ data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
    }
    // the extension's control note on the new channel: the shape the screen has wanted all along goes again
    const note = ok(again.sealedView.seal(encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true }))).message;
    const wire = chunkWire(note, false);
    t.socket.onmessage?.({ data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
    const shapes = wholeMessages(t.written.splice(0)).map((whole) => readUp(ok(again.sealedView.open(whole)).payload));
    expect(shapes).toEqual([{ kind: "shape", width: 391, height: 640 }]);
  });

  it("does not scroll with the wheel while Control is held (the page's zoom), and does not type the letter of a chord", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 5, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true }));
    // the first picture of the new stretch the extension sends after its control note
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 6, at: T0 + 5, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 2]) }));
    t.stream.send([
      neko(1, [2, 100], [2, 200]),
      neko(3, [4, 0xffe3]),
      nekoWheel(0, 1),
      neko(3, [4, 0x76]),
      neko(4, [4, 0x76]),
      neko(4, [4, 0xffe3]),
      neko(3, [4, 0x76]),
    ]);
    expect(t.fromStream()).toEqual([{ kind: "text", text: "v", seen: 6 }]);
  });

  it("holds input back once the extension says the page changed, until a new picture shows it", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "stale" }));
    expect(t.seen.stale).toEqual([true]);
    t.stream.input({ kind: "key", key: "Tab" });
    expect(t.written).toHaveLength(0);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 2, at: T0 + 5, doc: "doc-2", jpeg: new Uint8Array([0xff, 0xd8, 3]) }));
    expect(t.seen.stale).toEqual([true, false]);
    t.stream.input({ kind: "key", key: "Tab" });
    expect(t.fromStream()).toEqual([{ kind: "key", key: "Tab", seen: 2 }]);
  });

  // viewer-build-13: the extension numbers its pictures in stretches, and a hold that begins starts a new one: an input made in the moment between its control note and its
  // first picture of the new stretch names the old one and is dropped (3 of 10 takes lost 1 to 2 of their first 3 taps). The screen takes no touch in that moment and
  // says "Taking control…", so a tap made after it says "You have control" is never lost.
  it("is settling from the control note that gives the person the browser until the first picture of the new stretch, and sends nothing on a picture from before", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true }));
    expect(t.seen.settling).toEqual([true]);
    t.stream.send([neko(1, [2, 10], [2, 20]), neko(5, [4, 1]), neko(6, [4, 1])]);
    t.stream.input({ kind: "key", key: "Tab" });
    t.stream.input({ kind: "scroll", x: 1, y: 2, dx: 0, dy: 40 });
    expect(t.written).toHaveLength(0);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 2, at: T0 + 5, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 2]) }));
    expect(t.seen.settling).toEqual([true, false]);
    // on that picture, a tap goes at once, and it names that picture
    t.stream.send([neko(1, [2, 50], [2, 60]), neko(5, [4, 1]), neko(6, [4, 1])]);
    expect(t.fromStream()).toEqual([{ kind: "tap", x: 50, y: 60, seen: 2 }]);
  });

  it("settles again for each hold that begins, never for one it already has, and not at all once the hold ends", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true }));
    // (a repeat of the same word is no new stretch)
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true }));
    expect(t.seen.settling).toEqual([true]);
    // the hold ends before a picture came: nothing is settling
    t.toStream(encodeDown({ kind: "control", control: "sylo", gestures: true }));
    expect(t.seen.settling).toEqual([true, false]);
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true }));
    expect(t.seen.settling).toEqual([true, false, true]);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 2, at: T0 + 5, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 2]) }));
    expect(t.seen.settling).toEqual([true, false, true, false]);
  });

  it("is not settling after the browser's link was away and came back, whatever it was before", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    t.toStream(encodeDown({ kind: "control", control: "person", gestures: true }));
    t.socket.onmessage?.({ data: linkWire("away") });
    expect(t.seen.settling).toEqual([true, false]);
  });

  it("says the link lost when its open channel closes with no word, and is only slow, never lost, when no picture comes", async () => {
    const closed = await opened();
    closed.plain(closed.reply);
    closed.socket.onclose?.({ code: 1006 });
    expect(closed.seen.phases.slice(-1)).toEqual(["ended"]);
    // a channel that opened and closed under the device with no word is the link's loss: said, so the device asks for the view again (and keeps what the person held)
    expect(closed.seen.phases).toContain("lost");

    // a view nothing serves any more is slow at three seconds (stale) and stays so: whether the link is alive is the edge's to judge (it pauses, resumes or ends the
    // view with a word of its own), and no clock of the phone ends a view on its own
    let at = T0 + 1000;
    const silent = await opened(() => at);
    vi.useFakeTimers();
    try {
      silent.plain(silent.reply);
      silent.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 1, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
      at += 4000;
      vi.advanceTimersByTime(1000);
      expect(silent.seen.stale).toEqual([true]);
      expect(silent.seen.phases).not.toContain("lost");
      at += 70_000;
      vi.advanceTimersByTime(1000);
      expect(silent.seen.phases).not.toContain("lost");
      expect(silent.seen.phases.slice(-1)).toEqual(["live"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not lost when the person or the page ends it, or when it never opened", async () => {
    const closing = await opened();
    closing.plain(closing.reply);
    closing.stream.close();
    expect(closing.seen.phases).not.toContain("lost");
    const refused = await opened();
    // the channel closes before the extension's reply: the offer was turned down, nothing was lost
    refused.socket.onclose?.({ code: 1008 });
    expect(refused.seen.phases).not.toContain("lost");
  });

  it("asks, sealed, for the browser on the picture the person sees, and cannot before one is drawn", async () => {
    const t = await opened();
    t.plain(t.reply);
    expect(t.stream.take()).toBe(false);
    expect(t.written).toHaveLength(0);
    t.toStream(encodeDown({ kind: "frame", width: 390, height: 844, seq: 4, at: T0, doc: "doc-1", jpeg: new Uint8Array([0xff, 0xd8, 1]) }));
    expect(t.stream.take()).toBe(true);
    expect(new TextDecoder().decode(t.written[0])).not.toContain("take");
    expect(t.fromStream()).toEqual([{ kind: "take", seen: 4 }]);
  });

  it("seals its own end, and wipes the view's keys when it ends", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.stream.close();
    expect(t.fromStream()).toEqual([{ kind: "end" }]);
    expect(t.seen.phases).toEqual(["live", "ended"]);
    // The keys are gone with the view: nothing more seals.
    t.stream.input({ kind: "key", key: "Tab" });
    expect(t.written).toHaveLength(0);
  });

  it("is let go of without its own end when the edge or the connection ended the view, so the extension keeps the person's page", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.stream.release();
    expect(t.written).toHaveLength(0);
    expect(t.seen.phases).toEqual(["live", "ended"]);
    // The keys are gone with the view all the same.
    t.stream.input({ kind: "key", key: "Tab" });
    expect(t.written).toHaveLength(0);
  });

  it("ends when a message doesn't open, and lets go of what isn't the extension's reply (the wait for the reply ends the view if it never comes)", async () => {
    const t = await opened();
    t.plain(t.reply);
    t.socket.onmessage?.({ data: chunkWire(new Uint8Array(40).fill(7), false).buffer });
    expect(t.seen.phases).toEqual(["live", "ended"]);
    const other = await opened();
    other.plain(new Uint8Array(100).fill(1));
    expect(other.seen.phases).toEqual([]);
  });

  it("tells the screen a phone with no biometric check cannot begin, opens no connection and ends", async () => {
    const w = await world();
    const { socket } = socketPair();
    const lacks: string[] = [];
    const phases: string[] = [];
    const sockets: string[] = [];
    const stream = new SealedStream({
      url: "wss://edge.example.com/view",
      token: "t",
      offer,
      runId: "run-1",
      host: "grant-1",
      device: { ...w.sealedDevice, begin: async () => ({ lacks: "biometric" as const }) },
      socket: () => {
        sockets.push("socket");
        return socket as unknown as ViewSocket;
      },
      now: () => T0 + 1000,
      events: {
        phase: (phase) => phases.push(phase),
        picture: () => undefined,
        host: () => undefined,
        screen: () => undefined,
        lacks: (what) => lacks.push(what),
      },
    });
    stream.start();
    for (let tries = 0; tries < 50 && phases.length === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(lacks).toEqual(["biometric"]);
    expect(phases).toEqual(["ended"]);
    expect(sockets).toEqual([]);
  });

  it("tells the screen when the extension never answers the offer, and ends", async () => {
    const w = await world();
    const { socket, written } = socketPair();
    const phases: string[] = [];
    const told: string[] = [];
    const stream = new SealedStream({
      url: "wss://edge.example.com/view",
      token: "t",
      offer,
      runId: "run-1",
      host: "grant-1",
      device: w.sealedDevice,
      socket: () => socket as unknown as ViewSocket,
      now: () => T0 + 1000,
      replyMs: 40,
      events: {
        phase: (phase) => phases.push(phase),
        picture: () => undefined,
        host: () => undefined,
        screen: () => undefined,
        unanswered: () => told.push("screen"),
      },
    });
    stream.start();
    for (let tries = 0; tries < 50 && phases.length === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(written.length).toBeGreaterThan(0);
    expect(told).toEqual(["screen"]);
    expect(phases).toEqual(["ended"]);
  });

  it("sends nothing before the channel is open", async () => {
    const t = await opened();
    t.stream.send([neko(1, [2, 1], [2, 1]), neko(6, [4, 1])]);
    expect(t.written).toHaveLength(0);
  });
});
