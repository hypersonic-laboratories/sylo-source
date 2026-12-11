// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all assist/source/organizeImports: a test rig, not product code
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// The scripted phone, built on the app's OWN code and no frame sender of its own: the dev device and its sign-in (AppDevice, enrollDevice), the chat
// (ChatStore over the app's Connection and the protocol's ChatSession), the live views (BrowserViews, with the sealed view device the app builds), the
// tasks the app keeps (BrowserTasks), Hand back (handBackFromView) and the approval of a Chrome's pairing (ApproveCore). So the order in which the app
// opens a view, sends its shape, takes and hands back, and what it does when it goes to the background and comes back, is the app's.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { handBackFromView } from "../../../app/src/core/browser/hand-back.ts";
import { clicked, nekoInput } from "../../../app/src/core/browser/input.ts";
import { hearRun } from "../../../app/src/core/browser/queue.ts";
import type { Picture } from "../../../app/src/core/browser/sealed.ts";
import { BrowserTasks, waitingForBrowser } from "../../../app/src/core/browser/tasks.ts";
import { BrowserViews, type ViewHandle, type ViewState } from "../../../app/src/core/browser/views.ts";
import { ChatStore } from "../../../app/src/core/chat/store.ts";
import { AppDevice } from "../../../app/src/core/device/app-device.ts";
import { enrollDevice } from "../../../app/src/core/device/enroll.ts";
import { memoryStore } from "../../../app/src/core/platform/device-store.ts";
import { newId, randomFraction } from "../../../app/src/core/platform/random.ts";
import { ApproveCore } from "../../../app/src/core/pairing/approver.ts";
import { approverBackend } from "../../../app/src/core/pairing/backend.ts";
import { followRuns } from "../../../app/src/features/chat/browser/live/follow-runs.ts";
import { DevSession } from "../../../../tools/chat/src/sign-in.ts";
import { log, now, sleep, until } from "./util.ts";

/** The phone's live stage in points: a 390 wide phone's viewer, less the viewer's fixed chrome (header, hand-over bar). The first picture is held to its aspect. */
export const STAGE = Object.freeze({ width: 390, height: 560 });

export interface ViewEventNote {
  readonly t: number;
  readonly kind: string;
  readonly view?: string;
  readonly run?: string;
  readonly reason?: string;
  readonly code?: string;
}

export interface Shot {
  readonly t: number;
  readonly width: number;
  readonly height: number;
  readonly jpeg: Uint8Array;
  readonly seq: number;
}

/** Another screen of the account (see `Phone.viewer`). */
export interface Viewer {
  readonly pictures: ReadonlyMap<string, { first?: Shot; last?: Shot; count: number }>;
  watch(runId: string): ViewHandle;
  stateOf(runId: string): ViewState | undefined;
  dispose(): void;
}

export class Phone {
  readonly device: AppDevice;
  readonly session: DevSession;
  readonly chat: ChatStore;
  readonly tasks: BrowserTasks;
  readonly api: string;
  readonly edgeUrl: string;
  views: BrowserViews | undefined;
  readonly viewEvents: ViewEventNote[] = [];
  readonly runIds: string[] = [];
  /** The first and the newest sealed picture of each run's view, and how many came. */
  readonly pictures = new Map<string, { first?: Shot; last?: Shot; count: number; reset: number }>();

  private constructor(device: AppDevice, session: DevSession, chat: ChatStore, tasks: BrowserTasks, api: string, edgeUrl: string) {
    this.edgeUrl = edgeUrl;
    this.device = device;
    this.session = session;
    this.chat = chat;
    this.tasks = tasks;
    this.api = api;
  }

  /** Signs the dev user in at the backend, enrolls its device (the account's first), and opens the chat to the edge at `edgeUrl`. */
  static async create(input: { readonly home: string; readonly api: string; readonly edgeUrl: string; readonly user: string }): Promise<Phone> {
    const module = await loadModule();
    const crypto = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(module, { environment: "local" });
    const device = await AppDevice.open(memoryStore(), "local", { keys: null, crypto });
    const session = new DevSession({ home: input.home, env: "local", user: input.user, api: input.api, identity: async () => device.identity });
    const first = await session.token();
    const enrolled = await enrollDevice({ origin: input.api, backendToken: first.backendToken, device, platform: "web" });
    if (!enrolled.ok) {
      throw new Error(`enrolling the phone's device: ${JSON.stringify(enrolled)}`);
    }
    await session.renewed();
    const chat = new ChatStore({
      url: input.edgeUrl,
      token: async () => (await session.token()).edgeToken,
      signer: async () => device.signer(),
      newId,
      random: randomFraction,
    });
    const tasks = new BrowserTasks();
    const phone = new Phone(device, session, chat, tasks, input.api, input.edgeUrl);
    followRuns(chat, tasks);
    chat.onRuns((event) => {
      if (event.kind === "run_start" && !phone.runIds.includes(event.run.runId)) {
        phone.runIds.push(event.run.runId);
      }
    });
    log("phone: device enrolled, account signed in");
    return phone;
  }

  /** Approves the pairing a Chrome extension shows as `code`, as the app's add-a-device screen does: type the code, read the asking, approve. */
  async approvePairing(code: string): Promise<void> {
    const approve = new ApproveCore({
      device: async () => this.device.approver({ recipient: undefined, log: async () => undefined }),
      backend: approverBackend({ apiOrigin: this.api, backendToken: async () => (await this.session.token()).backendToken }),
    });
    approve.type();
    approve.setTyped(code);
    approve.submit();
    const asking = await until("the approval screen", () => (["asking", "ended"].includes(approve.getSnapshot().step) ? approve.getSnapshot() : undefined), 60_000, 100);
    if (asking.step !== "asking") {
      throw new Error(`pairing did not ask: ${JSON.stringify({ step: asking.step, ended: asking.ended })}`);
    }
    log(`phone: pairing asks as ${JSON.stringify(asking.asking === undefined ? {} : { kind: asking.asking.kind, hands: asking.asking.hands })}`);
    approve.approve();
    await until("the approval to finish", () => (["added", "ended"].includes(approve.getSnapshot().step) ? approve.getSnapshot() : undefined), 60_000, 100).then((done) => {
      if (done.step !== "added") {
        throw new Error(`pairing was not added: ${done.step}`);
      }
    });
    log("phone: Chrome approved");
  }

  /** The app's live views over this phone's chat: its own `BrowserViews`, sealed to the phone's view device, handing each picture to `picture`. */
  async #viewsOver(chat: ChatStore, tasks: BrowserTasks, picture: (runId: string, picture: Picture) => void): Promise<BrowserViews> {
    const sealed = await this.device.sealedView();
    return new BrowserViews(chat, {
      socket: (url, protocols) => {
        const socket = new WebSocket(url, protocols);
        const path = (() => {
          try {
            return new URL(url).pathname;
          } catch {
            return "?";
          }
        })();
        socket.addEventListener("open", () => this.viewEvents.push({ t: now(), kind: "socket:open", reason: path }));
        socket.addEventListener("close", (event) => this.viewEvents.push({ t: now(), kind: "socket:close", reason: `${path} ${event.code}` }));
        return socket as never;
      },
      peer: () => {
        throw new Error("the rig's phone has no WebRTC: the person's own Chrome is watched as sealed pictures");
      },
      newId,
      framesFromStats: false,
      picture,
      held: (runId) => tasks.get(runId)?.control !== undefined,
      queued: (runId) => waitingForBrowser(tasks.get(runId)),
      sealed,
    });
  }

  /** The chat starts (the app's `store.start()`), and the live views and what the app keeps of the tasks are linked, as `linkBrowser` does. */
  async link(): Promise<void> {
    const views = await this.#viewsOver(this.chat, this.tasks, (runId, picture) => this.#pictured(runId, picture));
    this.views = views;
    this.chat.onRuns((event) => hearRun(this.tasks, views, event));
    this.chat.onViews((event) => {
      if (event.kind === "view") {
        this.viewEvents.push({
          t: now(),
          kind: `view:${event.outcome}`,
          ...(event.outcome === "offered" ? { view: event.offer.view, run: event.offer.runId } : {}),
          ...(event.outcome === "refused" ? { code: event.code } : {}),
        });
      } else {
        this.viewEvents.push({ t: now(), kind: "view_end", view: event.view, reason: event.reason });
      }
    });
    this.chat.start();
    await until("the chat's sync", () => this.chat.getSnapshot().isSynced, 60_000, 100);
    log("phone: chat synced");
  }

  /**
   * Another screen of the same account at the same time (the desktop app beside the phone): its own connection to the edge, its own `BrowserViews` and so its
   * own lease, its own pictures. The app lets one screen stream one task at a time; several screens stream several tasks.
   */
  async viewer(): Promise<Viewer> {
    const chat = new ChatStore({
      url: this.edgeUrl,
      token: async () => (await this.session.token()).edgeToken,
      signer: async () => this.device.signer(),
      newId,
      random: randomFraction,
    });
    const tasks = new BrowserTasks();
    followRuns(chat, tasks);
    const pictures = new Map<string, { first?: Shot; last?: Shot; count: number }>();
    const views = await this.#viewsOver(chat, tasks, (runId, picture) => {
      const shot: Shot = { t: now(), width: picture.width, height: picture.height, jpeg: picture.jpeg, seq: picture.seq };
      const kept = pictures.get(runId) ?? { count: 0 };
      pictures.set(runId, { ...kept, ...(kept.first === undefined ? { first: shot } : {}), last: shot, count: kept.count + 1 });
    });
    chat.onRuns((event) => hearRun(tasks, views, event));
    chat.start();
    await until("the screen's chat sync", () => chat.getSnapshot().isSynced, 60_000, 100);
    return {
      pictures,
      watch(runId: string): ViewHandle {
        const handle = (views.use as (run: string, kind: "deliberate", shape: { width: number; height: number }) => ViewHandle)(runId, "deliberate", { width: STAGE.width, height: STAGE.height });
        setTimeout(() => handle.viewport(STAGE.width, STAGE.height), 40);
        return handle;
      },
      stateOf: (runId) => views.stateOf(runId),
      dispose: () => {
        views.dispose();
        chat.stop();
      },
    };
  }

  #pictured(runId: string, picture: Picture): void {
    const shot: Shot = { t: now(), width: picture.width, height: picture.height, jpeg: picture.jpeg, seq: picture.seq };
    const kept = this.pictures.get(runId) ?? { count: 0, reset: 0 };
    this.pictures.set(runId, { ...kept, ...(kept.first === undefined ? { first: shot } : {}), last: shot, count: kept.count + 1 });
  }

  /** Forgets the pictures of `runId`, so the next one counted is the first of a new look. */
  forgetPictures(runId: string): void {
    this.pictures.delete(runId);
  }

  /** The ids of the views the edge offered this phone for `runId`, in order: the same id again after a reset is the same view. */
  viewIdsOf(runId: string): string[] {
    return [...new Set(this.viewEvents.filter((event) => event.kind === "view:offered" && event.run === runId).map((event) => event.view ?? "?"))];
  }

  /** The views of `runId` that ended since `t` for a reason other than the connection's own loss (every reset ends the phone's views as `lost`, and they are asked for again). */
  endsOf(runId: string, t: number): string[] {
    const ids = new Set(this.viewIdsOf(runId));
    return this.viewEvents.filter((event) => event.t >= t && event.kind === "view_end" && event.reason !== "lost" && ids.has(event.view ?? "")).map((event) => event.reason ?? "?");
  }

  get state(): ReturnType<ChatStore["getSnapshot"]> {
    return this.chat.getSnapshot();
  }

  /** Sends words, as the composer does. The run a chat turn starts is the next one this phone hears of. */
  async say(text: string, where: { readonly thread?: string } = {}): Promise<string> {
    const before = this.runIds.length;
    this.chat.send(text, where);
    return until("the run the message started", () => this.runIds[before], 90_000, 100);
  }

  /** The screen opens task `runId`'s view, as the live screen does: asked for at once, with the screen's known stage, and its layout reported once it has one. */
  watch(runId: string): ViewHandle {
    const views = this.views;
    if (views === undefined) {
      throw new Error("the phone is not linked");
    }
    // `use(runId, kind, shape)`: a build whose `use` takes no shape ignores the third argument, which is the point of asking the same way on both.
    const handle = (views.use as (run: string, kind: "deliberate", shape: { width: number; height: number }) => ViewHandle)(runId, "deliberate", { width: STAGE.width, height: STAGE.height });
    // the stage's own layout callback comes after the screen has mounted
    setTimeout(() => handle.viewport(STAGE.width, STAGE.height), 40);
    return handle;
  }

  /** A tap at (x, y) in the page's CSS pixels, as the takeover screen makes one: the pointer moves there and the left button goes down and up. */
  tap(handle: ViewHandle, x: number, y: number): void {
    handle.send([nekoInput.move(x, y), ...clicked()]);
  }

  /** The person's Hand back, as the app's button does it. Returns whether it did anything. */
  handBack(runId: string): boolean {
    const views = this.views;
    return views === undefined ? false : handBackFromView(this.tasks, views, runId, undefined, false);
  }

  /** Stop, as the person's Stop on the task does. */
  stop(runId: string): void {
    this.chat.stopRun(runId);
  }

  /** The app goes to the background: the live screens let go of their views and the chat's connection is closed (use-chat.ts, use-live.ts). */
  background(handles: readonly ViewHandle[]): void {
    for (const handle of handles) {
      handle.release();
    }
    this.chat.stop();
  }

  /** The app comes back to the front: the chat connects at once. */
  foreground(): void {
    this.chat.start();
  }

  stateOf(runId: string): ViewState | undefined {
    return this.views?.stateOf(runId);
  }

  async waitState(what: string, runId: string, ready: (state: ViewState) => boolean, ms = 20_000): Promise<ViewState> {
    return until(what, () => {
      const state = this.views?.stateOf(runId);
      return state !== undefined && ready(state) ? state : undefined;
    }, ms, 25);
  }

  dispose(): void {
    this.views?.dispose();
    this.chat.stop();
  }
}

export { sleep };
