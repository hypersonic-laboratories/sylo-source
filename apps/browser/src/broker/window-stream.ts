// A window's own pictures (the browser-box spec, change `window-views`): the DevTools screencast of the window's CURRENT tab, through that tab's own
// session and never the display, so a window behind another streams as the one in front does (rule 124). The tab it streams follows the window's
// current tab (a tab switch, a link that opened a tab); frames are acknowledged, the newest wins, and while the page stands still one capture a second
// keeps the picture fresh. Nothing of a picture is logged or kept past the newest, which the feeds of the window's views take in turn.
import { jpegSize } from "@sylo/protocol/box/jpeg";
import type { CdpClient, CdpEvent } from "./cdp.ts";
import type { PictureSpace } from "./window-input.ts";

/** What the stream needs of the box's Chrome: its DevTools client and the sessions of a window's tabs, as the driver knows them now. */
export interface WindowPort {
  /** The DevTools client of the Chrome that runs; undefined while there is none. */
  cdp(): CdpClient | undefined;
  /** The session of the window's current tab; undefined for a window that is gone or has no tab. */
  session(window: string): string | undefined;
  /** The sessions of every tab of the window. */
  sessions(window: string): string[];
  /** A count the port notes of a session at the moment a picture of it arrives (the extension: the commits its tab has made), carried by the picture as `mark`. */
  mark?(session: string): number;
  /** The tab's renderer died: the port brings the tab back (a reload) so the stream can find a page again. Best effort. */
  recover?(session: string): void;
}

/** Why the window's pictures stopped being the page: its renderer died, or has not answered for `UNRESPONSIVE_MS` (a locked screen, a hung Chrome). */
export type StreamBroken = "crashed" | "unresponsive";

/** How long the page's renderer may stay silent before its last picture is no longer shown as the page (the picture is repeated until then). */
export const UNRESPONSIVE_MS = 6000;

/** How the pictures are made, read each time the screencast moves to a tab or a still is taken; the box's own constants when a stream is given none. */
export interface StreamTune {
  readonly quality: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
  /** The least time between two acknowledgements of frames, which paces them. */
  readonly ackGapMs: number;
  /** Every still is of the page's whole viewport from its top-left (an explicit clip), never of what the window happens to show of it. */
  readonly whole?: boolean;
}

/** The pictures' width at most, in pixels (the stream's `maxWidth`), and their JPEG quality. */
export const STREAM_MAX_WIDTH = 1280;
export const STREAM_MAX_HEIGHT = 1600;
const QUALITY = 60;
/** How often the window's current tab is looked at, and how long a page that sends no frame is left before it is captured. */
const POLL_MS = 250;
const STILL_MS = 1000;
/** The least time between two acknowledgements of frames: about ten frames a second at most from Chrome. */
const ACK_GAP_MS = 90;
const COMMAND_MS = 4000;

/** The bytes of a base64 text, in any runtime (a browser extension's worker has no `Buffer`). */
function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at++) {
    bytes[at] = raw.charCodeAt(at);
  }
  return bytes;
}
/** How long the page's layout is waited for before the last picture is given again. */
const LAYOUT_MS = 400;

/** One picture of the stream: its pixels, the page's size at it, and which tab (session) it is of, when it was made and the port's count at that moment. */
export interface StreamFrame {
  readonly seq: number;
  readonly bytes: Uint8Array;
  readonly w: number;
  readonly h: number;
  /** The page's visible size in CSS pixels, at the picture. */
  readonly css: { readonly width: number; readonly height: number };
  /** The session of the tab the picture is of. */
  readonly session: string;
  readonly at: number;
  /** What `WindowPort.mark` said of the session when the picture arrived; 0 for a port that has none. */
  readonly mark: number;
}

type Frame = StreamFrame;

/** A view's feed reads the stream through one of these: the newest picture it has not had, until it is closed. */
export interface StreamTap {
  picture(): Promise<Uint8Array>;
  /** The newest picture it has not had, with everything it was made of. */
  frame(): Promise<StreamFrame>;
  /** The newest picture it has not had if there is one now, without waiting. */
  latest(): StreamFrame | undefined;
  close(): void;
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined);

export class WindowStream {
  readonly window: string;
  readonly #port: WindowPort;
  readonly #tune: () => StreamTune;
  #cdp: CdpClient | undefined;
  #off: (() => void) | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Whether pictures are wanted: some view of the window asked for them. */
  #running: boolean = false;
  /** The session the screencast runs on, once Chrome accepted it. */
  #started: string | undefined;
  /** The session of the window's current tab as of the last look. */
  #session: string | undefined;
  #latest: Frame | undefined;
  #asking: { session: string } | undefined;
  #seq = 0;
  #lastAt = 0;
  /** Set when a view refused a frame: frames from the screencast then no longer hold off the still, until one is shown or a still is taken. */
  #distrust = false;
  #capturing: boolean = false;
  #ticking: boolean = false;
  readonly #waiting = new Set<{ readonly seen: number; resolve(frame: Frame): void; reject(error: Error): void }>();
  #ackId: number | undefined;
  #ackTimer: ReturnType<typeof setTimeout> | undefined;
  #lastAck = 0;
  /** What a still must be taken at to match the frames, learned from the first: the page's width in CSS pixels it was learned for, and the scale. */
  #shot: { readonly width: number; readonly scale: number } | undefined;
  /** When the renderer last went quiet (undefined while it answers), and what the listeners were last told. */
  #quietSince: number | undefined;
  #broken: StreamBroken | undefined;
  readonly #listeners = new Set<(broken: StreamBroken | undefined) => void>();

  constructor(window: string, port: WindowPort, tune?: () => StreamTune) {
    this.window = window;
    this.#port = port;
    this.#tune = tune ?? ((): StreamTune => ({ quality: QUALITY, maxWidth: STREAM_MAX_WIDTH, maxHeight: STREAM_MAX_HEIGHT, ackGapMs: ACK_GAP_MS }));
  }

  /** Called when the page stops being shown as live (a crashed or silent renderer) and again, with undefined, when pictures are real again. */
  onBroken(listener: (broken: StreamBroken | undefined) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get broken(): StreamBroken | undefined {
    return this.#broken;
  }

  #setBroken(broken: StreamBroken | undefined): void {
    if (broken === this.#broken) {
      return;
    }
    this.#broken = broken;
    if (broken !== undefined) {
      // The picture held is of a page that is no longer there: nothing shows it as live, and input has no picture to aim by.
      this.#latest = undefined;
    }
    for (const listener of [...this.#listeners]) {
      listener(broken);
    }
  }

  /** The session the stream is on now. */
  get session(): string | undefined {
    return this.#session;
  }

  /** The newest picture's pixels in the page's, which a view's input is scaled by; undefined before the first picture. */
  get space(): PictureSpace | undefined {
    const frame = this.#latest;
    return frame === undefined
      ? undefined
      : { scaleX: frame.css.width / frame.w, scaleY: frame.css.height / frame.h, width: frame.css.width, height: frame.css.height };
  }

  get running(): boolean {
    return this.#running;
  }

  /** Begins streaming (some view asked for pictures). */
  start(): void {
    if (this.#running) {
      return;
    }
    this.#running = true;
    this.#quietSince = undefined;
    this.#lastAt = 0;
    this.#watch();
    void this.#tick();
  }

  /** The last view stopped asking: the screencast ends, and so does anything a feed still waits for. */
  stop(): void {
    if (!this.#running) {
      return;
    }
    this.#running = false;
    const session = this.#started;
    this.#started = undefined;
    if (session !== undefined) {
      this.#cdp?.send("Page.stopScreencast", {}, { sessionId: session, timeoutMs: COMMAND_MS }).catch(() => undefined);
    }
    this.#latest = undefined;
    for (const wait of [...this.#waiting]) {
      wait.reject(new Error("the stream stopped"));
    }
    if (this.#ackTimer !== undefined) {
      clearTimeout(this.#ackTimer);
      this.#ackTimer = undefined;
    }
    this.#ackId = undefined;
    this.#unwatch();
  }

  /** The next picture is a new capture of the page, not the one the stream holds: a still is taken at the next look. */
  refresh(): void {
    this.#lastAt = 0;
    this.#distrust = true;
    if (this.#running) {
      void this.#tick();
    }
  }

  /** A view showed a picture of the stream: its frames are good again, and they hold off the still as before. */
  shown(): void {
    this.#distrust = false;
  }

  /**
   * A reader of the stream: each `frame()` is the newest picture it has not had yet. With `fromNow` the picture the stream holds already counts as had, so the
   * reader's first is one made after it was asked for.
   */
  tap(options: { readonly fromNow?: boolean } = {}): StreamTap {
    let seen = options.fromNow === true ? (this.#latest?.seq ?? 0) : 0;
    let closed = false;
    const waiting = new Set<{ readonly seen: number; resolve(frame: Frame): void; reject(error: Error): void }>();
    const latest = (): Frame | undefined => {
      const held = this.#latest;
      if (held === undefined || held.seq <= seen) {
        return undefined;
      }
      seen = held.seq;
      return held;
    };
    const frame = async (): Promise<Frame> => {
      const held = latest();
      if (held !== undefined) {
        return held;
      }
      const next = await new Promise<Frame>((resolve, reject) => {
        if (closed) {
          reject(new Error("closed"));
          return;
        }
        const wait = {
          seen,
          resolve: (each: Frame) => {
            waiting.delete(wait);
            this.#waiting.delete(wait);
            resolve(each);
          },
          reject: (error: Error) => {
            waiting.delete(wait);
            this.#waiting.delete(wait);
            reject(error);
          },
        };
        waiting.add(wait);
        this.#waiting.add(wait);
      });
      seen = next.seq;
      return next;
    };
    return {
      picture: async () => (await frame()).bytes,
      frame,
      latest,
      close: () => {
        closed = true;
        for (const wait of [...waiting]) {
          wait.reject(new Error("closed"));
        }
      },
    };
  }

  /** Ends everything: the screencast and the feeds. */
  async close(): Promise<void> {
    this.stop();
  }

  #watch(): void {
    this.#timer ??= setInterval(() => void this.#tick(), POLL_MS);
    this.#timer.unref?.();
  }

  #unwatch(): void {
    if (this.#timer !== undefined && !this.#running) {
      clearInterval(this.#timer);
      this.#timer = undefined;
      this.#off?.();
      this.#off = undefined;
    }
  }

  async #tick(): Promise<void> {
    if (this.#ticking) {
      return;
    }
    this.#ticking = true;
    try {
      await this.#look();
    } finally {
      this.#ticking = false;
    }
  }

  async #look(): Promise<void> {
    const cdp = this.#port.cdp();
    if (cdp !== this.#cdp) {
      // A Chrome started again: everything of the last one is gone with it.
      this.#off?.();
      this.#off = undefined;
      this.#cdp = cdp;
      this.#started = undefined;
    }
    if (cdp === undefined || !cdp.open) {
      return;
    }
    if (this.#running && this.#off === undefined) {
      this.#off = cdp.on((event) => this.#event(event));
    }
    const session = this.#port.session(this.window);
    this.#session = session;
    if (!this.#running) {
      return;
    }
    if (this.#started !== session) {
      await this.#retarget(session);
    }
    if (session !== undefined && this.#started === session && Date.now() - this.#lastAt >= STILL_MS) {
      await this.#capture(session);
    }
  }

  // The screencast moves to the window's current tab: it ends on the one it was on (a tab left behind sends nothing to nobody), the picture of the
  // old tab is not shown again, and the new tab's first frame or capture is what the views see next.
  async #retarget(session: string | undefined): Promise<void> {
    const before = this.#started;
    this.#started = undefined;
    if (before !== undefined) {
      this.#latest = undefined;
      this.#lastAt = 0;
      await this.#send("Page.stopScreencast", {}, before).catch(() => undefined);
    }
    if (session === undefined) {
      return;
    }
    // (set before Chrome answers: its first frames can come before the answer does, and an unacknowledged frame stops the rest)
    this.#started = session;
    const { quality, maxWidth, maxHeight } = this.#tune();
    try {
      await this.#send("Page.startScreencast", { format: "jpeg", quality, maxWidth, maxHeight, everyNthFrame: 1 }, session);
    } catch {
      // Tried again at the next look.
      if (this.#started === session) {
        this.#started = undefined;
      }
    }
  }

  #event({ method, params, sessionId }: CdpEvent): void {
    if (method === "Inspector.targetCrashed" && sessionId !== undefined && sessionId === this.#session) {
      // The renderer is gone and its screencast with it: start it again on the next look, once the port has brought the tab back.
      this.#started = undefined;
      this.#setBroken("crashed");
      this.#port.recover?.(sessionId);
      return;
    }
    if (method !== "Page.screencastFrame" || sessionId === undefined || sessionId !== this.#started) {
      return;
    }
    const ack = params.sessionId;
    if (typeof ack === "number") {
      this.#acknowledge(ack, sessionId);
    }
    if (typeof params.data !== "string") {
      return;
    }
    const meta = (params.metadata ?? {}) as { deviceWidth?: unknown; deviceHeight?: unknown };
    this.#push(sessionId, fromBase64(params.data), num(meta.deviceWidth), num(meta.deviceHeight), undefined, true);
  }

  // Chrome sends the next frame once the last is acknowledged: acknowledging at most every `ACK_GAP_MS` is what keeps a busy page to about ten frames a second.
  #acknowledge(id: number, session: string): void {
    this.#ackId = id;
    if (this.#ackTimer !== undefined) {
      return;
    }
    const flush = (): void => {
      this.#ackTimer = undefined;
      const wanted = this.#ackId;
      this.#ackId = undefined;
      if (wanted !== undefined) {
        this.#lastAck = Date.now();
        this.#send("Page.screencastFrameAck", { sessionId: wanted }, session).catch(() => undefined);
      }
    };
    const wait = Math.max(0, this.#lastAck + this.#tune().ackGapMs - Date.now());
    if (wait === 0) {
      flush();
      return;
    }
    this.#ackTimer = setTimeout(flush, wait);
    this.#ackTimer.unref?.();
  }

  /** `again` is the picture of a page given once more (a renderer that does not answer): it keeps the mark and the time of the picture it repeats, so no one reads it as newer than it is. */
  #push(session: string, bytes: Uint8Array, cssWidth?: number, cssHeight?: number, again?: Pick<Frame, "mark" | "at">, screencast = false): void {
    const size = jpegSize(bytes);
    if (size === undefined) {
      return;
    }
    if (again === undefined) {
      this.#quietSince = undefined;
      this.#setBroken(undefined);
    }
    const before = this.#latest;
    const css = {
      width: cssWidth ?? before?.css.width ?? size.w,
      height: cssHeight ?? before?.css.height ?? size.h,
    };
    const at = again?.at ?? Date.now();
    const frame: Frame = { seq: ++this.#seq, bytes, w: size.w, h: size.h, css, session, at, mark: again?.mark ?? this.#port.mark?.(session) ?? 0 };
    this.#latest = frame;
    if (!(screencast && this.#distrust)) {
      this.#lastAt = Date.now();
    }
    for (const wait of [...this.#waiting]) {
      if (frame.seq > wait.seen) {
        wait.resolve(frame);
      }
    }
  }

  /** The renderer gave no picture this look: true once it has been silent for `UNRESPONSIVE_MS`, when the page stops being shown as live. */
  #silent(): boolean {
    this.#quietSince ??= Date.now();
    if (Date.now() - this.#quietSince < UNRESPONSIVE_MS) {
      return false;
    }
    this.#setBroken(this.#broken ?? "unresponsive");
    return true;
  }

  // One capture of the tab, as wide as the frames are: a page that stands still sends none, and a tab Chrome does not show sends none either.
  async #capture(session: string): Promise<void> {
    if (this.#capturing) {
      return;
    }
    this.#capturing = true;
    try {
      const metrics = await this.#layout(session);
      if (metrics === undefined) {
        // The page's renderer does not answer (a navigation waits for a slow server): the tab goes on showing the page it showed, so that picture is the one
        // to give again, and no other command is sent to the renderer while the first is still queued in Chrome.
        if (this.#silent()) {
          return;
        }
        const shown = this.#latest;
        if (shown !== undefined && shown.session === session && this.#port.session(this.window) === session) {
          this.#push(session, shown.bytes, shown.css.width, shown.css.height, shown);
        }
        return;
      }
      const view = metrics.cssVisualViewport;
      const width = num(view?.clientWidth);
      const height = num(view?.clientHeight);
      if (width === undefined || height === undefined) {
        return;
      }
      const bytes = await this.#capturePage(session, { x: view?.pageX ?? 0, y: view?.pageY ?? 0, width, height });
      // (the window's tab now, not the one the look began with: a tab the task let go of while the picture was made is not shown)
      if (this.#started === session && this.#port.session(this.window) === session && bytes !== undefined) {
        this.#push(session, bytes, width, height);
      }
    } catch {
      // A page that could not be captured is tried again a second on; one that keeps failing is not shown as live.
      this.#silent();
    } finally {
      this.#lastAt = Date.now();
      this.#capturing = false;
    }
  }

  // The tab's layout, or nothing when its renderer has not answered in `LAYOUT_MS`. The command stays queued in Chrome until the page commits: it is asked again only
  // after it has ended.
  async #layout(session: string): Promise<{ cssVisualViewport?: { pageX?: number; pageY?: number; clientWidth?: number; clientHeight?: number } } | undefined> {
    if (this.#asking?.session === session) {
      return undefined;
    }
    type Metrics = { cssVisualViewport?: { pageX?: number; pageY?: number; clientWidth?: number; clientHeight?: number } };
    const asked = this.#send<Metrics>("Page.getLayoutMetrics", {}, session);
    const mine = { session };
    this.#asking = mine;
    const done = (): void => {
      if (this.#asking === mine) {
        this.#asking = undefined;
      }
    };
    asked.then(done, done);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), LAYOUT_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // A capture as wide as the frames are. The first one teaches the screen's pixels to the page's points; a page wider than the frames' limit is taken
  // again at their width, and the scale is kept for the next, for as long as the page is that wide.
  async #capturePage(session: string, page: { x: number; y: number; width: number; height: number }): Promise<Uint8Array | undefined> {
    const known = this.#shot?.width === page.width ? this.#shot.scale : undefined;
    const first = await this.#shoot(session, page, known);
    const size = first === undefined ? undefined : jpegSize(first);
    if (known !== undefined || size === undefined) {
      return first;
    }
    const scale = Math.min(1, this.#tune().maxWidth / size.w);
    this.#shot = { width: page.width, scale };
    return scale < 1 ? this.#shoot(session, page, scale) : first;
  }

  async #shoot(session: string, page: { x: number; y: number; width: number; height: number }, scale: number | undefined): Promise<Uint8Array | undefined> {
    const scaled = scale !== undefined && scale < 1;
    const clip =
      scaled || this.#tune().whole === true ? { x: page.x, y: page.y, width: page.width, height: page.height, scale: scaled ? scale : 1 } : undefined;
    const shot = await this.#send<{ data?: string }>(
      "Page.captureScreenshot",
      {
        format: "jpeg",
        quality: this.#tune().quality,
        ...(clip === undefined ? {} : { clip }),
        captureBeyondViewport: false,
        fromSurface: true,
      },
      session,
    );
    return typeof shot.data === "string" ? fromBase64(shot.data) : undefined;
  }

  #send<T = Record<string, unknown>>(method: string, params: Record<string, unknown>, session: string): Promise<T> {
    const cdp = this.#cdp ?? this.#port.cdp();
    if (cdp === undefined) {
      return Promise.reject(new Error("no Chrome"));
    }
    return cdp.send<T>(method, params, { sessionId: session, timeoutMs: COMMAND_MS });
  }
}
