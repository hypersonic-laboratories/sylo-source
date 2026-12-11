// Window views (the browser-box spec, change `window-views`): a view of one window that the broker serves itself, never neko and with no relay. On the
// view's connection it speaks what neko's own signalling would to a view of pictures (the client's `system/init`, `screen/updated`, `control/host`, the
// broker's `sylo/focus`), streams the window's current tab through that tab's own DevTools session, and takes the person's input only from the view that
// holds the window, into that tab alone. Control is held per window: a hold of one window never touches another's.

import { jpegSize } from "@sylo/protocol/box/jpeg";
import { isJpeg, PICTURE_MAX_BYTES, type PictureCounts, PictureFeed } from "./pictures.ts";
import type { ServerWebSocket } from "./websocket.ts";
import { type InputMethod, MAX_PASTE, WindowInput } from "./window-input.ts";
import { type StreamTap, type WindowPort, WindowStream } from "./window-stream.ts";

/** How often, while a view holds a window, the page's focus is looked at for the person's keyboard (rule 127). */
const FOCUS_MS = 400;
/** The picture's size told before the first picture comes, and the rate told with it. */
const FIRST_SIZE = Object.freeze({ width: 1280, height: 800 });
const RATE = 10;
/** The longest text message a window view's connection is read for (a clipboard of `MAX_PASTE` characters fits). */
const MAX_MESSAGE = 4 * MAX_PASTE + 1024;
const OWN = "sylo/";
const CONTROL = "control/";

/** What the window views need of the box beyond its Chrome's sessions. */
export interface WindowHost extends WindowPort {
  /** Whether the focus of the window's page is in a field that takes text (rule 127); undefined when it can't tell. */
  focus(window: string): Promise<boolean | undefined>;
  /** A view took the window: what was read of its focus is forgotten. */
  resetFocus(window: string): void;
  /** Whether the focus moved since the last look (read once). */
  focusMoved(window: string): boolean;
  /** Input in the window made Chrome activate it: the window in front is brought back (rule 124). */
  restoreFront(window: string): Promise<void>;
}

interface WindowView {
  readonly id: string;
  readonly window: string;
  /** The session this view's person is named by in `control/host`: the view's own, never neko's. */
  readonly session: string;
  socket: ServerWebSocket | undefined;
  feed: PictureFeed | undefined;
  tap: StreamTap | undefined;
  /** The size of the picture the connection was last told (`screen/updated`). */
  told: { width: number; height: number } | undefined;
}

interface Watch {
  timer: ReturnType<typeof setInterval>;
  busy: boolean;
  focus: boolean | undefined;
}

export class WindowViews {
  readonly #host: WindowHost;
  readonly #views = new Map<string, WindowView>();
  readonly #streams = new Map<string, WindowStream>();
  /** The view that holds each window: control is per window. */
  readonly #holders = new Map<string, string>();
  readonly #inputs = new Map<string, WindowInput>();
  readonly #watches = new Map<string, Watch>();

  constructor(host: WindowHost) {
    this.#host = host;
  }

  get count(): number {
    return this.#views.size;
  }

  has(view: string): boolean {
    return this.#views.has(view);
  }

  windowOf(view: string): string | undefined {
    return this.#views.get(view)?.window;
  }

  state(view: string): "none" | "open" | "joined" {
    const open = this.#views.get(view);
    if (open === undefined) {
      return "none";
    }
    return open.socket === undefined ? "open" : "joined";
  }

  /** Every window held, by the view that holds it. */
  holders(): Record<string, string> {
    return Object.fromEntries(this.#holders);
  }

  get held(): readonly string[] {
    return [...this.#holders.keys()];
  }

  holderOf(window: string): string | undefined {
    return this.#holders.get(window);
  }

  holds(view: string): boolean {
    const open = this.#views.get(view);
    return open !== undefined && this.#holders.get(open.window) === view;
  }

  /** `view_open` with `screencast`: no neko, no relay. */
  open(view: string, window: string): void {
    this.#views.set(view, { id: view, window, session: `window-${view}`, socket: undefined, feed: undefined, tap: undefined, told: undefined });
    if (!this.#streams.has(window)) {
      this.#streams.set(window, new WindowStream(window, this.#host));
    }
  }

  /** What the pictures sent to `view` have counted so far (counts only), none when it never asked. */
  pictureCounts(view: string): Readonly<PictureCounts> | undefined {
    const counts = this.#views.get(view)?.feed?.counts;
    return counts === undefined ? undefined : { ...counts };
  }

  /** The view's connection: hello first, then the events of a view of pictures. A new connection replaces the view's last. */
  join(view: string, socket: ServerWebSocket): void {
    const open = this.#views.get(view);
    if (open === undefined) {
      socket.close();
      return;
    }
    this.#stopPictures(open);
    this.#stopStream(open.window);
    const before = open.socket;
    open.socket = socket;
    open.told = undefined;
    before?.close();
    const space = this.#streams.get(open.window)?.space;
    const size = space === undefined ? FIRST_SIZE : { width: Math.round(space.width / space.scaleX), height: Math.round(space.height / space.scaleY) };
    open.told = size;
    this.#say(open, "system/init", { session_id: open.session, screen_size: { ...size, rate: RATE }, control_host: this.#hostOf(open.window) });
    if (this.holds(view)) {
      // A connection that joins while its view holds the window is told where the focus is at the next look.
      this.#watch(open.window, true);
    }
    socket.listen({
      message: (data) => {
        if (typeof data === "string" && open.socket === socket && data.length <= MAX_MESSAGE) {
          this.#message(open, socket, data);
        }
      },
      close: () => {
        if (open.socket === socket) {
          this.#stopPictures(open);
          open.socket = undefined;
          this.#stopStream(open.window);
        }
      },
    });
  }

  /**
   * `view_control` with `person`: the view holds its window, and no other. The view that held it is told by `control/host` naming the new holder, before
   * this resolves; a hold of another window is untouched.
   */
  async take(view: string): Promise<void> {
    const open = this.#views.get(view);
    if (open === undefined) {
      return;
    }
    const { window } = open;
    const before = this.#holders.get(window);
    if (before === view) {
      return;
    }
    if (before !== undefined) {
      // The hands of the view that held it come off the page.
      await this.#letGo(window);
    }
    this.#holders.set(window, view);
    this.#inputs.set(window, new WindowInput());
    this.#announce(window);
    this.#watch(window, true);
  }

  /** `view_control` with `sylo`, or the close of the view that holds: the window is not held any more. False when `view` did not hold it. */
  async giveBack(view: string): Promise<boolean> {
    const open = this.#views.get(view);
    if (open === undefined || this.#holders.get(open.window) !== view) {
      return false;
    }
    await this.#release(open.window);
    return true;
  }

  /** Every window hold comes back (a neko view takes the box): each holder is told, and the windows they sized go back. */
  async takeBackAll(): Promise<void> {
    await Promise.all([...this.#holders.keys()].map((window) => this.#release(window)));
  }

  /** The window is gone: whoever held it is told that nobody does. */
  async windowGone(window: string): Promise<void> {
    if (this.#holders.has(window)) {
      await this.#release(window);
    }
  }

  /** `view_close`: its connection closes, and the hold it had comes back. */
  async close(view: string): Promise<void> {
    const open = this.#views.get(view);
    if (open === undefined) {
      return;
    }
    this.#stopPictures(open);
    if (this.#holders.get(open.window) === view) {
      await this.#release(open.window);
    }
    this.#views.delete(view);
    open.socket?.close();
    open.socket = undefined;
    if (![...this.#views.values()].some((each) => each.window === open.window)) {
      const stream = this.#streams.get(open.window);
      this.#streams.delete(open.window);
      await stream?.close();
    } else {
      this.#stopStream(open.window);
    }
  }

  /** The box stops: everything goes. */
  forget(): void {
    for (const window of [...this.#watches.keys()]) {
      this.#unwatch(window);
    }
    for (const open of this.#views.values()) {
      this.#stopPictures(open);
      open.socket?.close();
    }
    for (const stream of this.#streams.values()) {
      void stream.close();
    }
    this.#views.clear();
    this.#streams.clear();
    this.#holders.clear();
    this.#inputs.clear();
  }

  // The hold of a window ends: what its person still held comes up, the focus watch with it, and every view of the window is told.
  async #release(window: string): Promise<void> {
    await this.#letGo(window);
    this.#holders.delete(window);
    this.#announce(window);
  }

  async #letGo(window: string): Promise<void> {
    this.#unwatch(window);
    const input = this.#inputs.get(window);
    this.#inputs.delete(window);
    const sender = this.#sender(window);
    await input?.release(sender ?? (async () => undefined));
  }

  #hostOf(window: string): { has_host: boolean; host_id?: string } {
    const holder = this.#holders.get(window);
    const view = holder === undefined ? undefined : this.#views.get(holder);
    return view === undefined ? { has_host: false } : { has_host: true, host_id: view.session };
  }

  // Every view of the window hears who holds it now (neko's own `control/host`).
  #announce(window: string): void {
    const host = this.#hostOf(window);
    for (const open of this.#views.values()) {
      if (open.window === window) {
        this.#say(open, "control/host", host);
      }
    }
  }

  #say(open: WindowView, event: string, payload: unknown): void {
    open.socket?.send(JSON.stringify({ event, payload }));
  }

  // The input commands into the tab the window's stream is on now, through that tab's own session; none while there is none.
  #sender(window: string): ((method: InputMethod, params: Record<string, unknown>) => Promise<unknown>) | undefined {
    const session = this.#streams.get(window)?.session;
    const cdp = this.#host.cdp();
    if (session === undefined || cdp === undefined) {
      return undefined;
    }
    return (method, params) => cdp.send(method, params, { sessionId: session });
  }

  #message(open: WindowView, socket: ServerWebSocket, text: string): void {
    let message: { event?: unknown; payload?: unknown };
    try {
      message = JSON.parse(text) as { event?: unknown; payload?: unknown };
    } catch {
      return;
    }
    const { event } = message;
    if (typeof event !== "string") {
      return;
    }
    const payload = typeof message.payload === "object" && message.payload !== null ? (message.payload as Record<string, unknown>) : {};
    if (event === `${OWN}pictures`) {
      this.#pictures(open, socket, payload.on === true);
      return;
    }
    // Everything else is the hold's: a view that does not hold its window is heard in nothing (input, shape or clipboard).
    // (and only while the hold is live: its input is gone the moment it is let go, even before the holder is forgotten)
    if (this.#holders.get(open.window) !== open.id || !this.#inputs.has(open.window)) {
      return;
    }
    // (`sylo/viewport`, the shape of the view's picture, is read and ignored: a window's page keeps its one size, and the view pans and zooms it)
    if (event === "clipboard/set") {
      if (typeof payload.text === "string") {
        this.#inputs.get(open.window)?.setClipboard(payload.text);
      }
    } else if (event.startsWith(CONTROL)) {
      this.#input(open.window, event, payload);
    }
  }

  #input(window: string, event: string, payload: Record<string, unknown>): void {
    const input = this.#inputs.get(window);
    const stream = this.#streams.get(window);
    const send = this.#sender(window);
    const space = stream?.space;
    if (input === undefined || send === undefined || space === undefined) {
      return;
    }
    const pressing = event === "control/buttondown" || event === "control/touchbegin";
    void input
      .handle(event, payload, space, send)
      .then(() => (pressing ? this.#host.restoreFront(window) : undefined))
      .catch(() => undefined);
  }

  // `sylo/pictures`: the connection that is the view's current one asks for the window's pictures, or no more of them.
  #pictures(open: WindowView, socket: ServerWebSocket, on: boolean): void {
    if (open.socket !== socket) {
      return;
    }
    if (!on) {
      this.#stopPictures(open);
      this.#stopStream(open.window);
      return;
    }
    if (open.feed !== undefined && !open.feed.stopped) {
      return;
    }
    const stream = this.#streams.get(open.window);
    if (stream === undefined) {
      return;
    }
    stream.start();
    const tap = stream.tap();
    const feed = new PictureFeed(
      { picture: () => tap.picture() },
      {
        get open() {
          return socket.open;
        },
        get buffered() {
          return socket.buffered;
        },
        send: (data) => {
          if (isJpeg(data) && data.byteLength <= PICTURE_MAX_BYTES) {
            this.#size(open, data);
          }
          socket.send(data);
        },
      },
    );
    open.tap = tap;
    open.feed = feed;
    feed.start();
  }

  // A picture of another size than the last told is told first, so the connection's input and frame are of the size it is sent.
  #size(open: WindowView, picture: Uint8Array): void {
    const size = jpegSize(picture);
    if (size !== undefined && (open.told?.width !== size.w || open.told.height !== size.h)) {
      open.told = { width: size.w, height: size.h };
      this.#say(open, "screen/updated", { width: size.w, height: size.h, rate: RATE });
    }
  }

  #stopPictures(open: WindowView): void {
    open.feed?.stop();
    open.tap?.close();
    open.feed = undefined;
    open.tap = undefined;
  }

  // The window's screencast ends when no view of it asks any more.
  #stopStream(window: string): void {
    if (![...this.#views.values()].some((each) => each.window === window && each.feed !== undefined)) {
      this.#streams.get(window)?.stop();
    }
  }

  // While a view holds a window, its page's focus is looked at, and the view told when it moves into a field that takes text or out (rule 127).
  #watch(window: string, fresh: boolean): void {
    this.#unwatch(window);
    if (fresh) {
      this.#host.resetFocus(window);
    }
    const watch: Watch = {
      busy: false,
      focus: undefined,
      timer: setInterval(() => {
        const holder = this.#holders.get(window);
        if (watch.busy || holder === undefined) {
          return;
        }
        watch.busy = true;
        void this.#host
          .focus(window)
          .then((focused) => {
            const moved = this.#host.focusMoved(window);
            if (focused === undefined || this.#holders.get(window) !== holder || (focused === watch.focus && !moved)) {
              return;
            }
            watch.focus = focused;
            const open = this.#views.get(holder);
            if (open !== undefined) {
              this.#say(open, `${OWN}focus`, { focused });
            }
          })
          .catch(() => undefined)
          .finally(() => {
            watch.busy = false;
          });
      }, FOCUS_MS),
    };
    watch.timer.unref?.();
    this.#watches.set(window, watch);
  }

  #unwatch(window: string): void {
    const watch = this.#watches.get(window);
    if (watch !== undefined) {
      clearInterval(watch.timer);
      this.#watches.delete(window);
    }
  }
}
