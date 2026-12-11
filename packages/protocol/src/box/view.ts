// The sealed view of a task in the person's own browser (docs/specs/browser-box/v1.md, the rules on the sealed view): how a message of the
// viewing device and the extension crosses the edge, and what the sealed messages hold. The edge moves the chunks and reads nothing of them;
// the device and the extension open each message whole with the crypto core's `view.*` ops before they read a byte of it.
import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { decodeUtf8 } from "../json.ts";

/** The most one chunk carries, so a link frame stays under the box frame's cap once it is text. */
export const VIEW_CHUNK_BYTES = 60_000;
/** The most a whole sealed message may hold: the core's payload cap and its overhead. */
export const MAX_VIEW_MESSAGE_BYTES = 4 * 1024 * 1024 + 24;
const VIEW_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TEXT = 2000;
const MAX_COORDINATE = 100_000;
/** The most a scroll's amount may be, either way, in CSS pixels: a few screens, never a page's whole length in one message. */
export const MAX_SCROLL = 10_000;

/** A chunk on the extension's link: one slice of a message, for the view it belongs to. */
export interface ViewMsg {
  readonly view: string;
  /** Whether more chunks of the same message follow. */
  readonly more: boolean;
  readonly data: Uint8Array;
}

export function encodeViewMsg(msg: ViewMsg): string {
  return JSON.stringify({ v: 1, type: "view_msg", view: msg.view, more: msg.more, data: encodeBase64url(msg.data) });
}

/** Whether a link frame is a view chunk: a prefix test, so the edge needs no parse to route it. */
export function isViewMsg(text: string): boolean {
  return text.startsWith('{"v":1,"type":"view_msg"');
}

export function readViewMsg(text: string): ViewMsg | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null) {
    return undefined;
  }
  const { v, type, view, more, data, ...rest } = json as Record<string, unknown>;
  if (v !== 1 || type !== "view_msg" || Object.keys(rest).length > 0 || typeof view !== "string" || !VIEW_ID.test(view) || typeof more !== "boolean") {
    return undefined;
  }
  const bytes = typeof data === "string" ? decodeBase64url(data) : undefined;
  return bytes === undefined || bytes.length > VIEW_CHUNK_BYTES ? undefined : { view, more, data: bytes };
}

/**
 * What the extension tells the edge, unsealed, when it ends a view itself (its tab was closed, a sealed message would not open): the edge ends its record of the
 * view, so the two ends agree on which views stand and the link's silence rule is held to the views both of them have. Sent only to an edge whose welcome said
 * `sync`; an edge that reads nothing of it keeps the view until its device closes it.
 */
export function viewGoneWire(view: string): string {
  return JSON.stringify({ v: 1, type: "view_gone", view });
}

/** Whether a link frame is a `view_gone` note: a prefix test, like `isViewMsg`. */
export function isViewGone(text: string): boolean {
  return text.startsWith('{"v":1,"type":"view_gone"');
}

export function readViewGone(text: string): string | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null) {
    return undefined;
  }
  const { v, type, view, ...rest } = json as Record<string, unknown>;
  return v === 1 && type === "view_gone" && Object.keys(rest).length === 0 && typeof view === "string" && VIEW_ID.test(view) ? view : undefined;
}

const WINDOW_NAME = /^[A-Za-z0-9_-]{1,96}$/;
/** The most a page's age in a `page_moved` note may be: a day. A larger number is no age of a page that just settled. */
export const MAX_MOVED_AGO_MS = 24 * 60 * 60 * 1000;

/**
 * What the extension tells the edge, unsealed, when the page of one of Sylo's windows moved on by itself and settled: a tab of it navigated to another
 * address (its path, not a query or a fragment), a tab closed or one opened (a pop-up). It names the window and how long ago the page settled
 * (`ago`, ms), and nothing of the page: no address, title or word. The edge answers a task that handed that window's page to the person (a sign-in, a
 * consent, a check), which goes on without a hand back. Sent only to an edge whose welcome said `moves`.
 */
export function pageMovedWire(window: string, ago: number): string {
  return JSON.stringify({ v: 1, type: "page_moved", window, ago: Math.max(0, Math.round(ago)) });
}

/** Whether a link frame is a `page_moved` note: a prefix test, like `isViewMsg`. */
export function isPageMoved(text: string): boolean {
  return text.startsWith('{"v":1,"type":"page_moved"');
}

export function readPageMoved(text: string): { readonly window: string; readonly ago: number } | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null) {
    return undefined;
  }
  const { v, type, window, ago, ...rest } = json as Record<string, unknown>;
  const ok =
    v === 1 &&
    type === "page_moved" &&
    Object.keys(rest).length === 0 &&
    typeof window === "string" &&
    WINDOW_NAME.test(window) &&
    typeof ago === "number" &&
    Number.isInteger(ago) &&
    ago >= 0 &&
    ago <= MAX_MOVED_AGO_MS;
  return ok ? { window, ago } : undefined;
}

/**
 * How long a sealed view outlives the link of the browser it runs in: the edge and the extension both keep the view, paused, for this long after the
 * browser's connection closed, and end it (`view_end` `expired` to the device) when the same browser has not come back by then. A browser that comes back
 * inside it serves the same view again after one fresh sealed handshake, and nothing else about the view changes.
 */
export const VIEW_GRACE_MS = 60_000;

/**
 * The subprotocol a viewing device adds to its `/view` connection to say it understands `view_link` (below). The edge pauses the views of a device that
 * offers it when the browser's link drops, and ends the views of one that does not, as it always did.
 */
export const VIEW_LINK_SUBPROTOCOL = "sylo.view.link";

/** What the edge says, unsealed, of the browser link behind a sealed view: it is `away` (the view is paused) or `back` (the same browser serves it again). */
export type ViewLink = "away" | "back";

/** A `view_link` note as the edge writes it on the viewing device's connection: a text frame, where every chunk is a binary one. */
export function linkWire(link: ViewLink): string {
  return JSON.stringify({ v: 1, type: "view_link", link });
}

export function readLinkWire(text: string): ViewLink | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null) {
    return undefined;
  }
  const { v, type, link, ...rest } = json as Record<string, unknown>;
  return v === 1 && type === "view_link" && Object.keys(rest).length === 0 && (link === "away" || link === "back") ? link : undefined;
}

/** A chunk as the viewing device's connection to the edge carries it: one byte, 1 when more follow, then the slice. */
export function chunkWire(data: Uint8Array, more: boolean): Uint8Array {
  const wire = new Uint8Array(data.length + 1);
  wire[0] = more ? 1 : 0;
  wire.set(data, 1);
  return wire;
}

export function readChunkWire(wire: Uint8Array): { readonly more: boolean; readonly data: Uint8Array } | undefined {
  if (wire.length < 1 || wire.length > VIEW_CHUNK_BYTES + 1 || (wire[0] !== 0 && wire[0] !== 1)) {
    return undefined;
  }
  return { more: wire[0] === 1, data: wire.subarray(1) };
}

/** A message in slices of at most `VIEW_CHUNK_BYTES`; an empty message is one empty slice. */
export function slices(message: Uint8Array): readonly Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let at = 0; at < message.length; at += VIEW_CHUNK_BYTES) {
    parts.push(message.subarray(at, at + VIEW_CHUNK_BYTES));
  }
  return parts.length === 0 ? [new Uint8Array()] : parts;
}

/** Puts a message's slices back together, one message at a time; a message past the cap is refused and dropped. */
export class Reassembly {
  #parts: Uint8Array[] = [];
  #size = 0;

  /** The whole message once its last slice arrives; undefined while more follow; `too_big` when it passed the cap (and starts over). */
  push(data: Uint8Array, more: boolean): Uint8Array | undefined | "too_big" {
    this.#size += data.length;
    if (this.#size > MAX_VIEW_MESSAGE_BYTES) {
      this.#parts = [];
      this.#size = 0;
      return "too_big";
    }
    this.#parts.push(data);
    if (more) {
      return undefined;
    }
    const whole = new Uint8Array(this.#size);
    let at = 0;
    for (const part of this.#parts) {
      whole.set(part, at);
      at += part.length;
    }
    this.#parts = [];
    this.#size = 0;
    return whole;
  }
}

/** The longest a page's document id is, as a picture carries it. */
const MAX_DOC = 64;
const DOC = /^[A-Za-z0-9._-]{1,64}$/;
const FRAME_HEADER = 18;
const MAX_SEQ = 0xffff_ffff;

/**
 * What the extension sends the viewer, sealed: a picture of the tab, or who holds the browser. A picture carries its own number (`seq`, counting
 * up from 1 for the view), the id of the page's document it shows (`doc`) and the extension's time when it was taken (`at`, milliseconds), so a
 * tap or key can name the picture it was made on. `stale` says the extension dropped an input because the page it was made for had changed.
 */
export type ViewDown =
  | {
      readonly kind: "frame";
      readonly width: number;
      readonly height: number;
      readonly seq: number;
      readonly at: number;
      readonly doc: string;
      readonly jpeg: Uint8Array;
    }
  | {
      readonly kind: "control";
      readonly control: "person" | "sylo";
      /** Present, and true, when the extension takes `scroll` and `drag` (below): an extension without it ends the view on an input it doesn't know. */
      readonly gestures?: true;
      /** Present, and true, when the extension takes `shape` (below): the device sends it only after it has seen this flag, so an older extension never meets it. */
      readonly shape?: true;
      /** Present, and true, when the extension sends `copied` (below) to a device that said `copies`: the device says it only after it has seen this flag. */
      readonly copy?: true;
      /**
       * Present, and true, when the extension lists the tabs of the view's window (`tabs`, below) for a device that asks (`tabs` up) and takes `tab`: the device sends either
       * only after it has seen this flag, and the extension sends the list only after the ask, so a device that never asks (an older app) is never sent a note it cannot read.
       */
      readonly tabs?: true;
      /**
       * Present, and true, when the extension answers a `tap`, a `text` or a `key` that carries a number (`n`, below) with an `ack`: the device numbers those inputs only after it
       * has seen this flag, so an older extension is never sent a number it does not know, and an older device never sees an answer it cannot read.
       */
      readonly acks?: true;
      /**
       * Present, and true, on a `sylo` note that answers the device's `take` with a no: the extension would not give the person the browser, and nothing is coming. A
       * device that does not know the member reads the note as Sylo holding the browser, which it was.
       */
      readonly refused?: true;
      /**
       * Present, and true, only on a `sylo` note: another view's take moved control of this view's window away from it. A device that does not know the member reads the
       * note as Sylo holding the browser, which it does.
       */
      readonly moved?: true;
    }
  /** The tabs of the window the view shows, in the order the window has them: sent when the view opens and each time the list or a title changes. */
  | { readonly kind: "tabs"; readonly tabs: readonly ViewTab[] }
  | { readonly kind: "stale" }
  /**
   * What the page copied in the moment after the person's own tap or key while they held the browser (the page's Copy button, a selection, Ctrl or Command with
   * C), or what they asked to copy (`copy`, below): plain text of at most `MAX_COPIED_CHARS`, for the device's own clipboard. A longer text is not carried: the note
   * says `tooLong` and holds none of it. Sent only to a device that said `copies`, and only while the person holds the browser.
   */
  | { readonly kind: "copied"; readonly text: string }
  | { readonly kind: "copied"; readonly tooLong: true }
  /**
   * The extension's answer to a numbered input (`n` of `tap`, `text` or `key`): `landed` (it reached the page), `not_held` (the person did not hold the browser, or the view
   * was no longer the one that did), `stale` (the page it was made on had changed; a `stale` note goes too) or `failed` (Chrome would not take it). An input that gets
   * no answer in a moment is unanswered yet, not lost: it may still land, and a late answer settles it, so the device says it has not been answered and does not ask for it again.
   */
  | { readonly kind: "ack"; readonly n: number; readonly result: InputResult }
  | { readonly kind: "closed" };

/** What became of an input the extension was sent: see the `ack` note. */
export type InputResult = "landed" | "not_held" | "stale" | "failed";
const RESULTS: readonly string[] = ["landed", "not_held", "stale", "failed"];

/**
 * One tab of the window a view shows: `id` is the name the task's calls give it (`t1`, `t2`), `title` is what the page calls itself ("" for a tab with none),
 * `host` is the address's host and no more (the address itself is the page's own business), and `current` marks the tab the view shows.
 */
export interface ViewTab {
  readonly id: string;
  readonly title: string;
  readonly host: string;
  readonly current: boolean;
}

/** How many tabs a `tabs` note lists at most, and the longest a title or a host in it is: a longer word is cut by the extension, and one that arrives longer is not read. */
export const MAX_VIEW_TABS = 24;
export const MAX_TAB_WORD = 120;
const TAB_ID = /^[A-Za-z0-9._-]{1,16}$/;

/**
 * What the viewer sends the extension, sealed: a tap, a scroll, a drag, text or a key, in the picture's own CSS pixels, each naming the last picture the
 * viewer drew (`seen`, that picture's `seq`); and `end`, the viewer's own end of the view. A scroll is the page's wheel at `x`, `y` (`dx`, `dy` positive
 * to the right and downward, as a wheel's own); a drag holds the left button down from `start` to `end`, at the point each message names. Who holds the browser is the box's `view_control`.
 * A tap, a word or a key may also carry a number (`n`, counting up from 1 for the channel) when the extension said it answers (`acks`): it answers that input with an `ack`.
 * The key set is closed (browser box spec, rule 150): never an arrow key, which would reach Chrome's autofill list of saved passwords and cards.
 */
export type ViewUp =
  | { readonly kind: "tap"; readonly x: number; readonly y: number; readonly seen: number; readonly n?: number }
  | { readonly kind: "scroll"; readonly x: number; readonly y: number; readonly dx: number; readonly dy: number; readonly seen: number }
  | { readonly kind: "drag"; readonly phase: "start" | "move" | "end"; readonly x: number; readonly y: number; readonly seen: number }
  | { readonly kind: "text"; readonly text: string; readonly seen: number; readonly n?: number }
  | { readonly kind: "key"; readonly key: "Enter" | "Backspace" | "Tab" | "Escape"; readonly seen: number; readonly n?: number }
  | { readonly kind: "take"; readonly seen: number }
  /**
   * The shape of the picture the device draws, in points, while it watches or holds the browser: the page is laid out at a viewport of that shape (a phone's,
   * held between the limits below) so it fills the picture and needs no zoom to read. It is sent when the view opens, in watch mode too, after the extension
   * said `shape`; who holds control does not change what it does. It is made on no picture, so it names none.
   */
  | { readonly kind: "shape"; readonly width: number; readonly height: number }
  /**
   * The person's choice of a tab of the window the view shows (`id` is one the last `tabs` note listed), made while they hold the browser, as a tap on Chrome's own tab strip
   * is in the cloud's browser. It is made on no picture, so it names none; the extension brings that tab to the front of its window and the view follows it.
   */
  | { readonly kind: "tab"; readonly id: string }
  /** The device asks for the window's tabs (`tabs` down), once its channel is open and the extension said it lists them. */
  | { readonly kind: "tabs" }
  /** The device takes `copied` notes, sent once when the channel opens and after the extension said `copy`; an extension never sends one to a device that did not say it. */
  | { readonly kind: "copies" }
  /** The person asked to copy what is selected in the page (the Copy button): the extension answers with a `copied` note, or with none when nothing is selected. */
  | { readonly kind: "copy" }
  | { readonly kind: "end" };

/** The most characters a `copied` note carries. */
export const MAX_COPIED_CHARS = 20_000;

/** The sides of a `shape`, in points: what the device may say its picture is. */
export const SHAPE_MIN = 100;
export const SHAPE_MAX = 8192;

const FRAME = 1;
const NOTE = 2;
const KEYS: readonly string[] = ["Enter", "Backspace", "Tab", "Escape"];

/** The bytes of a picture: 1, width and height (16 bits each), `seq` (32 bits), `at` (a 64-bit float), the document id's length and bytes, the JPEG. */
export function encodeDown(down: ViewDown): Uint8Array {
  if (down.kind === "frame") {
    const doc = encodeUtf8(down.doc);
    if (!DOC.test(down.doc) || !Number.isInteger(down.seq) || down.seq < 0 || down.seq > MAX_SEQ) {
      throw new RangeError("a picture's document id or number is out of range");
    }
    const out = new Uint8Array(FRAME_HEADER + doc.length + down.jpeg.length);
    const view = new DataView(out.buffer);
    out[0] = FRAME;
    view.setUint16(1, down.width);
    view.setUint16(3, down.height);
    view.setUint32(5, down.seq);
    view.setFloat64(9, down.at);
    out[17] = doc.length;
    out.set(doc, FRAME_HEADER);
    out.set(down.jpeg, FRAME_HEADER + doc.length);
    return out;
  }
  return note(down);
}

export function readDown(bytes: Uint8Array): ViewDown | undefined {
  if (bytes[0] === FRAME && bytes.length > FRAME_HEADER) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = bytes[17] ?? 0;
    const doc = length >= 1 && length <= MAX_DOC ? decodeUtf8(bytes.subarray(FRAME_HEADER, FRAME_HEADER + length)) : undefined;
    const at = view.getFloat64(9);
    if (doc === undefined || !DOC.test(doc) || !Number.isFinite(at) || bytes.length <= FRAME_HEADER + length) {
      return undefined;
    }
    return {
      kind: "frame",
      width: view.getUint16(1),
      height: view.getUint16(3),
      seq: view.getUint32(5),
      at,
      doc,
      jpeg: bytes.subarray(FRAME_HEADER + length),
    };
  }
  const json = readNote(bytes);
  return json === undefined ? undefined : readDownNote(json);
}

function readDownNote(json: Record<string, unknown>): ViewDown | undefined {
  switch (json.kind) {
    case "closed":
      return { kind: "closed" };
    case "stale":
      return { kind: "stale" };
    case "tabs":
      return readTabs(json);
    case "copied":
      return readCopied(json);
    case "ack":
      return counted(json.n) && typeof json.result === "string" && RESULTS.includes(json.result)
        ? { kind: "ack", n: json.n as number, result: json.result as InputResult }
        : undefined;
    case "control":
      return readControl(json);
    default:
      return undefined;
  }
}

function readCopied(json: Record<string, unknown>): ViewDown | undefined {
  if (json.tooLong === true) {
    return { kind: "copied", tooLong: true };
  }
  return typeof json.text === "string" && json.text.length > 0 && json.text.length <= MAX_COPIED_CHARS ? { kind: "copied", text: json.text } : undefined;
}

function readControl(json: Record<string, unknown>): ViewDown | undefined {
  if (json.control !== "person" && json.control !== "sylo") {
    return undefined;
  }
  return {
    kind: "control",
    control: json.control,
    ...(json.gestures === true ? { gestures: true as const } : {}),
    ...(json.shape === true ? { shape: true as const } : {}),
    ...(json.tabs === true ? { tabs: true as const } : {}),
    ...(json.copy === true ? { copy: true as const } : {}),
    ...(json.acks === true ? { acks: true as const } : {}),
    ...(json.control === "sylo" && json.refused === true ? { refused: true as const } : {}),
    ...(json.control === "sylo" && json.moved === true ? { moved: true as const } : {}),
  };
}

function readTabs(json: Record<string, unknown>): ViewDown | undefined {
  const list = json.tabs;
  if (!Array.isArray(list) || list.length > MAX_VIEW_TABS) {
    return undefined;
  }
  const tabs: ViewTab[] = [];
  for (const each of list as unknown[]) {
    const tab = typeof each === "object" && each !== null ? (each as Record<string, unknown>) : undefined;
    if (
      tab === undefined ||
      typeof tab.id !== "string" ||
      !TAB_ID.test(tab.id) ||
      typeof tab.title !== "string" ||
      tab.title.length > MAX_TAB_WORD ||
      typeof tab.host !== "string" ||
      tab.host.length > MAX_TAB_WORD ||
      typeof tab.current !== "boolean"
    ) {
      return undefined;
    }
    tabs.push({ id: tab.id, title: tab.title, host: tab.host, current: tab.current });
  }
  return { kind: "tabs", tabs };
}

export function encodeUp(up: ViewUp): Uint8Array {
  return note(up);
}

export function readUp(bytes: Uint8Array): ViewUp | undefined {
  const json = readNote(bytes);
  if (json === undefined) {
    return undefined;
  }
  const said = readSaid(json);
  if (said !== undefined) {
    return said === null ? undefined : said;
  }
  const seen = json.seen;
  if (typeof seen !== "number" || !Number.isInteger(seen) || seen < 0 || seen > MAX_SEQ) {
    return undefined;
  }
  const input = readInput(json, seen);
  // (a number is only for the inputs the extension answers; on any other note it is not read, whatever it holds, so an older or newer peer's extra field never ends a view
  // and nothing waits for an answer that never comes. On a tap, a word or a key it must be a whole number from 1: one that is not is a note that does not open.)
  if (input === undefined || json.n === undefined || (input.kind !== "tap" && input.kind !== "text" && input.kind !== "key")) {
    return input;
  }
  return counted(json.n) ? { ...input, n: json.n as number } : undefined;
}

/** What the device says of itself, made on no picture: `undefined` when the note is not one of these, `null` when it is one that is not well made. */
function readSaid(json: Record<string, unknown>): ViewUp | null | undefined {
  switch (json.kind) {
    case "end":
      return { kind: "end" };
    case "copies":
      return { kind: "copies" };
    case "copy":
      return { kind: "copy" };
    case "shape":
      return side(json.width) && side(json.height) ? { kind: "shape", width: json.width as number, height: json.height as number } : null;
    case "tabs":
      return { kind: "tabs" };
    case "tab":
      return typeof json.id === "string" && TAB_ID.test(json.id) ? { kind: "tab", id: json.id } : null;
    default:
      return undefined;
  }
}

function counted(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SEQ;
}

function readInput(json: Record<string, unknown>, seen: number): ViewUp | undefined {
  switch (json.kind) {
    case "tap":
      return coordinate(json.x) && coordinate(json.y) ? { kind: "tap", x: json.x as number, y: json.y as number, seen } : undefined;
    case "scroll":
      return readScroll(json, seen);
    case "drag":
      return readDrag(json, seen);
    case "text":
      return typeof json.text === "string" && json.text.length > 0 && json.text.length <= MAX_TEXT ? { kind: "text", text: json.text, seen } : undefined;
    case "take":
      return { kind: "take", seen };
    case "key":
      return typeof json.key === "string" && KEYS.includes(json.key) ? { kind: "key", key: json.key as "Enter", seen } : undefined;
    default:
      return undefined;
  }
}

function readScroll(json: Record<string, unknown>, seen: number): ViewUp | undefined {
  return coordinate(json.x) && coordinate(json.y) && amount(json.dx) && amount(json.dy)
    ? { kind: "scroll", x: json.x as number, y: json.y as number, dx: json.dx as number, dy: json.dy as number, seen }
    : undefined;
}

function readDrag(json: Record<string, unknown>, seen: number): ViewUp | undefined {
  const phase = json.phase;
  return (phase === "start" || phase === "move" || phase === "end") && coordinate(json.x) && coordinate(json.y)
    ? { kind: "drag", phase, x: json.x as number, y: json.y as number, seen }
    : undefined;
}

function side(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= SHAPE_MIN && value <= SHAPE_MAX;
}

function amount(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_SCROLL;
}

function coordinate(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_COORDINATE;
}

/** A note is padded with spaces (JSON's own white space) to a multiple of this many bytes, so the edge cannot read a typed word's length from it. */
export const NOTE_BUCKET = 128;

function note(value: object): Uint8Array {
  const text = encodeUtf8(JSON.stringify(value));
  const size = Math.ceil((text.length + 1) / NOTE_BUCKET) * NOTE_BUCKET;
  const out = new Uint8Array(size).fill(0x20);
  out[0] = NOTE;
  out.set(text, 1);
  return out;
}

function readNote(bytes: Uint8Array): Record<string, unknown> | undefined {
  if (bytes[0] !== NOTE) {
    return undefined;
  }
  try {
    const text = decodeUtf8(bytes.subarray(1));
    const json: unknown = text === undefined ? undefined : JSON.parse(text);
    return typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The UTF-8 of a string; a lone surrogate, which JSON text from `JSON.stringify` never holds, becomes U+FFFD. */
function encodeUtf8(text: string): Uint8Array {
  const out: number[] = [];
  for (const char of text) {
    let point = char.codePointAt(0) ?? 0xfffd;
    if (point >= 0xd800 && point <= 0xdfff) {
      point = 0xfffd;
    }
    if (point < 0x80) {
      out.push(point);
    } else if (point < 0x800) {
      out.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
    } else if (point < 0x10000) {
      out.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
    } else {
      out.push(0xf0 | (point >> 18), 0x80 | ((point >> 12) & 0x3f), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
    }
  }
  return Uint8Array.from(out);
}
