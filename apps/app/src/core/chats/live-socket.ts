// One live socket of the chats' (the chats spec, rules 12, 29 and 37), the list's or a chat's: kept open while somebody looks, with a `ping` well inside the 30 s
// its object goes by, closed in the background, and opened again at growing gaps. What came while it was closed it can't say: whoever holds it reads that,
// and is told each time a socket begins, and each time one doesn't open, since a phone's socket hides the reason, and only a request learns it.
import { chatCloseCodes } from "@sylo/protocol/chat";
import type { AppPresence } from "../app-presence.ts";
import type { SocketLike } from "../chat/connection.ts";
import type { ChatAnswer, SocketAsk } from "./chat-calls.ts";
import { Gaps, Later } from "./gaps.ts";

/** Opens a socket with the headers given, which a browser can't. */
export type OpenSocket = (ask: SocketAsk) => SocketLike;

/** What a socket and a read go by: whether the app is in front. */
export type Presence = Pick<AppPresence, "isAway" | "isHidden" | "subscribe">;

/**
 * The app as long as it runs, in front or not: what the desktop app's window keeps its list's socket open and reads a chat quietly by, while its window is
 * hidden or behind others (the chats spec, rule 54).
 */
export const RUNNING: Presence = { isAway: () => false, isHidden: () => false, subscribe: () => () => undefined };

/**
 * `presence`, but away while `quiet` says so: a socket kept by it stays shut then, for a chat read with no socket, which the chat's object counts open on no
 * device, so the person's phone still rings (the chats spec, rules 31 and 54).
 */
export function unlessQuiet(presence: Presence, quiet: () => boolean): Presence {
  return {
    isAway: () => quiet() || presence.isAway(),
    isHidden: () => quiet() || presence.isHidden(),
    subscribe: (listener) => presence.subscribe(listener),
  };
}

/** A chat counts as open on a device whose last `ping` is less than 60 s old, and a phone asks at least every 30 s. */
export const PING_MS = 25_000;
/** How long a socket may take to open: a phone waits for the answer to its upgrade with no limit of its own. */
const OPEN_WAIT_MS = 20_000;
/** A socket that lived this long was a good one, so the gaps begin again. */
const LASTED_MS = 30_000;

export interface LiveInput<Frame> {
  /** Where the socket opens, asked each time: a pass or a proof is good for a while only. */
  readonly ask: () => Promise<ChatAnswer<SocketAsk>>;
  readonly open: OpenSocket;
  readonly presence: Pick<AppPresence, "isAway" | "isHidden" | "subscribe">;
  readonly ping: string;
  readonly pong: string;
  readonly read: (text: string) => Frame | "skip" | undefined;
  readonly onFrame: (frame: Frame) => void;
  /** A socket opened, and frames come from here on. */
  readonly onOpen: () => void;
  /** No socket, or none any more: `refused` when nobody could open one, with the code there is, and `ended` when its pass ended. */
  readonly onDown: (why: "refused" | "ended" | "closed", code?: string) => void;
}

interface Held {
  readonly socket: SocketLike;
  since: number;
  /** A `ping` went, and nothing came since. */
  isAsked: boolean;
}

export class LiveSocket<Frame> {
  readonly #input: LiveInput<Frame>;
  readonly #gaps = new Gaps();
  readonly #next = new Later();
  readonly #wait = new Later();
  #beat: ReturnType<typeof setInterval> | undefined;
  /** The socket whose frames are taken, and one that is to take its place once it opened. */
  #held: Held | undefined;
  #coming: Held | undefined;
  /** The try under way; one that isn't this any more does nothing. */
  #turn = 0;
  #isAsking: boolean = false;
  #isWanted: boolean = false;
  #unsubscribe: (() => void) | undefined;

  constructor(input: LiveInput<Frame>) {
    this.#input = input;
  }

  get isOpen(): boolean {
    return this.#held !== undefined;
  }

  /** Keeps a socket open from here on, whenever the app is in front. */
  start(): void {
    if (this.#isWanted) {
      return;
    }
    this.#isWanted = true;
    this.#unsubscribe = this.#input.presence.subscribe(() => this.#look());
    this.#look();
  }

  stop(): void {
    this.#isWanted = false;
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#letGo();
  }

  /** Opens another socket now, with what `ask` gives now, and lets go of the one there is only once that one opened. */
  renew(): void {
    if (this.#isWanted && !this.#isAway()) {
      this.#try();
    }
  }

  #isAway(): boolean {
    return this.#input.presence.isAway() || this.#input.presence.isHidden();
  }

  /** The app came to the front, or left it. */
  #look(): void {
    if (this.#isAway()) {
      const wasOpen = this.isOpen;
      this.#letGo();
      if (wasOpen) {
        this.#input.onDown("closed");
      }
    } else if (this.#isWanted && this.#held === undefined && this.#coming === undefined && !this.#isAsking) {
      this.#gaps.reset();
      this.#try();
    }
  }

  #letGo(): void {
    this.#turn += 1;
    this.#isAsking = false;
    this.#next.cancel();
    this.#wait.cancel();
    this.#rest();
    this.#close(this.#held);
    this.#close(this.#coming);
    this.#held = undefined;
    this.#coming = undefined;
  }

  #try(): void {
    if (this.#isAsking) {
      return;
    }
    this.#next.cancel();
    this.#close(this.#coming);
    this.#coming = undefined;
    this.#turn += 1;
    this.#isAsking = true;
    void this.#opened(this.#turn);
  }

  async #opened(turn: number): Promise<void> {
    const asked = await this.#input.ask();
    if (turn !== this.#turn) {
      return;
    }
    this.#isAsking = false;
    if (!asked.ok) {
      this.#failed(asked.code, asked.waitMs);
      return;
    }
    let socket: SocketLike;
    try {
      socket = this.#input.open(asked.value);
    } catch {
      this.#failed();
      return;
    }
    const coming: Held = { socket, since: Date.now(), isAsked: false };
    this.#coming = coming;
    this.#wait.in(OPEN_WAIT_MS, () => this.#ended(coming));
    socket.onopen = () => this.#took(coming);
    socket.onmessage = ({ data }) => this.#heard(coming, data);
    socket.onclose = ({ code }) => this.#ended(coming, code);
    socket.onerror = () => this.#ended(coming);
  }

  /** It opened: from here on the frames are this one's, and the object lets go of the older one. */
  #took(coming: Held): void {
    if (coming !== this.#coming) {
      return;
    }
    const before = this.#held;
    this.#coming = undefined;
    this.#held = coming;
    coming.since = Date.now();
    this.#wait.cancel();
    this.#close(before);
    this.#beatOn(coming);
    this.#input.onOpen();
  }

  #heard(from: Held, data: unknown): void {
    from.isAsked = false;
    if (from !== this.#held || typeof data !== "string" || data === this.#input.pong) {
      return;
    }
    const frame = this.#input.read(data);
    if (frame === undefined) {
      // not of the spec's form: nothing is made of the rest either, and a new socket begins with where things stand
      this.#ended(from);
    } else if (frame !== "skip") {
      this.#input.onFrame(frame);
    }
  }

  #ended(one: Held, code?: number): void {
    this.#close(one);
    if (one === this.#coming) {
      this.#coming = undefined;
      this.#wait.cancel();
      this.#failed();
      return;
    }
    if (one !== this.#held) {
      return;
    }
    this.#held = undefined;
    this.#rest();
    if (Date.now() - one.since >= LASTED_MS) {
      this.#gaps.reset();
    }
    if (code === chatCloseCodes.replaced) {
      // by the one that is just opening here; or by another of this device's, which goes on, so this one isn't opened again until the app comes to the front
      if (this.#coming === undefined) {
        this.#input.onDown("closed");
      }
      return;
    }
    this.#input.onDown(code === chatCloseCodes.passEnded ? "ended" : "closed");
    this.#again();
  }

  /** No socket came of the try. The one there was goes on. */
  #failed(code?: string, waitMs?: number): void {
    this.#input.onDown("refused", code);
    this.#again(waitMs);
  }

  #again(waitMs?: number): void {
    if (this.#isWanted && !this.#isAsking && this.#coming === undefined && !this.#isAway()) {
      this.#next.in(this.#gaps.next(waitMs), () => this.#try());
    }
  }

  #beatOn(held: Held): void {
    this.#rest();
    this.#beat = setInterval(() => {
      if (held.isAsked) {
        // the last one brought nothing in all this time: the network under it is gone
        this.#ended(held);
        return;
      }
      held.isAsked = true;
      held.socket.send(this.#input.ping);
    }, PING_MS);
  }

  #rest(): void {
    clearInterval(this.#beat);
    this.#beat = undefined;
  }

  #close(held: Held | undefined): void {
    if (held === undefined) {
      return;
    }
    const { socket } = held;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    // a socket that fails while it closes still says so, and nobody asks any more
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // it is closed already
    }
  }
}
