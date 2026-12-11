// The views and the relay (the browser-box spec, rules 48 to 55): a session in neko for each view your Sylo opens, control given to one view's
// person or taken back, and each view's connection joined to neko's signalling for its session, which the broker passes on unread.
import { cancelled, refused } from "./calls.ts";
import type { Neko, NekoSession, Relay } from "./neko.ts";
import { type PictureCounts, PictureFeed } from "./pictures.ts";
import { probeRelay, type RelayReach } from "./relay-probe.ts";
import { DEFAULT_SCREEN, type Screen, screenFor } from "./screens.ts";
import type { ViewConnections } from "./server.ts";
import type { ServerWebSocket } from "./websocket.ts";
import type { WindowViews } from "./window-views.ts";

interface View {
  readonly session: NekoSession;
  /** The window the view was opened on (rule 125); none when the window it was opened for is gone. */
  readonly window: string | undefined;
  socket: ServerWebSocket | undefined;
  signalling: WebSocket | undefined;
  /** The pictures this view's connection asked for (`sylo/pictures`, rule 126), while it asks; never for a view that did not. */
  feed: PictureFeed | undefined;
}

/** How often, while a view holds control, the page's focus is looked at for the person's keyboard (rule 127). */
const FOCUS_MS = 400;
/** The least time between two changes of the screen (rule 126). */
const SHAPE_GAP_MS = 150;
/** The prefix of the events a view's connection carries for the broker itself: they are never passed on to neko (rules 126 and 127). */
const OWN_EVENTS = "sylo/";

/** What the views read of the box's page: whether its focus is in a field that takes text; undefined when it can't tell. */
export interface ViewProbes {
  focus(): Promise<boolean | undefined>;
  /** A view took control: what was read of the focus before is forgotten, so its first look starts from the page as it is. */
  reset?(): void;
  /** Whether the focus moved since the last look (read once): a field in another tab taking it from one that had it says so though the answer is the same. */
  moved?(): boolean;
}

export class Views implements ViewConnections {
  readonly #neko: Neko;
  readonly #views = new Map<string, View>();
  /** Views closed here whose session neko did not end: a later `view_close` of the same view ends it again, and answers closed only then. */
  readonly #unremoved = new Map<string, NekoSession>();
  readonly #probes: ViewProbes | undefined;
  readonly #reach: (urls: readonly string[]) => Promise<RelayReach>;
  /** The views of one window each, served by the broker itself (change `window-views`): none on a Views made without them. */
  readonly #windows: WindowViews | undefined;
  #relay: Relay | undefined;
  #controlling: string | undefined;
  /** The shape the screen was given for the view that holds control, until control goes back. */
  #shaped: Screen | undefined;
  /** The shape neko's screen was last set to. */
  #applied: Screen = DEFAULT_SCREEN;
  /** Screen changes, and the return to the default, one at a time, in order. */
  #screens: Promise<unknown> = Promise.resolve();
  #focusTimer: ReturnType<typeof setInterval> | undefined;
  #focusing: boolean = false;
  #focus: boolean | undefined;

  /** `reach` measures how the box reaches a relay; a test gives its own. */
  constructor(neko: Neko, probes?: ViewProbes, reach: (urls: readonly string[]) => Promise<RelayReach> = probeRelay, windows?: WindowViews) {
    this.#neko = neko;
    this.#probes = probes;
    this.#reach = reach;
    this.#windows = windows;
  }

  /** The window views (change `window-views`): the views of one window each, which neko has nothing to do with. */
  get windows(): WindowViews {
    if (this.#windows === undefined) {
      throw refused("unsupported");
    }
    return this.#windows;
  }

  /** Whether `view` is a window view. */
  isWindowView(view: string): boolean {
    return this.#windows?.has(view) === true;
  }

  /** Whether some person holds a window, a neko view's (box-wide) or a window view's. */
  get anyHold(): boolean {
    return this.#controlling !== undefined || (this.#windows?.held.length ?? 0) > 0;
  }

  /** Every window held after a call, by the view that holds it, either kind: a neko hold is box-wide and is told as the window its view was opened on. */
  holders(): Record<string, string> {
    const held = { ...(this.#windows?.holders() ?? {}) };
    if (this.#controlling !== undefined) {
      held[this.#views.get(this.#controlling)?.window ?? "w1"] = this.#controlling;
    }
    return held;
  }

  /** `person` while a view's person holds control (rule 51), `sylo` otherwise. */
  get control(): "person" | "sylo" {
    return this.#controlling === undefined ? "sylo" : "person";
  }

  /** Whether the screen still has a shape other than your Sylo's, as one a take-back failed to undo leaves (rule 126). */
  get reshaped(): boolean {
    return this.#shaped !== undefined || !same(this.#applied, DEFAULT_SCREEN);
  }

  /** The view whose person holds control, none when your Sylo does: what a control call's answer tells your Sylo (rule 50). */
  get holder(): string | null {
    return this.#controlling ?? null;
  }

  /** Whether `view` is the view whose person holds control. */
  holds(view: string): boolean {
    return this.#controlling === view;
  }

  get count(): number {
    return this.#views.size + (this.#windows?.count ?? 0);
  }

  /**
   * `relay_set` (rule 48): neko starts again with the relay, which no view is using. While it starts, the box measures how it reaches the relay,
   * which the answer carries (`reach`) for your Sylo's log; never more than a second.
   */
  async setRelay(relay: Relay): Promise<string> {
    if (this.#views.size > 0) {
      throw refused("busy");
    }
    this.#relay = relay;
    const reach = this.#reach(relay.urls).catch((): RelayReach => ({ udp: null, tls: null }));
    await this.#neko.stop();
    await this.#neko.start(relay);
    return JSON.stringify({ relay: true, reach: await reach });
  }

  get relay(): Relay | undefined {
    return this.#relay;
  }

  /** `view_open` (rule 49); `window` is the window it was opened on, which a hold of this view is told as. */
  async open(view: string, window?: string): Promise<string> {
    if (this.#relay === undefined) {
      throw refused("no_relay");
    }
    if (this.#views.has(view) || this.#windows?.has(view) === true) {
      throw refused("exists");
    }
    this.#views.set(view, { session: await this.#neko.login(view), window, socket: undefined, signalling: undefined, feed: undefined });
    return JSON.stringify(window === undefined ? { view } : { view, window });
  }

  /** `view_open` with `screencast` (change `window-views`): a view of one window, served by the broker; it needs no relay and makes no neko session. */
  openWindow(view: string, window: string): string {
    if (this.#views.has(view) || this.windows.has(view)) {
      throw refused("exists");
    }
    this.windows.open(view, window);
    return JSON.stringify({ view, window });
  }

  /** Nobody's person holds control any more, the hands having been taken by the caller. */
  dropControl(): void {
    this.#controlling = undefined;
    this.#unwatchFocus();
  }

  /** `view_control` (rule 50). */
  async setControl(view: string, control: "person" | "sylo", stop?: AbortSignal): Promise<string> {
    const open = this.#views.get(view);
    if (open === undefined) {
      throw refused("not_found");
    }
    if (control === "person") {
      await this.#neko.clearClipboard();
      // The call was answered `failed` or withdrawn while the clipboard was cleared: the person's hands are given only by a call still wanted.
      if (stop?.aborted === true) {
        throw cancelled();
      }
      await this.#neko.give(open.session);
      this.#controlling = view;
      this.#watchFocus();
    } else {
      this.#controlling = undefined;
      this.#unwatchFocus();
      // the screen goes back to your Sylo's shape even when taking the control back failed (rule 126)
      try {
        await this.#neko.reset();
      } finally {
        await this.#unshape();
      }
    }
    return JSON.stringify({ view, control, holder: this.holder });
  }

  /**
   * `view_close` (rule 52): its connection closes, its session goes, and control comes back to your Sylo. It answers closed only once neko ended
   * the session, which is what stops the stream: if neko did not, the call fails, and a second one for the same view tries again.
   */
  async close(view: string): Promise<string> {
    if (this.#windows?.has(view) === true) {
      return this.#closeWindow(view);
    }
    const open = this.#views.get(view);
    if (open === undefined) {
      const left = this.#unremoved.get(view);
      if (left === undefined) {
        throw refused("not_found");
      }
      await this.#neko.remove(left);
      this.#unremoved.delete(view);
      return JSON.stringify({ view, closed: true, holder: this.holder });
    }
    this.#views.delete(view);
    open.feed?.stop();
    open.socket?.close();
    open.signalling?.close();
    if (this.#controlling === view) {
      this.#controlling = undefined;
      this.#unwatchFocus();
      await this.#neko.reset().catch(() => undefined);
      await this.#unshape();
    }
    this.#unremoved.set(view, open.session);
    await this.#neko.remove(open.session);
    this.#unremoved.delete(view);
    // from 1.21, the relay bridge's counts, for your Sylo's log alone (rule 52)
    const relay = this.#neko.relayCounts();
    return JSON.stringify({ view, closed: true, holder: this.holder, ...(relay === undefined ? {} : { relay }) });
  }

  // A window view closes with its connection and its hold; the answer's `holder` is the holder of its window, `null` for none.
  async #closeWindow(view: string): Promise<string> {
    const window = this.windows.windowOf(view);
    await this.windows.close(view);
    const holder = window === undefined ? undefined : this.windows.holderOf(window);
    return JSON.stringify({ view, closed: true, holder: holder ?? null });
  }

  state(view: string): "none" | "open" | "joined" {
    const open = this.#views.get(view);
    if (open === undefined) {
      return this.#windows?.state(view) ?? "none";
    }
    return open.socket === undefined ? "open" : "joined";
  }

  // Both ways, as it comes; closing the view's connection ends neither the view nor its control (rule 55), so a new one can join.
  join(view: string, socket: ServerWebSocket): void {
    if (this.#windows?.has(view) === true) {
      this.#windows.join(view, socket);
      return;
    }
    const open = this.#views.get(view);
    if (open === undefined) {
      socket.close();
      return;
    }
    // The pictures a connection asked for end with it: a new one asks again.
    open.feed?.stop();
    open.feed = undefined;
    const signalling = new WebSocket(this.#neko.signallingUrl(open.session));
    signalling.binaryType = "arraybuffer";
    open.socket = socket;
    open.signalling = signalling;
    // A connection that joins while its view holds control is told where the focus is at its next look.
    if (this.#controlling === view) {
      this.#focus = undefined;
    }
    const pending: (string | Uint8Array)[] = [];
    signalling.addEventListener("open", () => {
      for (const message of pending.splice(0)) {
        signalling.send(message);
      }
    });
    signalling.addEventListener("message", (event) => socket.send(typeof event.data === "string" ? event.data : new Uint8Array(event.data as ArrayBuffer)));
    signalling.addEventListener("close", () => socket.close());
    socket.listen({
      message: (data) => {
        // The events of rules 126 and 127 are the broker's own: read here, and never passed to neko.
        if (typeof data === "string" && data.includes(OWN_EVENTS) && this.#own(view, data, socket)) {
          return;
        }
        if (signalling.readyState === WebSocket.OPEN) {
          signalling.send(data);
        } else {
          pending.push(data);
        }
      },
      close: () => {
        signalling.close();
        if (open.socket === socket) {
          open.feed?.stop();
          open.feed = undefined;
          open.socket = undefined;
          open.signalling = undefined;
        }
      },
    });
  }

  /** One of the events a view's connection carries for the broker; false for anything else, which goes to neko. */
  #own(view: string, text: string, socket: ServerWebSocket): boolean {
    let message: { event?: unknown; payload?: unknown };
    try {
      message = JSON.parse(text) as { event?: unknown; payload?: unknown };
    } catch {
      return false;
    }
    if (typeof message.event !== "string" || !message.event.startsWith(OWN_EVENTS)) {
      return false;
    }
    if (message.event === `${OWN_EVENTS}pictures`) {
      this.#pictures(view, socket, typeof message.payload === "object" && message.payload !== null && (message.payload as { on?: unknown }).on === true);
      return true;
    }
    // Only the view that holds control shapes the screen (rule 126); the others' are dropped, as is any event the broker doesn't know.
    if (message.event === `${OWN_EVENTS}viewport` && this.#controlling === view && typeof message.payload === "object" && message.payload !== null) {
      const { width, height } = message.payload as { width?: unknown; height?: unknown };
      const screen = screenFor(width, height);
      if (screen !== undefined) {
        this.#shape(screen);
      }
    }
    return true;
  }

  /**
   * `sylo/pictures` (rule 126): the connection `socket` of `view` asks for the box's screen as JPEGs, one binary message each, or no more of them.
   * Only the connection that is the view's current one is heard; a view that never asks has none sent.
   */
  #pictures(view: string, socket: ServerWebSocket, on: boolean): void {
    const open = this.#views.get(view);
    if (open === undefined || open.socket !== socket) {
      return;
    }
    if (!on) {
      open.feed?.stop();
      open.feed = undefined;
      return;
    }
    if (open.feed !== undefined && !open.feed.stopped) {
      return;
    }
    const feed = new PictureFeed(
      { picture: () => this.#neko.picture(open.session) },
      {
        get open() {
          return socket.open;
        },
        get buffered() {
          return socket.buffered;
        },
        send: (data) => socket.send(data),
      },
    );
    open.feed = feed;
    feed.start();
  }

  /** What the pictures sent to `view` have counted so far (counts only), none when it never asked. */
  pictureCounts(view: string): Readonly<PictureCounts> | undefined {
    if (this.#windows?.has(view) === true) {
      return this.#windows.pictureCounts(view);
    }
    const counts = this.#views.get(view)?.feed?.counts;
    return counts === undefined ? undefined : { ...counts };
  }

  /** The screen takes `screen`'s shape for the view that holds control, if it isn't that shape already. */
  #shape(screen: Screen): void {
    const now = this.#shaped ?? DEFAULT_SCREEN;
    if (now.width === screen.width && now.height === screen.height) {
      return;
    }
    this.#shaped = screen;
    void this.#settleScreen();
  }

  /** The screen goes back to the shape your Sylo's calls know, once control is theirs again (rule 126). */
  async #unshape(): Promise<void> {
    if (this.#shaped === undefined && same(this.#applied, DEFAULT_SCREEN)) {
      return;
    }
    this.#shaped = undefined;
    await this.#settleScreen();
    // a change that failed is tried once more, so control never comes back with the viewer's shape still on the screen
    if (!same(this.#applied, DEFAULT_SCREEN)) {
      await this.#settleScreen();
    }
  }

  /**
   * Brings the neko screen to the shape wanted now, one change at a time and at most one every `SHAPE_GAP_MS`: shapes asked while one is
   * being made are merged into the latest, so a page or a viewer that alternates shapes costs the box one change, never a queue of them.
   */
  #settleScreen(): Promise<unknown> {
    this.#screens = this.#screens
      .then(async () => {
        const want = this.#shaped ?? DEFAULT_SCREEN;
        if (same(want, this.#applied)) {
          return;
        }
        await this.#neko.setScreen(want);
        this.#applied = want;
        await new Promise((resolve) => setTimeout(resolve, SHAPE_GAP_MS));
      })
      .catch(() => undefined);
    return this.#screens;
  }

  /** While a view holds control, the page's focus is looked at, and the view told when it moves into a field that takes text or out (rule 127). */
  #watchFocus(): void {
    this.#unwatchFocus();
    const probes = this.#probes;
    if (probes === undefined) {
      return;
    }
    this.#focus = undefined;
    probes.reset?.();
    this.#focusTimer = setInterval(() => {
      const view = this.#controlling;
      if (this.#focusing || view === undefined) {
        return;
      }
      this.#focusing = true;
      void probes
        .focus()
        .then((focused) => {
          const moved = probes.moved?.() ?? false;
          if (focused === undefined || this.#controlling !== view || (focused === this.#focus && !moved)) {
            return;
          }
          this.#focus = focused;
          this.#views.get(view)?.socket?.send(JSON.stringify({ event: `${OWN_EVENTS}focus`, payload: { focused } }));
        })
        .catch(() => undefined)
        .finally(() => {
          this.#focusing = false;
        });
    }, FOCUS_MS);
    this.#focusTimer.unref?.();
  }

  #unwatchFocus(): void {
    if (this.#focusTimer !== undefined) {
      clearInterval(this.#focusTimer);
      this.#focusTimer = undefined;
    }
    this.#focus = undefined;
  }

  /** Neko stopped with the box, or started again: every view's session went with it. */
  forget(): void {
    this.#unwatchFocus();
    this.#shaped = undefined;
    // what the screen is now is not known: neko starts it again, so the next change is made, never skipped as the same one
    this.#applied = { width: 0, height: 0 };
    for (const open of this.#views.values()) {
      open.feed?.stop();
      open.socket?.close();
      open.signalling?.close();
    }
    this.#views.clear();
    this.#controlling = undefined;
    this.#windows?.forget();
  }
}

function same(a: Screen, b: Screen): boolean {
  return a.width === b.width && a.height === b.height;
}
