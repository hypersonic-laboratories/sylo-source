// A stand-in for the person's Chrome and for the Durable Object that serves it, for the tests of a restart of the object under the same extension worker:
// one `Chrome` (its worker, its views and windows, which a restart of the object does not touch) and any number of `Process`es over one `disk` (the object's
// storage), each a fresh MacLink, BoxViews and BrowserTasks, as a woken object builds them. The wiring of an admission below is a hand copy of sylo.ts's (chrome-view-drop.test.ts restarts the real object):
// the tests prove the logic the object ships, not a copy of its decisions.
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import type { RunWork } from "@sylo/loop/runs";
import type { Desired } from "@sylo/protocol/box/desired";
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { CONTENT_LINE, NOTHING_FOUND_LINE, readObservation } from "@sylo/protocol/box/observation";
import { pageMovedWire } from "@sylo/protocol/box/view";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { vi } from "vitest";
import type { LogFields } from "../log.ts";
import { BrowserTasks } from "./browser-tasks.ts";
import { welcomeFrame } from "./chrome-grant.ts";
import { ChromeSessions, type GoneView } from "./chrome-session.ts";
import type { Kept } from "./life.ts";
import { type LinkHost, MacLink } from "./mac-link.ts";
import { ChromeViewRelay } from "./view-relay.ts";
import { BoxViews } from "./views.ts";

export const HOST = "chrome-a";
export const START = "AAAAAAAAAAAAAAAAAAAAAA";
export const OTHER_START = "BBBBBBBBBBBBBBBBBBBBBB";
const PAGE = `Did it.\nPage: "Orders"\nURL: https://www.lume.example.com/orders\nTabs:\n  t1 (this one)\n${CONTENT_LINE}\n${NOTHING_FOUND_LINE}`;

/** The object's storage: it outlives every `Process`. */
export interface Disk {
  readonly kept: Kept;
  readonly sessions: ChromeSessions;
  /** The tasks whose current tab is in the Chrome (the route keeps them across a restart). */
  readonly runs: Set<string>;
  /** The time, which goes on across a restart. */
  readonly clock: { now: number };
  /** Random bytes never repeat across lives of the object, as a real object's never do. */
  readonly drawn: { count: number };
  /** The page each task last showed, as the object keeps it sealed (`BrowserTasksParts.keepPage`). */
  readonly pages: Map<string, string>;
}

export function disk(): Disk {
  const map = new Map<string, unknown>();
  const kept: Kept = { get: (key) => map.get(key), put: (key, value) => void map.set(key, structuredClone(value)), delete: (key) => map.delete(key) };
  return { kept, sessions: new ChromeSessions(kept), runs: new Set(), clock: { now: Date.UTC(2026, 10, 1, 12) }, drawn: { count: 0 }, pages: new Map() };
}

interface ChromeView {
  readonly run: string;
  readonly window?: string;
  control: "sylo" | "person";
  /** The picture is not running (the extension grants the person's hold to a streaming view only). */
  stalled?: true;
}

/** The person's Chrome: its extension worker keeps its views and windows whatever the edge does. */
export class Chrome {
  start = START;
  /** The link this extension is paired as. */
  host = HOST;
  readonly views = new Map<string, ChromeView>();
  readonly windows = new Set<string>(["w1"]);
  /** Every call that reached it, in order. */
  readonly calls: BrowserCall[] = [];
  /** The views a device just sent a sealed `take` for: the extension grants the person's hold to a view that is asked fresh (it is used once). */
  readonly asked = new Set<string>();
  /** Ops whose next call is lost with the link: it never reaches the worker. */
  readonly lose = new Set<string>();
  /** What the extension does at its admission: an older one neither says it resumes the views the edge lists as held nor lists the views it holds. */
  readonly does: { resumes: boolean; lists: boolean; desired: boolean } = { resumes: true, lists: true, desired: true };
  /** The desired states the edge told it though it did not say `desired`: none is ever read. */
  readonly unread: Desired[] = [];
  /**
   * An extension that holds each window on its own (#2363): a take of a view moves only its own window's hold, a view of another window opens while one is held, and
   * every control answer names `holders`, the windows held, which leaves out a view opened on no window (the first window) as the real one does.
   */
  perWindow: boolean = false;
  /** The newest `seq` it applied: an older state is ignored, as the real extension does. */
  #seq = 0;
  #windows = 1;

  /** The worker exits and a new one starts: it keeps nothing of the old. */
  restart(start: string): void {
    this.start = start;
    this.#seq = 0;
    this.views.clear();
    this.windows.clear();
    this.windows.add("w1");
    this.#windows = 1;
  }

  /** The extension refuses what touches a window while the person holds one (an extension before the per-window rule). */
  #personHolds(): boolean {
    return [...this.views.values()].some((view) => view.control === "person");
  }

  /** What a per-window answer says of the holds: the holder of `window` (undefined: the first window, opened on none), and every named window held. */
  #holding(window: string | undefined): { holder: string | null; holders: Record<string, string> } {
    const held = [...this.views].filter(([, each]) => each.control === "person");
    return {
      holder: held.find(([, each]) => each.window === window)?.[0] ?? null,
      holders: Object.fromEntries(held.flatMap(([id, each]) => (each.window === undefined ? [] : [[each.window, id]]))),
    };
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the extension's op table, one case each, as the stand-in worker answers them
  receive(call: BrowserCall): BrowserAnswer {
    if (this.lose.delete(call.op)) {
      return { outcome: "lost" };
    }
    this.calls.push(call);
    if (!/^(view|window)_/.test(call.op) && call.args.window === undefined) {
      // (a task's call with no window works in the first one, which the worker opens anew when a desired state closed it)
      this.windows.add("w1");
    }
    const view = String(call.args.view);
    switch (call.op) {
      case "view_open":
        {
          // as the real extension: a view it has, asked again for the same run on another window, follows the run there (its hold with it); any other is the same view twice
          const had = this.views.get(view);
          if (had !== undefined) {
            if (had.run === String(call.args.run) && typeof call.args.window === "string" && call.args.window !== had.window) {
              this.views.set(view, { ...had, window: call.args.window });
              return { outcome: "done", text: JSON.stringify({ view }) };
            }
            return { outcome: "refused", code: "exists" as never };
          }
        }
        if (!this.perWindow && this.#personHolds()) {
          return { outcome: "refused", code: "person_active" as never };
        }
        this.views.set(view, { run: String(call.args.run), ...(typeof call.args.window === "string" ? { window: call.args.window } : {}), control: "sylo" });
        return { outcome: "done", text: JSON.stringify({ view }) };
      case "view_close": {
        const closed = this.views.get(view);
        if (!this.views.delete(view)) {
          return { outcome: "refused", code: "not_found" };
        }
        return { outcome: "done", text: JSON.stringify({ view, ...(this.perWindow ? this.#holding(closed?.window) : {}) }) };
      }
      case "view_control": {
        const held = this.views.get(view);
        if (held === undefined) {
          return { outcome: "refused", code: "not_found" };
        }
        if (call.args.control === "person") {
          // as the real extension: the person's hold goes to a view that is streaming and holds it already or was just asked, and any other is answered `not_found`
          const fresh = this.asked.delete(view);
          if (held.stalled === true || (held.control !== "person" && !fresh)) {
            return { outcome: "refused", code: "not_found" };
          }
        }
        if (this.perWindow && call.args.control === "person") {
          for (const other of this.views.values()) {
            if (other !== held && other.window === held.window) {
              other.control = "sylo";
            }
          }
        }
        held.control = call.args.control === "person" ? "person" : "sylo";
        if (this.perWindow) {
          return { outcome: "done", text: JSON.stringify({ view, control: held.control, ...this.#holding(held.window) }) };
        }
        return { outcome: "done", text: JSON.stringify({ view, holder: held.control === "person" ? view : null }) };
      }
      case "window_new": {
        if (this.#personHolds()) {
          return { outcome: "refused", code: "person_active" as never };
        }
        this.#windows += 1;
        const window = `w${this.#windows}`;
        this.windows.add(window);
        return { outcome: "done", text: JSON.stringify({ window, tab: "t1" }) };
      }
      case "window_close": {
        if (this.#personHolds()) {
          return { outcome: "refused", code: "person_active" as never };
        }
        return this.windows.delete(String(call.args.window)) ? { outcome: "done", text: "{}" } : { outcome: "refused", code: "not_found" };
      }
      default:
        return { outcome: "done", text: PAGE };
    }
  }

  /** Every desired state the edge told it, in order (`box_admitted.desired` and `box_desired`). */
  readonly desireds: Desired[] = [];

  /**
   * It applies a desired state as the real extension does: every view and every window of Sylo's not listed is closed, and a hold is kept or removed by it and never
   * granted (the person's own take is the only way to one). A state older than one applied is ignored.
   */
  apply(desired: Desired): void {
    if (!this.does.desired) {
      this.unread.push(desired);
      return;
    }
    this.desireds.push(desired);
    if (desired.seq !== undefined) {
      if (desired.seq <= this.#seq) {
        return;
      }
      this.#seq = desired.seq;
    }
    for (const id of [...this.views.keys()]) {
      const listed = desired.views.find((each) => each.id === id);
      const view = this.views.get(id);
      if (listed === undefined) {
        this.views.delete(id);
      } else if (view !== undefined && listed.holder !== "person") {
        view.control = "sylo";
      }
    }
    for (const name of [...this.windows]) {
      if (!desired.windows.includes(name)) {
        this.windows.delete(name);
      }
    }
  }

  /** What it says at its admission: the welcome tells whether the edge resumes views, and the extension says so back only then. */
  admit(welcome: { readonly resumes?: unknown; readonly desired?: unknown }): string {
    return JSON.stringify({
      v: 1,
      type: "box_admit",
      hostId: this.host,
      grant: "g".repeat(20),
      proof: "p".repeat(20),
      start: this.start,
      ...(this.does.lists ? { views: [...this.views.keys()] } : {}),
      windows: [...this.windows],
      calls: true,
      ...(welcome.resumes === true && this.does.resumes ? { resumes: true } : {}),
      ...(welcome.desired === true && this.does.desired ? { desired: true } : {}),
    });
  }
}

class Sockets implements LinkHost {
  readonly all: { readonly socket: WebSocket; kept: unknown }[] = [];
  link: MacLink | undefined;
  #dead = false;
  /** The object was reset: nothing of it runs any more. */
  get dead(): boolean {
    return this.#dead;
  }
  die(): void {
    this.#dead = true;
  }

  acceptWebSocket(socket: WebSocket): void {
    socket.accept();
    const entry = { socket, kept: undefined as unknown };
    this.all.push(entry);
    Object.defineProperty(socket, "serializeAttachment", {
      value: (value: unknown): void => {
        entry.kept = value;
      },
    });
    Object.defineProperty(socket, "deserializeAttachment", { value: (): unknown => entry.kept });
    socket.addEventListener("message", (event) => {
      if (!this.dead) {
        void this.link?.message(socket, event.data);
      }
    });
    socket.addEventListener("close", () => {
      // (a hibernatable socket that closed is no longer one of the object's, as in workerd)
      this.all.splice(this.all.indexOf(entry), 1);
      if (!this.dead) {
        void this.link?.closed(socket);
      }
    });
  }

  getWebSockets(): WebSocket[] {
    return this.all.map((entry) => entry.socket);
  }
}

/** The person's phone: it opens a view, joins it and takes the browser. */
export interface Viewer {
  readonly notes: string[];
  readonly closed: Promise<number>;
  /** The phone closes the view's connection (its network went, the app was put away). */
  close(): void;
}

export function settled(): Promise<void> {
  return (async () => {
    for (let tick = 0; tick < 8; tick++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  })();
}

/** One life of the Durable Object: its link, views and tasks, built over the shared storage as a woken object builds them. */
export class Process {
  readonly link: MacLink;
  readonly views: BoxViews;
  readonly tasks: BrowserTasks;
  readonly relay: ChromeViewRelay;
  readonly logs: (readonly [string, LogFields])[] = [];
  readonly frames = new Map<WebSocket, ServerFrame[]>();
  /** What this life sent to the extension, in order. */
  readonly sent: BrowserCall[] = [];
  /** What the edge told the extension at its admission (`box_admitted`). */
  readonly admitted: { readonly resumed?: readonly string[]; readonly desired?: unknown }[] = [];
  /** The tasks the person holds now (taken over and not handed back), and every hand back, in order. */
  readonly held = new Set<string>();
  readonly handedBack: { readonly runId: string; readonly text: string; readonly gave: boolean; readonly how: string | undefined }[] = [];
  /** The tasks whose page was handed to the person (asked, or taken) and when, and the tasks the page moving on answered. */
  readonly handed = new Map<string, number>();
  readonly moved: string[] = [];
  /** The device connections that are a browser's under a web grant, not a full device's. */
  readonly companions = new Set<WebSocket>();
  readonly minor: number | undefined;
  readonly #sockets = new Sockets();
  #browser: WebSocket | undefined;
  #admissions = 0;
  get now(): number {
    return this.disk.clock.now;
  }
  readonly #timers: { at: number; run: () => void; cancelled: boolean }[] = [];

  readonly disk: Disk;
  readonly chrome: Chrome;
  /** The paired Chromes by link, and the one the line serves. */
  readonly chromes = new Map<string, Chrome>();
  serving = HOST;

  constructor(lived: Disk, chrome: Chrome) {
    this.disk = lived;
    this.chrome = chrome;
    this.chromes.set(chrome.host, chrome);
    const { kept, sessions } = lived;
    this.relay = new ChromeViewRelay({
      toBrowser: (text, start) => this.link.sendRaw(text, start),
      log: (event, fields) => void this.logs.push([event, fields]),
    });
    const answer = async (call: BrowserCall): Promise<BrowserAnswer> => {
      if (!this.link.connected(this.serving)) {
        return { outcome: "lost" };
      }
      this.sent.push(call);
      // (a call travels the link after a state told before it, as on the real socket: the frames already sent are read first)
      for (let tick = 0; tick < 3; tick++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return (this.chromes.get(this.serving) ?? this.chrome).receive(call);
    };
    this.tasks = new BrowserTasks({
      box: {
        taskStarted: async () => ({ state: "none" }),
        taskResumed: async () => ({ state: "none" }),
        taskWaiting: async () => undefined,
        taskEnded: async () => undefined,
        taskLeft: async () => undefined,
        endpoint: () => undefined,
        status: async () => ({ state: "none" }),
        stop: async () => ({ state: "none" }),
      } as never,
      route: {
        whereOf: () => "chrome",
        go: () => undefined,
        released: () => undefined,
        chromeRuns: () => [...this.disk.runs],
        chromeMinor: () => BOX_MINOR,
        hostFor: () => this.serving,
        serving: () => true,
        forget: () => undefined,
        chromeLink: () => undefined,
        chromeGap: () => "none",
        prospect: () => this.serving,
        chooseChrome: async () => undefined,
        chromeStart: () => this.link.endpoint(this.serving)?.start,
        chromeHost: () => this.serving,
        chromeStartOf: (host: string) => this.link.endpoint(host)?.start,
        callsKept: () => true,
        chromeWorker: () => this.link.session(this.serving)?.start,
      } as never,
      bridge: {
        browser: () => ({ call: async (request: BrowserCall) => answer(request) }),
        ended: () => undefined,
        keysHeld: () => true,
        ready: async () => ({ start: this.chrome.start, chrome: "150", sandbox: false, logins: false }),
        minor: BOX_MINOR,
      },
      vault: () => ({ load: async () => ({ outcome: "none" as const }), save: async () => true }),
      kept,
      sessions,
      views: () => this.views,
      desired: (host: string) => this.#tellDesired(host),
      prefersChrome: () => true,
      startedByPerson: () => true,
      keepPage: (runId: string, url: string) => void this.disk.pages.set(runId, url),
      keptPage: async (runId: string) => this.disk.pages.get(runId),
      chromeName: () => "Bison",
      pause: async () => undefined,
      log: () => undefined,
      now: () => this.now,
      failed: (error: unknown) => {
        throw error;
      },
    } as never);
    this.views = new BoxViews({
      box: {
        endpoint: () => undefined,
        viewers: () => undefined,
        keepRelay: () => undefined,
        keptRelay: () => undefined,
        lendRelay: () => undefined,
        lentRelays: () => [],
        relayRevoked: () => undefined,
        nextView: () => "cloud-1",
        startViews: () => [],
      },
      bridge: { browser: () => ({ call: async () => ({ outcome: "lost" as const }) }), ended: () => undefined },
      chrome: {
        bridge: { browser: () => ({ call: async (request: BrowserCall) => answer(request) }), ended: () => undefined },
        relay: this.relay,
        connected: () => this.link.connected(this.serving),
        minor: () => BOX_MINOR,
        start: () => this.link.endpoint(this.serving)?.start,
        host: () => this.serving,
      },
      relays: { mint: async () => undefined, revoke: async () => undefined },
      tasks: {
        state: () => "chrome",
        takeOver: async (runId: string) => {
          this.held.add(runId);
          // (as the loop keeps it: a take of a hand-over the task asked for keeps that time; a take the person began on their own has none)
          return true;
        },
        handBack: async (runId: string, text: string, gave: boolean, how?: string) => {
          this.handedBack.push({ runId, text, gave, how });
          this.handed.delete(runId);
          return this.held.delete(runId);
        },
        held: (runId: string) => this.held.has(runId),
        handedAt: (runId: string) => this.handed.get(runId),
        pageMoved: async (runId: string) => {
          if (!this.handed.delete(runId)) {
            return false;
          }
          this.moved.push(runId);
          this.held.delete(runId);
          return true;
        },
        pageNow: async () => "Page",
        windowOf: (runId: string, mayTake: () => boolean) => this.tasks.windowOf(runId, mayTake),
      },
      sessions,
      desired: (host: string) => this.#tellDesired(host),
      companion: (socket: WebSocket) => this.companions.has(socket),
      companionView: (socket: WebSocket) => (this.companions.has(socket) ? { grant: "w".repeat(20), minor: 999 } : undefined),
      send: (socket: WebSocket, frame: ServerFrame) => void this.frames.set(socket, [...(this.frames.get(socket) ?? []), frame]),
      log: (event: string, fields: LogFields) => void this.logs.push([event, fields]),
      failed: (error: unknown) => {
        throw error;
      },
      now: () => this.now,
      random: (bytes: number) => new Uint8Array(bytes).fill(++this.disk.drawn.count % 256),
      later: (ms: number, run: () => void) => {
        const timer = { at: this.now + ms, run, cancelled: false };
        this.#timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    } as never);
    this.minor = BOX_MINOR;
    this.link = new MacLink({
      ctx: this.#sockets,
      sessions,
      admit: async () => true,
      grants: {
        welcome: () => ({ frame: welcomeFrame("a".repeat(43), "c".repeat(43)), challenge: "c".repeat(43) }),
        admit: async () => ({ ok: true as const, exp: this.now + 86_400_000 }),
        over: () => undefined,
        lost: () => undefined,
      },
      viewFrame: (text: string, start: string) => this.relay.fromBrowser(text, start),
      viewing: (start: string) => this.views.viewing(start),
      away: (start: string, final: boolean, keeps: boolean, session: boolean) => void this.views.browserAway(start, final, keeps, session),
      // The wiring of an admission, copied from sylo.ts by hand: a change there is not seen here. (chrome-view-drop.test.ts restarts the real object over the same storage.)
      admitted: (
        hostId: string,
        _machine: unknown,
        start: string,
        views: readonly string[],
        windows: readonly string[] | undefined,
        _resumed: boolean,
        gone: readonly GoneView[],
      ) => {
        this.tasks.chromeListed(start, windows, hostId);
        void this.views.browserBack(hostId, start, gone, views).then(() => {
          this.#admissions += 1;
        });
      },
      viewGone: (hostId: string, start: string, view: string) => void this.views.browserEnded(hostId, start, view),
      pageMoved: (hostId: string, start: string, window: string, ago: number) => void this.views.browserMoved(hostId, start, window, this.now - ago),
      now: () => this.now,
      log: (event: string, fields: LogFields) => void this.logs.push([event, fields]),
    } as never);
    this.#sockets.link = this.link;
  }

  /** The Chrome is told the desired state of its views and windows while its link is up (sylo.ts wires the same). */
  #tellDesired(host: string): void {
    this.link.tellDesired(host);
  }

  /** The Chrome's extension connects its link and is admitted, as the object serves it. */
  async connect(chrome: Chrome = this.chrome): Promise<void> {
    const before = this.#admissions;
    const pair = new WebSocketPair();
    this.link.accept(pair[1]);
    const browser = pair[0];
    this.chromes.set(chrome.host, chrome);
    if (chrome === this.chrome) {
      this.#browser = browser;
    }
    browser.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as { type?: string; resumes?: unknown; resumed?: readonly string[]; desired?: Desired };
      if (frame.type === "box_welcome") {
        browser.send(chrome.admit(frame));
      } else if (frame.type === "box_admitted") {
        this.admitted.push(frame);
        if (frame.desired !== undefined) {
          chrome.apply(frame.desired);
        }
      } else if (frame.type === "box_desired" && frame.desired !== undefined) {
        chrome.apply(frame.desired);
      }
    });
    browser.accept();
    await vi.waitFor(() => {
      if (this.#admissions === before) {
        throw new Error("not admitted yet");
      }
    });
    await settled();
  }

  /** The task's page is handed to the person (it asked them to take over) at this life's time. */
  handOver(runId: string): void {
    this.handed.set(runId, this.now);
  }

  /** The extension says the page of `window` settled on a new address `ago` ms ago. */
  pageMoved(window: string, ago = 1500): void {
    this.#browser?.send(pageMovedWire(window, ago));
  }

  /** The link drops: the object sees the close. */
  drop(): void {
    this.#browser?.close(1001);
  }

  /** The object is reset: nothing of this life runs again, and its sockets die with it. */
  reset(): void {
    this.#sockets.die();
    try {
      this.#browser?.close(1001);
    } catch {
      // Already closed.
    }
  }

  /** Time passes for this life's timers. */
  advance(ms: number): void {
    this.disk.clock.now += ms;
    for (const timer of this.#timers) {
      if (!timer.cancelled && timer.at <= this.now) {
        timer.cancelled = true;
        timer.run();
      }
    }
  }

  /** A task works in the Chrome's first window (its first call opens it). */
  async working(runId = "run-1", options: { readonly sees?: boolean } = {}) {
    this.disk.runs.add(runId);
    this.tasks.runs().launched(runId, true);
    const browser = this.tasks.browser({ run: runWork(runId), hosts: { id: runId, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined } });
    const page = await browser.call(
      { op: "open", args: { url: "https://www.lume.example.com/orders" }, in: "chrome" },
      { signal: new AbortController().signal },
    );
    // (with `sees`, the edge has the task's record of the page, which a window opened again falls back to)
    if (options.sees === true && page.outcome === "done") {
      const read = readObservation(page.text);
      if (read.ok) {
        browser.observed(read.observation, false);
      }
    }
    return browser;
  }

  /** The phone takes the browser from the view: the sealed `take` reaches the extension first, which grants the hold to the view it just asked. */
  async take(device: WebSocket, view: string): Promise<void> {
    this.chrome.asked.add(view);
    this.views.receive(device, { type: "view_control", view, take: true });
    await settled();
  }

  /** A device asks to watch the task and is offered the view. */
  async offer(device: WebSocket, runId = "run-1") {
    this.views.receive(device, { type: "view_open", requestId: `req-${++this.disk.drawn.count}`, runId });
    await settled();
    const offers = (this.frames.get(device) ?? []).filter((frame) => frame.type === "view_offer");
    return offers.at(-1);
  }

  /** The device's connection with the offer's session. */
  async join(session: string, link = true): Promise<Viewer> {
    const response = await this.views.connect(session, link);
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error("no WebSocket");
    }
    const notes: string[] = [];
    const closed = new Promise<number>((resolve) => socket.addEventListener("close", (event) => resolve(event.code)));
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        notes.push(event.data);
      }
    });
    socket.accept();
    await settled();
    return { notes, closed, close: () => socket.close(1001) };
  }

  ops(): string[] {
    return this.sent.map((call) => `${call.op}${call.args.control === undefined ? "" : ` ${String(call.args.control)}`}`);
  }
}

function runWork(runId: string): RunWork {
  return {
    runId,
    waitForHost: async () => undefined,
    asking: () => undefined,
    browser: {
      site: () => undefined,
      worked: () => undefined,
      looked: () => undefined,
      did: () => undefined,
      acted: () => undefined,
      handOver: () => undefined,
      held: () => false,
      asked: () => "",
      said: () => ({ words: [], exchanges: [] }),
      inChrome: () => undefined,
      wentOn: () => undefined,
      chromeMissed: () => undefined,
      mayLeaveChrome: () => true,
      reserveCloud: () => true,
      releaseCloud: () => undefined,
      cloudPlace: async () => undefined,
    },
  };
}
