// A task in the person's own Chrome, watched and driven from here. The picture and the person's taps cross the edge sealed to the extension
// (the browser-box spec, the sealed view): this device signs a one-time key with its background key, the extension answers with one of its own, and
// every frame and input after that is a message only the two of them open. The edge's `/view` connection carries chunks and reads none.
import type { SealedView } from "@sylo/crypto";
import {
  chunkWire,
  encodeUp,
  type InputResult,
  MAX_SCROLL,
  MAX_VIEW_MESSAGE_BYTES,
  Reassembly,
  readChunkWire,
  readDown,
  readLinkWire,
  SHAPE_MAX,
  SHAPE_MIN,
  slices,
  VIEW_LINK_SUBPROTOCOL,
  type ViewDown,
  type ViewTab,
  type ViewUp,
} from "@sylo/protocol/box/view";
import type { ViewOffer } from "@sylo/protocol/client/session";
import { VIEW_SUBPROTOCOL, type ViewSocketFactory } from "./neko.ts";

/**
 * How long the extension has to answer an offer. An extension from before background-key offers refuses them and says nothing, as one that is
 * asleep or slow does: the screen then says it can't reach Chrome, and adds that the extension needs updating when it is known to be online.
 */
const REPLY_MS = 8000;
/**
 * How long the extension has to answer a numbered input (`ack`): it answers once Chrome has taken the event, in well under a second, so an input with no answer in this long
 * has not been answered yet (it may still land, behind a size change, a picture or a busy page), and the person is told so, not left to wonder. A late answer still settles it.
 */
const ACK_MS = 1500;

const BEARER_PREFIX = "sylo.bearer.";
const VIEWER_PREFIX = "sylo.viewer.";
const OPEN = 1;

/** What this device does for a sealed view: the signed offer for a view, and the extension's key as the person's pairing named it. */
export interface SealedViewDevice {
  /**
   * Makes the one-time key and the offer this device signs for it (its background key, `view-offer`), for `view` of run `run`, asking the person
   * nothing. Undefined when it can't be had; `lacks` is kept for a device that names a missing check, which this one never does.
   */
  begin(input: {
    readonly view: string;
    readonly run: string;
    /** The host the run works on, as the server's run update names it: the id of the `hands` grant the person's Chrome was paired under. */
    readonly host: string;
    readonly now: number;
  }): Promise<{ readonly sealed: SealedView; readonly offer: Uint8Array } | { readonly lacks: "biometric" | "key" | "view" } | undefined>;
  /**
   * The computer a host id names: the name the person gave it and the extension's session key, taken only from a hands grant this device made
   * itself (never from anything the cloud says). Undefined for a host id that matches none, and then there is no sealed view of that host.
   */
  computer(host: string): { readonly label: string; readonly browser: Uint8Array } | undefined;
  /** A hands grant ended (the computer was removed here or on another device): it is no longer a computer a view is offered to. */
  forget(host: string): void;
  /**
   * The grant an offer carried (`hands`, base64url), checked against this device's own chain for the host the run works on: when it holds, the
   * extension's key and name come from it, whichever full device signed it. Called with every sealed offer, with `hands` undefined when the edge
   * sent none, which removes what an earlier offer left. A device without it keeps only the grants it made itself. A browser's web login checks it against
   * a chain it reads from your Sylo first, so the check may be asked for and awaited.
   */
  accept?(host: string, hands: string | undefined, now: number): void | Promise<void>;
}

/** The picture of the page at the moment: the JPEG as it came, and the page's own size in CSS pixels, which input is given in. */
export interface Picture {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** The picture's number, which an input names; the document it shows; and the extension's time when it was taken. */
  readonly seq: number;
  readonly doc: string;
  readonly at: number;
}

/** The input a person makes: what `ViewUp` holds besides the number of the picture it was made on, which the stream adds. */
export type Input =
  | { readonly kind: "tap"; readonly x: number; readonly y: number }
  | { readonly kind: "scroll"; readonly x: number; readonly y: number; readonly dx: number; readonly dy: number }
  | { readonly kind: "drag"; readonly phase: "start" | "move" | "end"; readonly x: number; readonly y: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "key"; readonly key: "Enter" | "Backspace" | "Tab" | "Escape" };

/**
 * How far the page scrolls for one click of the takeover's wheel, in the picture's own CSS pixels: the cloud browser's click moves its page this many
 * of its pixels (the takeover driver's `WHEEL_PIXELS`), so a swipe moves a person's own Chrome as far as it moves the cloud's.
 */
export const WHEEL_CSS_PIXELS = 180;

/** How far a pressed finger moves, in the picture's pixels, before it is a drag and no longer a tap (the takeover's gestures keep to the same measure). */
const DRAG_FROM = 8;

/** The keysym of the Control key, which with the wheel is a page's zoom: the wheel then is not a scroll. */
const CONTROL = 0xffe3;
/** The keysym of the letter c, which with Control is the person's copy. */
const LETTER_C = 0x63;

/**
 * How long without a picture before the page is shown as not live: the extension sends one at least every second. It is a look, never an end: whether the
 * browser's link is alive is the edge's word alone (`away`, `back`, or the view's end), so no silence here ends a view.
 */
const STALE_AFTER_MS = 3000;

export interface SealedEvents {
  phase(phase: "connecting" | "live" | "ended"): void;
  picture(picture: Picture): void;
  /** Whether the person holds the browser now, as the extension says over the sealed channel. */
  host(holds: boolean, moved?: boolean): void;
  screen(size: { readonly width: number; readonly height: number }): void;
  /** The picture is no longer live (no picture for a while, or the extension dropped an input made on one the page had left), or is again. */
  stale?(stale: boolean): void;
  /**
   * The person's hold began on this channel and no picture of its new stretch has come, or one has (`false`). The extension numbers its pictures in stretches and refuses an
   * input made on one from before the hold began, so none is sent meanwhile: the screen says it is taking control and takes no touch, and a tap made after it says it
   * has control is never dropped on its way (viewer-build-12 measured 3 of 10 takes losing 1 to 2 of their first 3 taps).
   */
  settling?(settling: boolean): void;
  /** The page copied this text in the moment after the person's tap or key, or they asked to copy a selection; the extension says so only to a device that said `copies`. */
  clipboard?(text: string): void;
  /** The same, but longer than one copy carries: nothing of it came. */
  copiedTooLong?(): void;
  /** The extension refused to give the person the browser they asked for (its `control` note with `refused`): the ask is over, and nothing waits for an answer. */
  refused?(): void;
  /** The tabs of the window the view shows, as the extension last listed them (its `tabs` note); the view's end takes them away with its picture. */
  tabs?(tabs: readonly ViewTab[]): void;
  /**
   * What became of an input the person made (a tap, a word or a key), as the extension answered it (`landed`, `not_held`, `stale`, `failed`) or `silent` when it did not answer in
   * time. Told only for an extension that answers (its control note says `acks`); an older one is told nothing of, as before.
   */
  input?(result: InputResult | "silent"): void;
  /** The extension didn't answer the offer in time: `phase("ended")` follows. */
  unanswered?(): void;
  /**
   * A view that was open is gone with nothing said: the fresh handshake after the edge said the browser was back was not answered.
   * `phase("ended")` follows at once; this says the end was not the person's or the page's, so the device asks for the view once more.
   */
  lost?(): void;
  /**
   * The edge's word on the browser link behind this view, which it writes only to a device that offered `VIEW_LINK_SUBPROTOCOL`: `away` (the view is paused, and
   * the last picture stays) and `back` (the same browser serves it again, after one fresh sealed handshake on this same connection). The view never ends for it.
   */
  link?(state: "away" | "back"): void;
  /**
   * The view cannot begin because this device has no biometric check set up (`biometric`), its biometric key stopped opening (`key`), or this browser's
   * web login was made before a browser could watch and carries no `view` (`view`); `phase("ended")` follows.
   */
  lacks?(what: "biometric" | "key" | "view"): void;
}

export interface SealedOptions {
  readonly url: string;
  readonly token: string;
  readonly offer: ViewOffer;
  readonly runId: string;
  /** The host the run works on (see `SealedViewDevice.begin`). */
  readonly host: string;
  readonly device: SealedViewDevice;
  readonly socket: ViewSocketFactory;
  readonly events: SealedEvents;
  readonly now: () => number;
  /** How long the extension has to answer the offer; `REPLY_MS` unless a test says less. */
  readonly replyMs?: number;
  /** How long an input waits for its answer; `ACK_MS` unless a test says less. */
  readonly ackMs?: number;
}

/** The part of a WebSocket that sends and takes bytes, which a browser's and React Native's both do. */
interface ByteSocket {
  readonly readyState: number;
  binaryType: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: Uint8Array): void;
  close(code?: number): void;
}

export class SealedStream {
  readonly #options: SealedOptions;
  #parts = new Reassembly();
  #socket: ByteSocket | undefined;
  #sealed: SealedView | undefined;
  #open: boolean = false;
  /** A handshake of this connection was ever answered: a view that went away before its first one was is not live until a later one is. */
  #everOpen: boolean = false;
  #ended: boolean = false;
  /** Waiting for the extension's reply to the offer. */
  #reply: ReturnType<typeof setTimeout> | undefined;
  /** The last picture drawn: what an input names. */
  #seen = 0;
  #lastPicture = 0;
  #stale: boolean = false;
  #watch: ReturnType<typeof setInterval> | undefined;
  /** The pointer's place, between a neko-shaped move and its button. */
  #pointer: { x: number; y: number } | undefined;
  /** Where the left button went down, until it comes up: a tap if the pointer stayed near it, a drag once it went far. */
  #pressed: { readonly x: number; readonly y: number; dragging: boolean } | undefined;
  /** Whether the extension takes scrolls and drags: it says so in its control notes, and one that doesn't would end the view on an input it doesn't know. */
  #gestures: boolean = false;
  /** Whether the extension takes the shape of this picture (`shape` in its control notes), and the last shape it was given, so one is sent once. */
  #shapes: boolean = false;
  /** Whether the extension sends `copied` notes (`copy` in its control note), and whether this channel has told it that this device takes them. */
  #copy: boolean = false;
  #copies: boolean = false;
  #shaped: { readonly width: number; readonly height: number } | undefined;
  /** Whether the extension lists the window's tabs and takes the choice of one (`tabs` in its control notes). */
  #tabs: boolean = false;
  /** Whether the list was asked for on this channel: asked once, as soon as the extension says it lists them (an older app never asks, and is sent none). */
  #tabsAsked: boolean = false;
  /** Whether the extension answers a numbered input (`acks` in its control notes), the number the next one takes, and the wait for each answer that is out. */
  #acks: boolean = false;
  #counted: number = 0;
  readonly #waiting = new Map<number, ReturnType<typeof setTimeout>>();
  /** The inputs told "not answered yet" whose answer may still come: only these (and those still waited on) are matched to an answer, so one for an input this view no longer waits on says nothing. */
  readonly #lateInputs = new Set<number>();
  /** The shape the screen last asked for, sent once the channel is open and the extension takes it; the last of several asks before then is the one sent. */
  #wanted: { readonly width: number; readonly height: number } | undefined;
  #control: boolean = false;
  /** The extension's last word of who holds the view, to tell the moment the person's hold began. */
  #holds: boolean = false;
  /** The person's hold began on this channel and no picture of its new stretch has come: inputs wait for it (see `SealedEvents.settling`). */
  #settling: boolean = false;
  /** The browser's link is away (the edge said so): the view is paused, not lost, and no silence ends it until the edge says `back` or ends it. */
  #away: boolean = false;
  /** The handshake in progress after a `back`: the new key and the offer being answered. */
  #rekeying: boolean = false;

  constructor(options: SealedOptions) {
    this.#options = options;
  }

  /** Whether the channel is open: input goes only then. */
  get canDrive(): boolean {
    return this.#open;
  }

  start(): void {
    void this.#begin().catch(() => this.#end());
  }

  async #begin(): Promise<void> {
    const { offer, url, token, runId, host, device, now } = this.#options;
    const made = await device.begin({ view: offer.view, run: runId, host, now: now() });
    if (made !== undefined && "lacks" in made) {
      if (!this.#ended) {
        this.#options.events.lacks?.(made.lacks);
      }
      this.#end();
      return;
    }
    if (made === undefined || this.#ended) {
      made?.sealed.drop();
      this.#end();
      return;
    }
    this.#sealed = made.sealed;
    const socket = this.#options.socket(url, [
      VIEW_SUBPROTOCOL,
      `${BEARER_PREFIX}${token}`,
      `${VIEWER_PREFIX}${offer.session}`,
      VIEW_LINK_SUBPROTOCOL,
    ]) as unknown as ByteSocket;
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    socket.onmessage = (event) => this.#heard(event.data);
    // A channel that had opened and closes with no word from the edge, the extension or the person is the link's loss, said so that the device asks for the view
    // again (and keeps what the person held), as it does when the browser's own link comes back and does not answer. One that never opened was turned down.
    socket.onclose = () => this.#end(true);
    socket.onerror = () => undefined;
    const first = (): void => {
      if (this.#write(made.offer)) {
        this.#reply = setTimeout(() => this.#unanswered(), this.#options.replyMs ?? REPLY_MS);
      }
    };
    if (socket.readyState === OPEN) {
      first();
    } else {
      socket.onopen = first;
    }
  }

  #write(message: Uint8Array): boolean {
    const socket = this.#socket;
    if (socket === undefined || socket.readyState !== OPEN) {
      return false;
    }
    const parts = slices(message);
    for (const [at, data] of parts.entries()) {
      socket.send(chunkWire(data, at < parts.length - 1));
    }
    return true;
  }

  #heardLink(data: string): void {
    // the edge's own word on the browser link, never sealed; any other text is no part of the protocol and ends the view as it always did
    const link = readLinkWire(data);
    if (link === undefined) {
      this.#end();
    } else if (link === "away") {
      this.#goneAway();
    } else if (this.#away || this.#rekeying) {
      void this.#rekey().catch(() => this.#end(true));
    }
    // (a `back` for a connection that was never `away` is for nobody: its first handshake is the one the extension takes, and a second would be read as a sealed message)
  }

  /** The first message of a handshake is the extension's reply, checked against the offer and the key the view began with. */
  #heardReply(sealed: SealedView, whole: Uint8Array): void {
    if (!sealed.establish({ reply: whole }).ok) {
      // Not the reply: on a connection made for a view offered again, the extension keeps sending on the channel it had until it has read the offer, and those messages reach
      // this connection first. They are let go of; the reply, or the wait running out (`replyMs`), decides the view.
      return;
    }
    clearTimeout(this.#reply);
    this.#open = true;
    const first = !this.#everOpen;
    this.#everOpen = true;
    // every channel open says the phone's shape again, on a first handshake and on a view served again alike: the extension's control note that follows flushes it
    this.#shaped = undefined;
    this.#lastPicture = this.#options.now();
    if (this.#rekeying) {
      // a view served again after its link came back: the same stage, live once more (the extension's control note and a fresh picture follow)
      this.#rekeying = false;
      this.#away = false;
      this.#options.events.link?.("back");
      if (!first) {
        return;
      }
      // (a view that joined while the browser's link was away never had a handshake answered: this one is its first, and it is live from here)
    }
    this.#watch = setInterval(() => this.#age(), 1000);
    this.#options.events.phase("live");
  }

  #heard(data: unknown): void {
    if (typeof data === "string") {
      this.#heardLink(data);
      return;
    }
    const sealed = this.#sealed;
    const chunk = data instanceof ArrayBuffer ? readChunkWire(new Uint8Array(data)) : undefined;
    if (sealed === undefined || chunk === undefined) {
      this.#end();
      return;
    }
    const whole = this.#parts.push(chunk.data, chunk.more);
    if (whole === undefined) {
      return;
    }
    if (whole === "too_big" || whole.length > MAX_VIEW_MESSAGE_BYTES) {
      this.#end();
      return;
    }
    if (!this.#open) {
      this.#heardReply(sealed, whole);
      return;
    }
    const opened = sealed.open(whole);
    const down = opened.ok ? readDown(opened.payload) : undefined;
    if (down === undefined) {
      // A message that doesn't open ends the view: the channel's counters are strict, so nothing after it could be trusted.
      this.#end();
    } else {
      this.#heardDown(down);
    }
  }

  /** The extension's note of who holds the browser and what it takes. */
  #heardControl(down: Extract<ViewDown, { kind: "control" }>): void {
    this.#gestures = down.gestures === true;
    this.#shapes = down.shape === true;
    this.#tabs = down.tabs === true;
    this.#acks = down.acks === true;
    this.#askTabs();
    this.#copy = down.copy === true;
    // (a hold that begins starts a new stretch of pictures: the host event first, so the screen holds, then the wait for a picture of it)
    const holds = down.control === "person";
    const began = holds && !this.#holds;
    // (held before the screen is told: what it does at once, a tab the person chose while waiting for the browser, is sent as theirs)
    this.#holds = holds;
    this.#options.events.host(holds, down.moved === true);
    if (began) {
      this.#setSettling(true);
    } else if (!holds) {
      this.#setSettling(false);
    }
    if (down.refused === true) {
      this.#options.events.refused?.();
    }
    // the shape the screen asked for before the extension said it takes one goes now
    this.#flushShape();
    this.#saySheTakesCopies();
  }

  #heardDown(down: ViewDown): void {
    if (down.kind === "frame") {
      this.#seen = down.seq;
      this.#lastPicture = this.#options.now();
      this.#setStale(false);
      this.#setSettling(false);
      this.#options.events.picture({ jpeg: down.jpeg, width: down.width, height: down.height, seq: down.seq, doc: down.doc, at: down.at });
      this.#options.events.screen({ width: down.width, height: down.height });
    } else if (down.kind === "control") {
      this.#heardControl(down);
    } else if (down.kind === "tabs") {
      this.#options.events.tabs?.(down.tabs);
    } else if (down.kind === "copied") {
      if ("text" in down) {
        this.#options.events.clipboard?.(down.text);
      } else {
        this.#options.events.copiedTooLong?.();
      }
    } else if (down.kind === "ack") {
      this.#answered(down.n, down.result);
    } else if (down.kind === "stale") {
      // The extension dropped an input made on a page that has since changed: what the person sees is not what is there until the next picture.
      this.#setStale(true);
    } else {
      this.#end();
    }
  }

  #unanswered(): void {
    if (this.#open || this.#ended) {
      return;
    }
    this.#options.events.unanswered?.();
    this.#end();
  }

  #setStale(stale: boolean): void {
    if (stale !== this.#stale) {
      this.#stale = stale;
      this.#options.events.stale?.(stale);
    }
  }

  /** `settling` changes only when it does, and is over with the hold, the link going away, and the view. */
  #setSettling(settling: boolean): void {
    if (settling !== this.#settling) {
      this.#settling = settling;
      this.#options.events.settling?.(settling);
    }
  }

  #age(): void {
    if (this.#away) {
      return;
    }
    if (this.#options.now() - this.#lastPicture > STALE_AFTER_MS) {
      this.#setStale(true);
    }
  }

  /** Input for the page, in the page's CSS pixels, sealed and sent; dropped while the person doesn't hold the browser. */
  input(input: Input): void {
    const sealed = this.#sealed;
    // An input names the last picture the person saw, so it lands only on the page that picture showed. With none drawn there is nothing to name.
    if (!this.#open || this.#away || sealed === undefined || this.#seen === 0 || this.#stale || this.#settling) {
      return;
    }
    // (a tap, a word and a key are what the person means to land, and what the extension answers; a scroll or a drag is a stream of moves, and none is answered one by one)
    const n = this.#acks && (input.kind === "tap" || input.kind === "text" || input.kind === "key") ? this.#counted + 1 : undefined;
    const up: ViewUp = n === undefined ? { ...input, seen: this.#seen } : ({ ...input, seen: this.#seen, n } as ViewUp);
    const message = sealed.seal(encodeUp(up));
    if (message.ok) {
      this.#write(message.message);
      if (n !== undefined) {
        this.#counted = n;
        this.#waiting.set(
          n,
          setTimeout(() => {
            this.#waiting.delete(n);
            this.#lateInputs.add(n);
            this.#options.events.input?.("silent");
          }, this.#options.ackMs ?? ACK_MS),
        );
      }
    }
  }

  /** The extension's answer to input `n`: its wait is over (a late answer, after the silence was told, still tells how it ended). */
  #answered(n: number, result: InputResult): void {
    const waited = this.#waiting.get(n);
    if (waited === undefined && !this.#lateInputs.has(n)) {
      // (an input this view does not wait on: forgotten when the view paused or moved to a new channel, or answered already)
      return;
    }
    clearTimeout(waited);
    this.#waiting.delete(n);
    this.#lateInputs.delete(n);
    this.#options.events.input?.(result);
  }

  /** No answer is waited for any more: the view paused or ended, and what the screen says of that is its own. */
  #forgetInputs(): void {
    for (const wait of this.#waiting.values()) {
      clearTimeout(wait);
    }
    this.#waiting.clear();
    this.#lateInputs.clear();
  }

  /** Asks, sealed, for the browser to be given to the person, on the picture they see; false when none has been drawn (nothing to ask on). */
  take(): boolean {
    const sealed = this.#sealed;
    if (!this.#open || this.#away || sealed === undefined || this.#seen === 0) {
      return false;
    }
    const message = sealed.seal(encodeUp({ kind: "take", seen: this.#seen }));
    if (!message.ok) {
      return false;
    }
    this.#write(message.message);
    return true;
  }

  /** Asks the extension, sealed, for the window's tabs: once for each channel, when it says it lists them and the channel is open. */
  #askTabs(): void {
    const sealed = this.#sealed;
    if (!this.#open || this.#away || sealed === undefined || !this.#tabs || this.#tabsAsked) {
      return;
    }
    const message = sealed.seal(encodeUp({ kind: "tabs" }));
    if (message.ok && this.#write(message.message)) {
      this.#tabsAsked = true;
    }
  }

  /**
   * The person chooses tab `id` of the window the view shows (one the last `tabs` note listed), as a tap on Chrome's own tab strip would: sealed and sent. It is the
   * person's to make, so nothing is sent unless they hold the browser; false when it was not sent (or the extension does not take it).
   */
  chooseTab(id: string): boolean {
    const sealed = this.#sealed;
    if (!this.#open || this.#away || sealed === undefined || !this.#tabs || !this.#holds) {
      return false;
    }
    const message = sealed.seal(encodeUp({ kind: "tab", id }));
    return message.ok && this.#write(message.message);
  }

  /**
   * The view's input as the takeover screen makes it, in neko's binary messages (input.ts): a move and a left click are a tap at the pointer, the
   * left button held while the pointer moves far is a drag, the wheel is a scroll (neko's wheel counts clicks, positive upward and to the left),
   * and a key down is a key or the characters it types. This is the one input the screen makes, whatever the stream behind it.
   */
  send(messages: readonly ArrayBuffer[]): void {
    for (const message of messages) {
      const bytes = new DataView(message);
      const op = bytes.getUint8(0);
      if (op === 1 && bytes.byteLength >= 7) {
        this.#pointer = { x: bytes.getUint16(3), y: bytes.getUint16(5) };
        this.#moved(this.#pointer);
      } else if (op === 2 && bytes.byteLength >= 8) {
        this.#wheel(bytes.getInt16(3), bytes.getInt16(5));
      } else if ((op === 5 || op === 6) && bytes.byteLength >= 7 && bytes.getUint32(3) === 1) {
        this.#left(op === 5);
      } else if ((op === 3 || op === 4) && bytes.byteLength >= 7) {
        this.#keyed(op === 3, bytes.getUint32(3));
      }
    }
  }

  /** The left button: down at the pointer, and up, which is a tap where it stayed and the end of a drag where it went. */
  #left(down: boolean): void {
    const at = this.#pointer;
    if (at === undefined) {
      return;
    }
    if (down) {
      this.#pressed = { ...at, dragging: false };
      return;
    }
    const dragged = this.#pressed?.dragging === true;
    this.#pressed = undefined;
    this.input(dragged ? { kind: "drag", phase: "end", ...at } : { kind: "tap", ...at });
  }

  /** A key down or up: Control is only kept, for the wheel; any other key down types, but not in a chord (the page's shortcut, not the letter). */
  #keyed(down: boolean, keysym: number): void {
    if (keysym === CONTROL) {
      this.#control = down;
    } else if (down && !this.#control) {
      this.#key(keysym);
    } else if (down && keysym === LETTER_C) {
      this.#askCopy();
    }
  }

  /** The pointer moved with the left button down: past a short distance it is a drag, which starts where the button went down. */
  #moved(at: { readonly x: number; readonly y: number }): void {
    const pressed = this.#pressed;
    if (pressed === undefined || !this.#gestures) {
      return;
    }
    if (!pressed.dragging) {
      if (Math.hypot(at.x - pressed.x, at.y - pressed.y) < DRAG_FROM) {
        return;
      }
      pressed.dragging = true;
      this.input({ kind: "drag", phase: "start", x: pressed.x, y: pressed.y });
    }
    this.input({ kind: "drag", phase: "move", ...at });
  }

  /** The takeover's wheel, in neko's clicks: the page scrolls the way a finger moves it, a click being what it is in the cloud's browser. */
  #wheel(clicksX: number, clicksY: number): void {
    // (with Control held the wheel is the page's zoom, which a picture of the page cannot take: nothing scrolls)
    if (this.#pointer === undefined || !this.#gestures || this.#control || (clicksX === 0 && clicksY === 0)) {
      return;
    }
    // (the extension refuses a wheel past MAX_SCROLL and ends the view for it, and a driver's click count runs to a signed 16-bit number: each axis is clamped)
    const reach = (clicks: number) => Math.max(-MAX_SCROLL, Math.min(MAX_SCROLL, -clicks * WHEEL_CSS_PIXELS));
    this.input({ kind: "scroll", ...this.#pointer, dx: reach(clicksX), dy: reach(clicksY) });
  }

  #key(keysym: number): void {
    const named: ReadonlyMap<number, "Enter" | "Backspace" | "Tab" | "Escape"> = new Map([
      [0xff0d, "Enter"],
      [0xff08, "Backspace"],
      [0xff09, "Tab"],
      [0xff1b, "Escape"],
    ]);
    const key = named.get(keysym);
    if (key !== undefined) {
      this.input({ kind: "key", key });
      return;
    }
    const point = codePointOf(keysym);
    if (point !== undefined) {
      this.input({ kind: "text", text: String.fromCodePoint(point) });
    }
  }

  /**
   * The shape of the picture this device draws, in points, for the page to be laid out at while this device watches it (held or not): the person's own Chrome
   * keeps its window, and the extension gives the page a viewport of that shape. Said once for each shape, as soon as the channel is open and the extension said
   * it takes one, which an older extension never does; the last shape asked for before then is the one sent. It is said again on every channel
   * open (a view served anew after a drop is a new channel: `#shaped` is forgotten when the extension's reply opens it), whatever the extension kept, since the
   * tab may have been laid out otherwise in between.
   */
  viewport(width: number, height: number): void {
    const [w, h] = [Math.round(width), Math.round(height)];
    if (w < SHAPE_MIN || h < SHAPE_MIN || w > SHAPE_MAX || h > SHAPE_MAX) {
      return;
    }
    this.#wanted = { width: w, height: h };
    this.#flushShape();
  }

  #flushShape(): void {
    const sealed = this.#sealed;
    const wanted = this.#wanted;
    if (!this.#open || this.#away || sealed === undefined || !this.#shapes || wanted === undefined) {
      return;
    }
    if (this.#shaped?.width === wanted.width && this.#shaped.height === wanted.height) {
      return;
    }
    const message = sealed.seal(encodeUp({ kind: "shape", width: wanted.width, height: wanted.height }));
    if (message.ok && this.#write(message.message)) {
      this.#shaped = wanted;
    }
  }

  /** Tells the extension, once for each channel, that this device takes what the page copies: it sends none to a device that has not said so. */
  #saySheTakesCopies(): void {
    const sealed = this.#sealed;
    if (!this.#copy || this.#copies || !this.#open || this.#away || sealed === undefined) {
      return;
    }
    const message = sealed.seal(encodeUp({ kind: "copies" }));
    if (message.ok && this.#write(message.message)) {
      this.#copies = true;
    }
  }

  /** The person asked to copy what is selected in the page (Ctrl or Command with C, the Copy button): the extension answers with a `copied` note, or none. */
  #askCopy(): void {
    const sealed = this.#sealed;
    if (!this.#copy || !this.#copies || !this.#open || this.#away || sealed === undefined) {
      return;
    }
    const message = sealed.seal(encodeUp({ kind: "copy" }));
    if (message.ok) {
      this.#write(message.message);
    }
  }

  /** The browser's link went: the view is paused, and what is on the screen stays until it is served again or ended. */
  #goneAway(): void {
    if (this.#ended) {
      return;
    }
    if (this.#rekeying) {
      // the link dropped again before the extension answered: that offer reaches nobody, and the next `back` makes a fresh one
      clearTimeout(this.#reply);
      return;
    }
    if (this.#away) {
      return;
    }
    if (!this.#open) {
      // (the first offer reached nobody while the link is away: the wait for its reply is no silence of the browser's, and the edge's `back` or its end decides the view)
      clearTimeout(this.#reply);
    }
    this.#away = true;
    this.#forgetInputs();
    this.#setStale(true);
    this.#setSettling(false);
    this.#options.events.link?.("away");
  }

  /**
   * The browser is back: a fresh sealed handshake for the same view on the same connection, the old key dropped. The counters of a channel are strict, so
   * a key is never taken up again. An offer the extension does not answer, or no key, ends the view as lost, and the device asks for it once more.
   */
  async #rekey(): Promise<void> {
    const { offer, runId, host, device, now } = this.#options;
    if (this.#ended || this.#socket === undefined) {
      return;
    }
    const made = await device.begin({ view: offer.view, run: runId, host, now: now() });
    if (made === undefined || "lacks" in made || this.#ended) {
      if (made !== undefined && !("lacks" in made)) {
        made.sealed.drop();
      }
      this.#end(true);
      return;
    }
    this.#sealed?.drop();
    this.#sealed = made.sealed;
    this.#open = false;
    this.#rekeying = true;
    this.#away = true;
    this.#shapes = false;
    this.#tabs = false;
    this.#acks = false;
    this.#forgetInputs();
    this.#tabsAsked = false;
    this.#copy = false;
    this.#copies = false;
    this.#parts = new Reassembly();
    if (this.#write(made.offer)) {
      clearTimeout(this.#reply);
      this.#reply = setTimeout(() => this.#unansweredRekey(), this.#options.replyMs ?? REPLY_MS);
    } else {
      this.#end(true);
    }
  }

  #unansweredRekey(): void {
    if (this.#open || this.#ended) {
      return;
    }
    this.#end(true);
  }

  /** The page takes its paste as typed text on a person's own Chrome (the screen sends it so where the box's clipboard is not its own), so there is none to set. */
  setClipboard(_text: string): void {}

  /**
   * Lets go of the view's link without a word to the extension: the view was ended by the edge's word, or by the connection it was asked on closing. That is
   * not the person leaving, so no `end` is sent: the extension reads one as the viewer's own end and stops the view, which the person's hold and the edge's
   * park (a link cut, a phone in the background) exist to keep.
   */
  release(): void {
    this.#end();
  }

  close(): void {
    // The viewer's own end is sealed too, so the extension tells it from a link the edge cut.
    const sealed = this.#sealed;
    if (this.#open && sealed !== undefined) {
      const message = sealed.seal(encodeUp({ kind: "end" }));
      if (message.ok) {
        this.#write(message.message);
      }
    }
    this.#end();
  }

  /** Ends the view; `lost` for an end that was the link's, not ours or the extension's word: said only of a view that had opened. */
  #end(lost: boolean = false): void {
    if (this.#ended) {
      return;
    }
    const wasOpen = this.#open || this.#rekeying;
    this.#ended = true;
    this.#open = false;
    clearTimeout(this.#reply);
    clearInterval(this.#watch);
    this.#forgetInputs();
    // The keys leave the core with the view.
    this.#sealed?.drop();
    this.#sealed = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    try {
      socket?.close(1000);
    } catch {
      // Already closed.
    }
    if (lost && wasOpen) {
      this.#options.events.lost?.();
    }
    this.#options.events.phase("ended");
  }
}

/** The character an X keysym stands for: Latin-1 as itself, a Unicode keysym as its code point; none for a surrogate or what isn't a character. */
function codePointOf(keysym: number): number | undefined {
  const point = keysym >= 0x01000000 ? keysym - 0x01000000 : keysym;
  const character = (point >= 0x20 && point <= 0xff) || keysym >= 0x01000000;
  return character && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? point : undefined;
}
