// The views of browser tasks on this device: one per task, shared by what shows it, asked for while in use and closed after the last lets go;
// control asked for at once or as soon as the view is offered; asked for again when it lapses or goes with the connection, never when its
// task ended; and nothing asked for where views aren't taken.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { chunkWire, encodeDown, linkWire, readChunkWire, readUp, VIEW_LINK_SUBPROTOCOL } from "@sylo/protocol/box/view";
import type { Run, ViewOffer } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { COPY_MAX_CHARS, COPY_WINDOW_MS, type PageCopy } from "./copy-gate.ts";
import { HandsRegistry } from "./hands-registry.ts";
import { BUTTON, nekoInput } from "./input.ts";
import { forgetLastFrames, keepFrameFrom, keepLastFrame, lastFrameOf } from "./last-frames.ts";
import { type Peer, type PeerStream, PICTURE_WAIT_MS, type ViewSocket } from "./neko.ts";
import { hearRun } from "./queue.ts";
import { thisScreen } from "./screen.ts";
import type { SealedViewDevice } from "./sealed.ts";
import { sealedViewDevice } from "./sealed-device.ts";
import { BrowserTasks, waitingForBrowser } from "./tasks.ts";
import {
  BOX_REOPEN_MS,
  BOX_REOPENS,
  BrowserViews,
  DRIVE_EVERY_MS,
  EARLY_VIEW_MS,
  frameShown,
  type KeepSource,
  SIGNED_IN_WITH_VAULT,
  timingReport,
  type ViewChat,
  type ViewDriveReport,
  type ViewEvent,
  type ViewHandle,
  type ViewParts,
  type ViewState,
  type ViewTimingReport,
  WARM_LINGER_MS,
} from "./views.ts";

const offer = (view: string): ViewOffer => ({
  view,
  runId: "run-1",
  session: "s".repeat(43),
  expires: 0,
  ice: [{ urls: ["turns:relay.example.com:443"], username: "u", credential: "c" }],
  iceExpires: 0,
});

class FakeChat implements ViewChat {
  takesViews = true;
  /** The connection speaks `view_late_session`. */
  opensViewEarly = false;
  /** The last welcome said `view_late_session` (kept across a dropped connection), and the view endpoint with the token in hand, if any. */
  lateViewsSaid = false;
  held: { url: string; token: string } | undefined = undefined;
  heldViewEndpoint(): { url: string; token: string } | undefined {
    return this.held;
  }
  readonly calls: string[] = [];
  /** The host each run's last update named (the id of the `hands` grant of the person's own Chrome); none for a cloud box's. */
  readonly hosts = new Map<string, string>();
  online = false;
  readonly #views = new Set<(event: ViewEvent) => void>();
  readonly #changes = new Set<() => void>();
  /** The screen each `view_open` named, in order. */
  readonly screens: (string | undefined)[] = [];
  openView(requestId: string, runId: string, shape?: { readonly width: number; readonly height: number }, screen?: string): void {
    this.screens.push(screen);
    this.calls.push(`open ${requestId} ${runId}${shape === undefined ? "" : ` ${shape.width}x${shape.height}`}`);
  }
  hostOnline(): boolean {
    return this.online;
  }
  hostOf(runId: string): string | undefined {
    return this.hosts.get(runId);
  }
  readonly #stamps = new Map<string, number>();
  runStamp(runId: string): unknown {
    return this.#stamps.get(runId);
  }
  /** The task's own update: its record is replaced, and the chat changes. */
  updated(runId: string): void {
    this.#stamps.set(runId, (this.#stamps.get(runId) ?? 0) + 1);
    this.changed();
  }
  controlView(view: string, take: boolean): void {
    this.calls.push(`control ${view} ${take}`);
  }
  closeView(view: string): void {
    this.calls.push(`close ${view}`);
  }
  onViews(listener: (event: ViewEvent) => void): () => void {
    this.#views.add(listener);
    return () => this.#views.delete(listener);
  }
  subscribe(listener: () => void): () => void {
    this.#changes.add(listener);
    return () => this.#changes.delete(listener);
  }
  async viewEndpoint(): Promise<{ url: string; token: string }> {
    return { url: "wss://edge.example.com/view", token: "token" };
  }
  tell(event: ViewEvent): void {
    for (const listener of this.#views) {
      listener(event);
    }
  }
  changed(): void {
    for (const listener of this.#changes) {
      listener();
    }
  }
}

function setup(sealed?: SealedViewDevice, queued?: (runId: string) => boolean, extra?: Partial<ViewParts>) {
  const chat = new FakeChat();
  let ids = 0;
  const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
  const sockets: ViewSocket[] = [];
  const protocols: string[][] = [];
  const sent: unknown[][] = [];
  const views = new BrowserViews(chat, {
    newId: () => `req-${++ids}`,
    socket: (_url, offered) => {
      const at = sockets.length;
      sent[at] = [];
      protocols[at] = [...(offered ?? [])];
      const socket: ViewSocket = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send: (data) => void sent[at]?.push(data),
        close: () => undefined,
      };
      sockets.push(socket);
      return socket;
    },
    peer: () => ({}) as Peer,
    ...(sealed === undefined ? {} : { sealed }),
    ...(queued === undefined ? {} : { queued }),
    ...extra,
    later: (ms, run) => {
      const timer = { ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const fire = () => {
    for (const timer of timers.splice(0)) {
      if (!timer.cancelled) {
        timer.run();
      }
    }
  };
  return { chat, views, timers, sockets, protocols, sent, fire };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// What the screen derives its dimming from; the words and the touch rule over it are tested in features/chat/browser/live/waiting.test.ts
function undimmed(state: ViewState): void {
  expect(state.reconnecting).toBeUndefined();
  expect(state.away).not.toBe(true);
  expect(state.stale).not.toBe(true);
}

describe("the views of browser tasks", () => {
  it("asks once for a task's view however many screens show it, reaches its stream when offered, and closes it after the last lets go", async () => {
    const t = setup();
    const card = t.views.use("run-1");
    const full = t.views.use("run-1");
    expect(t.chat.calls).toEqual(["open req-1 run-1"]);
    expect(card.getState().phase).toBe("opening");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(full.getState().phase).toBe("connecting");
    expect(t.sockets).toHaveLength(1);
    card.release();
    full.release();
    full.release();
    expect(t.chat.calls).toEqual(["open req-1 run-1"]);
    // A screen that comes back within the moment keeps the same view.
    const again = t.views.use("run-1");
    t.fire();
    expect(t.chat.calls).toEqual(["open req-1 run-1"]);
    again.release();
    t.fire();
    expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
  });

  describe("a view kept warm after the full view is left", () => {
    /** The app in front of a screen that lists tasks, or not; `change` tells the views it moved. */
    function warmth() {
      const state = { on: true };
      const listeners = new Set<() => void>();
      return {
        state,
        parts: {
          warm: () => state.on,
          warmChanged: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        } satisfies Partial<ViewParts>,
        change: (on: boolean) => {
          state.on = on;
          for (const listener of [...listeners]) {
            listener();
          }
        },
      };
    }
    async function opened(t: ReturnType<typeof setup>) {
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      return handle;
    }
    /** The lingers still running (the 400 ms promotion timer is another matter). */
    const live = (t: ReturnType<typeof setup>) => t.timers.filter((timer) => !timer.cancelled && timer.ms >= 8000);

    it("keeps the view past the short linger while the app is in front of a task screen, and a return in that time reuses it", async () => {
      const w = warmth();
      const t = setup(undefined, undefined, w.parts);
      const handle = await opened(t);
      handle.release();
      expect(live(t).map((timer) => timer.ms)).toEqual([8000]);
      t.fire();
      // the short linger passed: not closed, a longer one runs for the rest of the 30 s
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      expect(live(t).map((timer) => timer.ms)).toEqual([WARM_LINGER_MS - 8000]);
      const again = t.views.use("run-1");
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      expect(live(t)).toHaveLength(0);
      expect(again.getState().phase).not.toBe("opening");
      again.release();
      t.fire();
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
    });

    it("closes after the 30 s when nobody came back", async () => {
      const w = warmth();
      const t = setup(undefined, undefined, w.parts);
      (await opened(t)).release();
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
    });

    it("closes after the short linger, as before, when no task screen shows or the app is behind", async () => {
      const w = warmth();
      w.state.on = false;
      const t = setup(undefined, undefined, w.parts);
      (await opened(t)).release();
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
      // nothing wired at all keeps the old rule
      const bare = setup();
      (await opened(bare)).release();
      bare.fire();
      expect(bare.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
    });

    it("closes soon after the app goes to the background or the last task screen goes away while it is kept on", async () => {
      const w = warmth();
      const t = setup(undefined, undefined, w.parts);
      (await opened(t)).release();
      // (inside the short linger the timer alone decides: a change then is looked at again after the grace, which finds warm back)
      w.change(false);
      w.change(true);
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      // kept on past the short linger, and warm stops holding: closed after the grace, not at once
      w.change(false);
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      // only the grace runs, not the 30 s: the view is closed by the change
      t.timers.find((timer) => !timer.cancelled && timer.ms === 1000)?.run();
      expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
      expect(live(t)).toHaveLength(0);
    });

    it("keeps the view for the screen that opens it, though the screen that listed the task lets go a moment before", async () => {
      const w = warmth();
      const t = setup(undefined, undefined, w.parts);
      (await opened(t)).release();
      t.fire();
      // a tap on a tile: the list blurs (warm stops), then the full view uses the same view
      w.change(false);
      const again = t.views.use("run-1");
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      expect(again.getState().phase).not.toBe("opening");
      // and gone with the full view once warm is off: the short linger only
      again.release();
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
    });

    it("never keeps a view of the person's own Chrome warm: it closes after the short linger", async () => {
      const w = warmth();
      const t = setup(undefined, undefined, w.parts);
      const handle = await opened(t);
      // the run is on a host (the person's own Chrome)
      t.chat.hosts.set("run-1", "grant-1");
      handle.release();
      expect(live(t).map((timer) => timer.ms)).toEqual([8000]);
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
      expect(live(t)).toHaveLength(0);
    });

    it("never keeps a view warm that the full view's press only warmed", async () => {
      const w = warmth();
      const t = setup(undefined, undefined, w.parts);
      t.views.warm("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      t.fire();
      expect(t.chat.calls.at(-1)).toBe("close view-1");
    });
  });

  it("asks for control as soon as the view is offered when the person took it first, and at once on an open view", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    handle.take();
    expect(handle.getState().wantsControl).toBe(true);
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(t.chat.calls).toEqual(["open req-1 run-1", "control view-1 true"]);
    handle.giveBack();
    handle.take();
    expect(t.chat.calls.slice(-2)).toEqual(["control view-1 false", "control view-1 true"]);
  });

  it("hands the browser back through a new view when the one that held it is gone, and never takes it from another device", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    handle.take();
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
    handle.giveBack();
    handle.release();
    t.fire();
    expect(t.chat.calls.at(-1)).toBe("open req-2 run-1");
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-2") });
    await settle();
    expect(t.chat.calls.slice(-3)).toEqual(["control view-2 true", "control view-2 false", "close view-2"]);

    // A device that never took the browser hands nothing back, so it takes nothing from the one that holds it.
    const other = setup();
    const watching = other.views.use("run-1");
    other.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    other.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
    watching.giveBack();
    expect(other.chat.calls).toEqual(["open req-1 run-1"]);
  });

  it("hands a hold back through its open view when the person presses Hand back on a hold this view never took, and not otherwise", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(handle.getState().wantsControl).toBe(false);
    handle.giveBack(true);
    expect(t.chat.calls.at(-1)).toBe("control view-1 false");
    expect(handle.getState().wantsControl).toBe(false);
  });

  it("hands back through a new view without taking first when the press is on a hold this device never took, and takes first when it did", async () => {
    // Pressed with no view open: the new view only hands back, so the browser is not moved off whichever of the person's devices drives it.
    const t = setup();
    const handle = t.views.use("run-1");
    handle.giveBack(true);
    handle.release();
    t.fire();
    expect(t.chat.calls.at(-1)).toBe("open req-1 run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(t.chat.calls.filter((call) => call.startsWith("control"))).toEqual(["control view-1 false"]);

    // The device that took it, its view gone, still takes first (rule 343).
    const mine = setup();
    const took = mine.views.use("run-1");
    took.take();
    took.giveBack(true);
    took.release();
    mine.fire();
    mine.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(mine.chat.calls.filter((call) => call.startsWith("control"))).toEqual(["control view-1 true", "control view-1 false"]);
  });

  it("tells a view that another of the person's views holds control, and clears it when the view ends", async () => {
    const chat = new FakeChat();
    const socket: ViewSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
    const views = new BrowserViews(chat, {
      newId: () => "req-1",
      socket: () => socket,
      peer: () => ({ connectionState: "new", remoteDescription: null, localDescription: null, close: () => undefined }) as unknown as Peer,
      later: () => () => undefined,
    });
    const watching = views.use("run-1");
    chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
    say("system/init", { session_id: "me", control_host: { has_host: false } });
    expect(watching.getState().heldElsewhere).toBeFalsy();
    say("control/host", { has_host: true, host_id: "the-phone" });
    expect(watching.getState()).toMatchObject({ holdsControl: false, heldElsewhere: true });
    say("control/host", { has_host: false });
    expect(watching.getState()).toMatchObject({ holdsControl: false, heldElsewhere: false });
    say("control/host", { has_host: true, host_id: "the-phone" });
    chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
    expect(watching.getState()).toMatchObject({ holdsControl: false, heldElsewhere: false });
  });

  describe("control that moved to another screen (a window view displaces the holder)", () => {
    async function watched() {
      const chat = new FakeChat();
      const socket: ViewSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
      const views = new BrowserViews(chat, {
        newId: () => "req-1",
        socket: () => socket,
        peer: () => ({ connectionState: "new", remoteDescription: null, localDescription: null, close: () => undefined }) as unknown as Peer,
        later: () => () => undefined,
      });
      const card = views.use("run-1");
      chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
      say("system/init", { session_id: "me", control_host: { has_host: false } });
      return { card, say, chat };
    }

    it("says so when this view held control and another session now does, and offers Take control again", async () => {
      const t = await watched();
      t.card.take();
      t.say("control/host", { has_host: true, host_id: "me" });
      expect(t.card.getState()).toMatchObject({ holdsControl: true, wantsControl: true });
      expect(t.card.getState().movedAway).toBeUndefined();
      t.say("control/host", { has_host: true, host_id: "the-other-screen" });
      // not driving any more (the press on Take control is let go of), told, and nothing is handed back from here
      expect(t.card.getState()).toMatchObject({ holdsControl: false, wantsControl: false, heldElsewhere: true, movedAway: true });
      expect(t.chat.calls.filter((call) => call.startsWith("control"))).toEqual(["control view-1 true"]);
    });

    it("says nothing when another session holds control and this view never did", async () => {
      const t = await watched();
      t.say("control/host", { has_host: true, host_id: "the-other-screen" });
      expect(t.card.getState()).toMatchObject({ holdsControl: false, heldElsewhere: true });
      expect(t.card.getState().movedAway).toBeUndefined();
      // a press that has not been granted yet is no hold to lose
      t.card.take();
      t.say("control/host", { has_host: true, host_id: "a-third-screen" });
      expect(t.card.getState().movedAway).toBeUndefined();
    });

    it("keeps the note while the other screens trade control, and drops it when this view takes control again", async () => {
      const t = await watched();
      t.card.take();
      t.say("control/host", { has_host: true, host_id: "me" });
      t.say("control/host", { has_host: true, host_id: "the-other-screen" });
      t.say("control/host", { has_host: true, host_id: "a-third-screen" });
      expect(t.card.getState().movedAway).toBe(true);
      t.card.take();
      t.say("control/host", { has_host: true, host_id: "me" });
      expect(t.card.getState()).toMatchObject({ holdsControl: true, heldElsewhere: false });
      expect(t.card.getState().movedAway).toBeUndefined();
    });

    it("drops the note when nobody holds control any more, and when the view ends", async () => {
      const t = await watched();
      t.card.take();
      t.say("control/host", { has_host: true, host_id: "me" });
      t.say("control/host", { has_host: true, host_id: "the-other-screen" });
      t.say("control/host", { has_host: false });
      expect(t.card.getState().movedAway).toBeUndefined();
      t.card.take();
      t.say("control/host", { has_host: true, host_id: "me" });
      t.say("control/host", { has_host: true, host_id: "the-other-screen" });
      expect(t.card.getState().movedAway).toBe(true);
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      expect(t.card.getState().movedAway).toBeUndefined();
    });
  });

  it("settles while the cloud's box takes the shape asked of it, so no tap lands on the frame that is about to change", async () => {
    const chat = new FakeChat();
    const sent: { event: string; payload?: unknown }[] = [];
    const socket: ViewSocket = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (data) => sent.push(JSON.parse(data)),
      close: () => undefined,
    };
    const timers: (() => void)[] = [];
    const peer = {
      connectionState: "new",
      remoteDescription: null as unknown,
      localDescription: null,
      setRemoteDescription: async () => undefined,
      createAnswer: async () => ({ type: "answer", sdp: "a" }),
      setLocalDescription: async () => undefined,
      addIceCandidate: async () => undefined,
      getStats: async () => new Map<string, unknown>([["in", { type: "inbound-rtp", kind: "video", framesDecoded: 3, frameWidth: 768, frameHeight: 1536 }]]),
      close: () => undefined,
      onconnectionstatechange: null as (() => void) | null,
    };
    const views = new BrowserViews(chat, {
      newId: () => "req-1",
      socket: () => socket,
      peer: () => peer as unknown as Peer,
      later: (_ms, run) => {
        timers.push(run);
        return () => undefined;
      },
    });
    const handle = views.use("run-1");
    chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
    say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1920, height: 1200 } });
    say("signal/provide", { sdp: "o" });
    await settle();
    peer.connectionState = "connected";
    peer.onconnectionstatechange?.();
    handle.viewport(390, 760);
    expect(sent.some((m) => m.event === "sylo/viewport")).toBe(false);
    say("control/host", { has_host: true, host_id: "me" });
    expect(sent.at(-1)).toEqual({ event: "sylo/viewport", payload: { width: 390, height: 760 } });
    expect(handle.getState()).toMatchObject({ holdsControl: true, settling: true });
    say("screen/updated", { width: 768, height: 1536 });
    await settle();
    for (const run of timers) {
      run();
    }
    await settle();
    expect(handle.getState()).toMatchObject({ holdsControl: true, settling: false, screen: { width: 768, height: 1536 } });
  });

  it("settles from the press on Take control when a view is open, before the hold is here", async () => {
    const chat = new FakeChat();
    const socket: ViewSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
    const views = new BrowserViews(chat, { newId: () => "req-1", socket: () => socket, peer: () => ({}) as Peer, later: () => () => undefined });
    const handle = views.use("run-1");
    chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
    say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1920, height: 1200 } });
    handle.viewport(390, 760);
    expect(handle.getState().settling).not.toBe(true);
    handle.take();
    expect(handle.getState()).toMatchObject({ wantsControl: true, holdsControl: false, settling: true });
    handle.giveBack();
    expect(handle.getState().settling).not.toBe(true);
  });

  it("settles from the press on Take control when no view was open, and for a hold that comes in neko's first hello", async () => {
    const chat = new FakeChat();
    const sent: { event: string; payload?: unknown }[] = [];
    const socket: ViewSocket = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (data) => sent.push(JSON.parse(data)),
      close: () => undefined,
    };
    const timers: { ms: number; run: () => void }[] = [];
    const views = new BrowserViews(chat, {
      newId: () => "req-1",
      socket: () => socket,
      peer: () => ({}) as Peer,
      later: (ms, run) => {
        timers.push({ ms, run });
        return () => undefined;
      },
    });
    const handle = views.use("run-1");
    handle.viewport(390, 760);
    handle.take();
    chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    // the stream is made for a press: it is settling before neko has said anything, and the stage reads this alone
    expect(handle.getState()).toMatchObject({ wantsControl: true, holdsControl: false, settling: true });
    const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
    say("system/init", { session_id: "me", control_host: { has_host: true, host_id: "me" }, screen_size: { width: 1920, height: 1200 } });
    expect(sent.filter((m) => m.event === "sylo/viewport")).toEqual([{ event: "sylo/viewport", payload: { width: 390, height: 760 } }]);
    expect(handle.getState()).toMatchObject({ holdsControl: true, settling: true });
    // the box says nothing of the shape: the silence ends the wait, there is no picture to hold back for ever
    timers.find((t) => t.ms === 1000)?.run();
    expect(handle.getState()).toMatchObject({ holdsControl: true, settling: false });
  });

  it("closes an offer no screen wants any more at once", async () => {
    const t = setup();
    t.views.use("run-1").release();
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
    expect(t.sockets).toEqual([]);
  });

  it("asks again for a view that lapsed or went with the connection while it is shown, never for one whose task ended", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
    expect(handle.getState().phase).toBe("ended");
    t.fire();
    expect(t.chat.calls.at(-1)).toBe("open req-2 run-1");
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-2") });
    await settle();
    t.chat.tell({ kind: "view_end", view: "view-2", reason: "ended" });
    t.fire();
    expect(t.chat.calls.at(-1)).toBe("open req-2 run-1");
    expect(handle.getState().phase).toBe("ended");
  });

  it("gives up on a view whose stream never comes through after its five tries, and says it ended, rather than connecting for ever", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    let asked = 0;
    for (let round = 1; round <= 12 && t.chat.calls.includes(`open req-${round} run-1`); round += 1) {
      asked = round;
      t.chat.tell({ kind: "view", requestId: `req-${round}`, outcome: "offered", offer: offer(`view-${round}`) });
      await settle();
      // the relay is down: the stream's socket closes before anything plays, and every new view's does the same
      t.sockets.at(-1)?.onclose?.({ code: 1006 });
      t.fire();
    }
    expect(asked).toBe(6);
    expect(handle.getState().phase).toBe("ended");
  });

  it("gives a view whose stream played its tries back, so one that drops after a while is asked for again", async () => {
    const peers: Peer[] = [];
    const chat = new FakeChat();
    let ids = 0;
    const timers: (() => void)[] = [];
    const sockets: ViewSocket[] = [];
    const views = new BrowserViews(chat, {
      newId: () => `req-${++ids}`,
      socket: () => {
        const socket: ViewSocket = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: () => undefined,
          close: () => undefined,
        };
        sockets.push(socket);
        return socket;
      },
      peer: () => {
        const peer = {
          connectionState: "new",
          remoteDescription: null,
          localDescription: null,
          ontrack: null,
          ondatachannel: null,
          onicecandidate: null,
          onconnectionstatechange: null,
          setRemoteDescription: async () => undefined,
          createAnswer: async () => ({ type: "answer", sdp: "answer-sdp" }),
          setLocalDescription: async () => undefined,
          addIceCandidate: async () => undefined,
          getStats: async () => new Map(),
          close: () => undefined,
        } as Peer;
        peers.push(peer);
        return peer;
      },
      later: (_ms, run) => {
        timers.push(run);
        return () => undefined;
      },
    });
    const handle = views.use("run-1");
    const fire = () => {
      for (const run of timers.splice(0)) {
        run();
      }
    };
    const fail = async (round: number) => {
      chat.tell({ kind: "view", requestId: `req-${round}`, outcome: "offered", offer: offer(`view-${round}`) });
      await settle();
      sockets.at(-1)?.onclose?.({ code: 1006 });
      fire();
    };
    for (let round = 1; round <= 4; round += 1) {
      await fail(round);
    }
    // the fifth view plays: the relay is back
    chat.tell({ kind: "view", requestId: "req-5", outcome: "offered", offer: offer("view-5") });
    await settle();
    const socket = sockets.at(-1);
    const say = (event: string, payload?: unknown) => socket?.onmessage?.({ data: JSON.stringify({ event, payload }) });
    say("system/init", { session_id: "me", control_host: { has_host: false } });
    say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const peer = peers.at(-1) as Peer & { connectionState: string };
    peer.connectionState = "connected";
    peer.onconnectionstatechange?.({});
    expect(handle.getState().phase).toBe("live");
    // long after, it drops, and the relay with it for a while: it is asked for again, five times
    socket?.onclose?.({ code: 1006 });
    fire();
    for (let round = 6; round <= 9; round += 1) {
      await fail(round);
    }
    expect(chat.calls.filter((call) => call.startsWith("open ")).length).toBe(10);
  });

  it("asks again while the box is starting, but not for a task that is gone", () => {
    const t = setup();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
    expect(handle.getState()).toMatchObject({ phase: "refused", code: "unavailable", retrying: true });
    t.fire();
    expect(t.chat.calls.at(-1)).toBe("open req-2 run-1");
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "not_found" });
    t.fire();
    expect(t.chat.calls.at(-1)).toBe("open req-2 run-1");
    expect(handle.getState()).toMatchObject({ phase: "refused", code: "not_found", retrying: false });
  });

  it("says it is asking again only until the asks run out", () => {
    const t = setup();
    const handle = t.views.use("run-1");
    for (let round = 1; round <= BOX_REOPENS + 1; round += 1) {
      t.chat.tell({ kind: "view", requestId: `req-${round}`, outcome: "refused", code: "unavailable" });
      expect(handle.getState().retrying, `refusal ${round}`).toBe(round <= BOX_REOPENS);
      t.fire();
    }
  });

  it("asks for a starting box every second, so it is asked within a second of being ready, and for as long as a cold start takes", () => {
    const t = setup();
    t.views.use("run-1");
    const delays: number[] = [];
    for (let round = 1; round <= 12; round += 1) {
      t.chat.tell({ kind: "view", requestId: `req-${round}`, outcome: "refused", code: "unavailable" });
      delays.push(...t.timers.filter((timer) => !timer.cancelled).map((timer) => timer.ms));
      t.fire();
    }
    expect(delays).toEqual(Array(12).fill(BOX_REOPEN_MS));
  });

  it("keeps asking for the person's own Chrome while a screen shows the view, spaced out to the cap: a count says nothing of when it will answer", () => {
    const t = setup();
    t.chat.hosts.set("run-1", "grant-1");
    t.views.use("run-1");
    const delays: number[] = [];
    for (let round = 1; round <= 6; round += 1) {
      t.chat.tell({ kind: "view", requestId: `req-${round}`, outcome: "refused", code: "unavailable" });
      delays.push(...t.timers.filter((timer) => !timer.cancelled).map((timer) => timer.ms));
      t.fire();
    }
    expect(delays).toEqual([2000, 4000, 6000, 8000, 10000, 10000]);
  });

  // a task queued for a browser is turned down as unavailable until its turn comes, which can be longer than the asks last
  function exhausted() {
    const t = setup();
    const handle = t.views.use("run-1");
    for (let round = 1; round <= BOX_REOPENS + 1; round += 1) {
      t.chat.tell({ kind: "view", requestId: `req-${round}`, outcome: "refused", code: "unavailable" });
      t.fire();
    }
    expect(handle.getState()).toMatchObject({ phase: "refused", code: "unavailable", retrying: false });
    expect(t.chat.calls.filter((call) => call.startsWith("open ")).length).toBe(BOX_REOPENS + 1);
    return { t, handle };
  }

  it("asks again, from the start, once the screen says the queued task has its browser, whatever its asks came to", () => {
    const { t, handle } = exhausted();
    handle.retry();
    expect(t.chat.calls.at(-1)).toBe(`open req-${BOX_REOPENS + 2} run-1`);
    t.chat.tell({ kind: "view", requestId: `req-${BOX_REOPENS + 2}`, outcome: "refused", code: "unavailable" });
    expect(handle.getState()).toMatchObject({ phase: "refused", retrying: true });
    t.fire();
    expect(t.chat.calls.at(-1)).toBe(`open req-${BOX_REOPENS + 3} run-1`);
  });

  it("asks again for a queued task's view when a screen comes after the asks ran out (the detail's Watch opens the full view)", () => {
    const { t } = exhausted();
    const watching = t.views.use("run-1");
    expect(t.chat.calls.at(-1)).toBe(`open req-${BOX_REOPENS + 2} run-1`);
    t.chat.tell({ kind: "view", requestId: `req-${BOX_REOPENS + 2}`, outcome: "offered", offer: offer("view-1") });
    expect(watching.getState().phase).toBe("connecting");
  });

  // the bug this guards: Take control pressed on a queued task was kept through the refusals and sent the moment the task got its browser, which held the
  // task before it had opened a page, so it never began
  it("keeps a take asked for while the view is turned down, and sends it the moment the view comes", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
    handle.take();
    expect(handle.getState().wantsControl).toBe(true);
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(t.chat.calls.at(-1)).toBe("control view-1 true");
  });

  it("takes nothing of a task that waits for a browser, however it is asked, until it has one", async () => {
    let waiting = true;
    const t = setup(undefined, () => waiting);
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
    handle.take();
    handle.take();
    expect(handle.getState().wantsControl).toBe(false);
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(t.chat.calls.filter((call) => call.startsWith("control"))).toEqual([]);
    waiting = false;
    handle.take();
    expect(t.chat.calls.at(-1)).toBe("control view-1 true");
    expect(handle.getState().wantsControl).toBe(true);
  });

  it("drops a take that waits for the view when the task goes back to waiting for a browser, so it is not sent when the view comes", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
    handle.take();
    handle.cancelTake();
    expect(handle.getState().wantsControl).toBe(false);
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(t.chat.calls.filter((call) => call.startsWith("control"))).toEqual([]);
    expect(handle.getState().phase).toBe("connecting");
  });

  it("drops nothing of a browser the person already holds, and nothing when no take was asked for", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    handle.cancelTake();
    expect(handle.getState().wantsControl).toBe(false);
    handle.take();
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    handle.cancelTake();
    expect(t.chat.calls.filter((call) => call.startsWith("control"))).toEqual(["control view-1 true"]);
  });

  it("leaves a refusal that is not the box being early alone, and a view that is not refused", () => {
    const t = setup();
    const handle = t.views.use("run-1");
    handle.retry();
    expect(t.chat.calls.filter((call) => call.startsWith("open ")).length).toBe(1);
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "not_found" });
    handle.retry();
    t.views.use("run-1");
    expect(t.chat.calls.filter((call) => call.startsWith("open ")).length).toBe(1);
  });

  it("says a view that was lost is being asked for again until its asks run out, and not once its task is over", async () => {
    const t = setup();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
    expect(handle.getState()).toMatchObject({ phase: "ended", retrying: true });
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-2") });
    await settle();
    t.chat.tell({ kind: "view_end", view: "view-2", reason: "ended" });
    expect(handle.getState()).toMatchObject({ phase: "ended", retrying: false });
  });

  it("asks for nothing where views aren't taken, and asks once a connection that takes them is back", () => {
    const t = setup();
    t.chat.takesViews = false;
    const handle = t.views.use("run-1");
    expect(handle.getState().phase).toBe("unsupported");
    expect(t.chat.calls).toEqual([]);
    t.chat.takesViews = true;
    t.chat.changed();
    expect(t.chat.calls).toEqual(["open req-1 run-1"]);
  });

  it("asks again when the connection that says where views are served is not there for an offer, not ending on the screen's \"isn't available\"", async () => {
    const t = setup();
    const asked: string[] = [];
    t.chat.viewEndpoint = async () => {
      asked.push("endpoint");
      // the first ask finds no connection to say where views are served; the next does
      if (asked.length === 1) {
        throw new Error("offline");
      }
      return { url: "wss://edge.example.com/view", token: "token" };
    };
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(handle.getState()).toMatchObject({ phase: "ended", retrying: true });
    t.fire();
    expect(t.chat.calls.filter((call) => call.startsWith("open"))).toEqual(["open req-1 run-1", "open req-2 run-1"]);
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-2") });
    await settle();
    expect(handle.getState()).toMatchObject({ phase: "connecting", retrying: true });
  });

  it("lets go of every view when the chat goes", async () => {
    const t = setup();
    t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    t.views.dispose();
    expect(t.chat.calls.at(-1)).toBe("close view-1");
    t.chat.tell({ kind: "view", requestId: "req-9", outcome: "offered", offer: offer("view-9") });
    expect(t.chat.calls.at(-1)).toBe("close view-1");
  });

  it("tells a phone's screens when the stream's first frame was decoded, and waits again for a new peer's stream", async () => {
    const chat = new FakeChat();
    const socket: ViewSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
    const peers: Peer[] = [];
    const timers: (() => void)[] = [];
    let decoded = 0;
    const views = new BrowserViews(chat, {
      newId: () => "req-1",
      socket: () => socket,
      peer: () => {
        const peer = {
          connectionState: "new",
          remoteDescription: null,
          localDescription: null,
          ontrack: null,
          ondatachannel: null,
          onicecandidate: null,
          onconnectionstatechange: null,
          setRemoteDescription: async () => undefined,
          createAnswer: async () => ({ type: "answer", sdp: "answer-sdp" }),
          setLocalDescription: async () => undefined,
          addIceCandidate: async () => undefined,
          getStats: async () => new Map([["in", { type: "inbound-rtp", kind: "video", framesDecoded: decoded }]]),
          close: () => undefined,
        } as Peer;
        peers.push(peer);
        return peer;
      },
      framesFromStats: true,
      later: (_ms, run) => {
        timers.push(run);
        return () => undefined;
      },
    });
    const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
    const card = views.use("run-1");
    chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    say("system/init", { session_id: "me", control_host: { has_host: false } });
    say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const first: PeerStream = {};
    peers[0]?.ontrack?.({ track: { kind: "video" }, streams: [first] });
    await settle();
    expect(card.getState()).toMatchObject({ stream: first, firstFrame: false });
    decoded = 1;
    timers.shift()?.();
    await settle();
    expect(card.getState()).toMatchObject({ stream: first, firstFrame: true });
    // neko offers again: the new peer's stream waits for its own first frame.
    say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const second: PeerStream = {};
    peers[1]?.ontrack?.({ track: { kind: "video" }, streams: [second] });
    expect(card.getState()).toMatchObject({ stream: second, firstFrame: false });
  });

  it("asks to keep the phone's last frame of a stream that had drawn as it is let go, and of none that never did", async () => {
    // one view up to its stream; `draws`: the stream decoded a frame. Returns what was asked to be kept once the view is let go of (the grace's end).
    const keptWhenLetGo = async (draws: boolean): Promise<[string, string][]> => {
      const chat = new FakeChat();
      const socket: ViewSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
      const peers: Peer[] = [];
      const timers: (() => void)[] = [];
      const kept: [string, string][] = [];
      const views = new BrowserViews(chat, {
        newId: () => "req-1",
        socket: () => socket,
        peer: () => {
          const peer = {
            connectionState: "new",
            remoteDescription: null,
            localDescription: null,
            ontrack: null,
            ondatachannel: null,
            onicecandidate: null,
            onconnectionstatechange: null,
            setRemoteDescription: async () => undefined,
            createAnswer: async () => ({ type: "answer", sdp: "answer-sdp" }),
            setLocalDescription: async () => undefined,
            addIceCandidate: async () => undefined,
            getStats: async () => new Map([["in", { type: "inbound-rtp", kind: "video", framesDecoded: draws ? 1 : 0 }]]),
            close: () => undefined,
          } as Peer;
          peers.push(peer);
          return peer;
        },
        framesFromStats: true,
        later: (_ms, run) => {
          timers.push(run);
          return () => undefined;
        },
        keepFrame: (runId, source) => void kept.push([runId, "stream" in source ? source.stream : ""]),
      });
      const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
      const handle = views.use("run-1");
      chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      say("system/init", { session_id: "me", control_host: { has_host: false } });
      say("signal/provide", { sdp: "offer-sdp" });
      await settle();
      // biome-ignore lint/style/useNamingConvention: react-native-webrtc's own method.
      peers[0]?.ontrack?.({ track: { kind: "video" }, streams: [{ toURL: () => "stream-1" }] });
      await settle();
      timers.shift()?.();
      await settle();
      expect(handle.getState().firstFrame).toBe(draws);
      expect(kept).toEqual([]);
      views.closeAll();
      return kept;
    };
    expect(await keptWhenLetGo(true)).toEqual([["run-1", "stream-1"]]);
    expect(await keptWhenLetGo(false)).toEqual([]);
  });

  it("watches a run by the host the server's run update names: sealed to the grant this device made, never unsealed, and the cloud's own as before", async () => {
    // The real wiring: a registry holding the grants this device made, and the device's side of a sealed view over it.
    const registry = new HandsRegistry(memoryStore(), "hands", () => 1000);
    await registry.record({ id: new TextEncoder().encode("grant-1"), label: "Bison", browser: new Uint8Array(65).fill(4), exp: 9000 });
    const grant = encodeBase64url(new TextEncoder().encode("grant-1"));
    const crypto = {
      beginView: () => ({
        ok: true,
        browser: new Uint8Array(32),
        pk: new Uint8Array(32),
        sealedView: { offered: () => ({ ok: true }), drop: () => undefined },
      }),
    };
    const keyholder = { background: () => ({ ok: true, signed: new Uint8Array(8) }) };
    const device = sealedViewDevice({
      crypto: crypto as never,
      keyholder: keyholder as never,
      account: new Uint8Array(32),
      computer: (host) => registry.computerFor(host),
      forget: (host) => void registry.remove(host),
    });
    const watch = async (run: string, host: string | undefined, over: Partial<ViewOffer>) => {
      const t = setup(device);
      if (host !== undefined) {
        t.chat.hosts.set(run, host);
      }
      const card = t.views.use(run);
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), runId: run, ...over } });
      await settle();
      return { card: card.getState(), t };
    };
    // A run in the person's own Chrome (its host is the grant's id) offered a neko stream with relay servers: refused, nothing connected.
    const downgraded = await watch("run-1", grant, {});
    expect(downgraded.card).toMatchObject({ phase: "refused", code: "unsupported" });
    expect(downgraded.t.sockets).toHaveLength(0);
    expect(downgraded.t.chat.calls).toContain("close view-1");
    // Offered sealed, it connects, and the stage is told whose Chrome it is from the grant.
    const mine = await watch("run-1", grant, { ice: [], sealed: true });
    expect(mine.card).toMatchObject({ phase: "connecting", sealedTo: "Bison" });
    // Taking the browser before the view has drawn a picture asks the edge for nothing: the extension gives it only on the device's sealed `take`.
    mine.t.views.use("run-1").take();
    expect(mine.t.chat.calls.some((call) => call.startsWith("control"))).toBe(false);
    // A host that is none of this device's grants (the cloud's word for a Chrome it does not know) is neither sealed nor unsealed here.
    const unknown = await watch("run-3", "grant-unknown", {});
    expect(unknown.card).toMatchObject({ phase: "refused", code: "unsupported" });
    expect((await watch("run-3", "grant-unknown", { ice: [], sealed: true })).card).toMatchObject({ phase: "refused", code: "unsupported" });
    // A run with no host is a cloud box's, with the one grant this device holds: its neko stream goes on to connect, labelled no Chrome's.
    const cloud = await watch("run-2", undefined, {});
    expect(cloud.card.phase).toBe("connecting");
    expect(cloud.card.sealedTo).toBeUndefined();
    // And a sealed offer for it is refused: there is no key to seal to.
    expect((await watch("run-2", undefined, { ice: [], sealed: true })).card).toMatchObject({ phase: "refused", code: "unsupported" });
    // A computer the person ended (here or on another device) is no longer one a view is offered to, though its grant has not yet expired.
    device.forget(grant);
    await settle();
    expect((await watch("run-1", grant, { ice: [], sealed: true })).card).toMatchObject({ phase: "refused", code: "unsupported" });
  });

  it("watches a run in a Chrome another device paired when the offer carries that Chrome's grant and this device verifies it, and refuses it otherwise", async () => {
    const id = new TextEncoder().encode("grant-1");
    const grant = encodeBase64url(id);
    const crypto = {
      beginView: () => ({
        ok: true,
        browser: new Uint8Array(32),
        pk: new Uint8Array(32),
        sealedView: { offered: () => ({ ok: true }), drop: () => undefined },
      }),
    };
    const keyholder = { background: () => ({ ok: true, signed: new Uint8Array(8) }) };
    const signed = new Uint8Array([1, 2, 3]);
    // This device made no grant of its own: the registry is empty, so only the offer's grant can name the computer.
    const device = sealedViewDevice({
      crypto: crypto as never,
      keyholder: keyholder as never,
      account: new Uint8Array(32),
      computer: () => undefined,
      forget: () => undefined,
      verifyHands: (bytes) =>
        bytes.length === 3 && bytes[0] === 1
          ? ({ ok: true, kind: "hands", id, browser: new Uint8Array(65).fill(4), label: "Work Mac", exp: Date.now() + 3_600_000 } as never)
          : { ok: false, code: "unknown_key" },
    });
    const watch = async (host: string, over: Partial<ViewOffer>) => {
      const t = setup(device);
      t.chat.hosts.set("run-1", host);
      const card = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), runId: "run-1", ice: [], sealed: true, ...over } });
      await settle();
      return { card: card.getState(), t };
    };
    expect((await watch(grant, { hands: encodeBase64url(signed) })).card).toMatchObject({ phase: "connecting", sealedTo: "Work Mac" });
    // No grant in the offer, a grant that does not verify, or one for another host than the run's: the view is refused, with nothing connected.
    for (const refused of [
      await watch(grant, {}),
      await watch(grant, { hands: encodeBase64url(new Uint8Array([9, 9, 9])) }),
      await watch("grant-2", { hands: encodeBase64url(signed) }),
    ]) {
      expect(refused.card).toMatchObject({ phase: "refused", code: "unsupported" });
      expect(refused.t.sockets).toHaveLength(0);
    }
  });

  it("waits for a browser's check of the offer's grant before it decides, then watches the Chrome that check vouched for, and never says it is unsupported for one it vouched for", async () => {
    let vouched = 0;
    const device: SealedViewDevice = {
      // a browser's web login reads the account's chain before it can say: the answer comes later than the offer
      accept: async (_host, hands) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        vouched = hands === undefined ? 0 : 1;
      },
      computer: () => (vouched === 1 ? { label: "Work Mac", browser: new Uint8Array(65).fill(4) } : undefined),
      forget: () => undefined,
      begin: async () => ({ sealed: { offered: () => ({ ok: true }), drop: () => undefined } as never, offer: new Uint8Array(8) }),
    };
    const watch = async (over: Partial<ViewOffer>) => {
      vouched = 0;
      const t = setup(device);
      t.chat.hosts.set("run-1", "grant-1");
      const card = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), runId: "run-1", ice: [], sealed: true, ...over } });
      await new Promise((resolve) => setTimeout(resolve, 30));
      return card.getState();
    };
    expect(await watch({ hands: encodeBase64url(new Uint8Array([1, 2, 3])) })).toMatchObject({ phase: "connecting", sealedTo: "Work Mac" });
    // no grant to check: refused as one for a host that is none of this browser's
    expect(await watch({})).toMatchObject({ phase: "refused", code: "unsupported" });
  });

  it("shows the reason the edge gave when it turns a browser's view of the person's own Chrome down, and guesses nothing from its own grant", async () => {
    const refusedWith = async (reason?: "fill" | "no_view") => {
      const t = setup();
      t.chat.hosts.set("run-1", "grant-1");
      const card = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "device_required", ...(reason === undefined ? {} : { reason }) });
      await settle();
      return card.getState();
    };
    // a sign-in from the Vault was typed into the page: only a full device may watch, and signing in again changes nothing
    expect(await refusedWith("fill")).toMatchObject({ phase: "refused", code: SIGNED_IN_WITH_VAULT });
    // its own grant carries no view: it signs in again
    expect(await refusedWith("no_view")).toMatchObject({ phase: "refused", code: "no_view" });
    // an edge that gives no reason keeps its own code, whatever this browser's grant says
    expect(await refusedWith()).toMatchObject({ phase: "refused", code: "device_required" });
    // the cloud's browser, which has no host, is as it was
    const t = setup();
    const cloud = t.views.use("run-2");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "device_required" });
    expect(cloud.getState()).toMatchObject({ phase: "refused", code: "device_required" });
  });

  it("begins a sealed view with no check of the person, and ends one whose device key can't sign without asking for one", async () => {
    const registry = new HandsRegistry(memoryStore(), "hands", () => 1000);
    await registry.record({ id: new TextEncoder().encode("grant-1"), label: "Bison", browser: new Uint8Array(65).fill(4), exp: 9000 });
    const grant = encodeBase64url(new TextEncoder().encode("grant-1"));
    const crypto = {
      beginView: () => ({
        ok: true,
        browser: new Uint8Array(32),
        pk: new Uint8Array(32),
        sealedView: { offered: () => ({ ok: true }), drop: () => undefined },
      }),
    };
    const asked: string[] = [];
    const ask = async (_type: string, _members: unknown, prompt: string) => {
      asked.push(prompt);
      return { ok: false, reason: "cancelled" };
    };
    const watch = async (signs: boolean) => {
      const background = () => (signs ? { ok: true, signed: new Uint8Array(8) } : { ok: false, code: "key_unavailable" });
      const device = sealedViewDevice({
        crypto: crypto as never,
        keyholder: { background, biometric: ask, presence: ask, credential: ask } as never,
        account: new Uint8Array(32),
        computer: (host) => registry.computerFor(host),
        forget: () => undefined,
      });
      const t = setup(device);
      t.chat.hosts.set("run-1", grant);
      const card = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), runId: "run-1", ice: [], sealed: true } });
      await settle();
      return { card: card.getState(), t };
    };
    expect((await watch(true)).card).toMatchObject({ phase: "connecting", sealedTo: "Bison" });
    const failed = await watch(false);
    expect(failed.card.phase).toBe("ended");
    expect(failed.t.sockets).toHaveLength(0);
    expect(failed.t.chat.calls).toContain("close view-1");
    expect(asked).toEqual([]);
  });

  it("says Chrome can't be reached when the extension answers no offer, and that the extension needs updating only when it is online", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const device: SealedViewDevice = {
        begin: async () => ({ sealed: { drop: () => undefined } as never, offer: new Uint8Array(8) }),
        computer: () => ({ label: "Bison", browser: new Uint8Array(65).fill(4) }),
        forget: () => undefined,
      };
      const silent = async (online: boolean) => {
        const t = setup(device);
        t.chat.hosts.set("run-1", "grant-1");
        t.chat.online = online;
        const card = t.views.use("run-1");
        t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), runId: "run-1", ice: [], sealed: true } });
        await vi.advanceTimersByTimeAsync(0);
        const [socket] = t.sockets;
        if (socket === undefined) {
          throw new Error("no socket");
        }
        Object.assign(socket, { readyState: 1 });
        socket.onopen?.({});
        await vi.advanceTimersByTimeAsync(8100);
        t.fire();
        return { t, state: card.getState() };
      };
      const asleep = await silent(false);
      expect(asleep.state).toMatchObject({ phase: "ended", sealedTo: "Bison" });
      expect(asleep.state.code).toBeUndefined();
      const old = await silent(true);
      expect(old.state).toMatchObject({ phase: "ended", code: "update_extension" });
      // Neither asks again by itself: another offer would wait just as long.
      expect(old.t.chat.calls.filter((call) => call.startsWith("open"))).toEqual(["open req-1 run-1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the person's own Chrome when its view is turned down before a sealed view starts, and names none for the cloud's browser", () => {
    const device: SealedViewDevice = {
      begin: async () => undefined,
      computer: (host) => (host === "grant-1" ? { label: "Bison", browser: new Uint8Array(65).fill(4) } : undefined),
      forget: () => undefined,
    };
    const refused = (host: string | undefined) => {
      const t = setup(device);
      if (host !== undefined) {
        t.chat.hosts.set("run-1", host);
      }
      const card = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
      return card.getState();
    };
    expect(refused("grant-1")).toMatchObject({ phase: "refused", code: "unavailable", chrome: "Chrome on Bison" });
    // a Chrome this device holds no grant for is still a Chrome, by no name
    expect(refused("grant-2")).toMatchObject({ phase: "refused", chrome: "your Chrome" });
    expect(refused(undefined).chrome).toBeUndefined();
  });

  describe("one task streams at a time (the lease)", () => {
    it("lets the first card stream and leaves the others idle, each keeping its Watch; a deliberate screen takes the stream from the card holding it", async () => {
      const t = setup();
      const a = t.views.use("run-a", "ambient");
      const b = t.views.use("run-b", "ambient");
      expect(t.chat.calls).toEqual(["open req-1 run-a"]);
      expect(a.getState().phase).toBe("opening");
      expect(b.getState().phase).toBe("idle");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      expect(a.getState().phase).toBe("connecting");
      // the person goes to b's full view: b streams, a's stream closes and a falls idle
      const full = t.views.use("run-b");
      expect(t.chat.calls).toEqual(["open req-1 run-a", "close view-a", "open req-2 run-b"]);
      expect(a.getState().phase).toBe("idle");
      expect(full.getState().phase).toBe("opening");
      // b's card shares the full view's task
      expect(b.getState().phase).toBe("opening");
    });

    it("hands a freed lease to the idle card in use, after the moment a card needs to hand over to the full view", async () => {
      const t = setup();
      const a = t.views.use("run-a", "ambient");
      const b = t.views.use("run-b", "ambient");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      a.release();
      // the card hands over to the full view of the same task: nothing moves
      const full = t.views.use("run-a");
      t.fire();
      expect(b.getState().phase).toBe("idle");
      expect(t.chat.calls).toEqual(["open req-1 run-a"]);
      full.release();
      t.fire();
      t.fire();
      expect(b.getState().phase).toBe("opening");
      expect(t.chat.calls).toEqual(["open req-1 run-a", "close view-a", "open req-2 run-b"]);
    });

    it("streams a card's task again when its Watch is pressed, and stops the one that streamed", async () => {
      const t = setup();
      const a = t.views.use("run-a", "ambient");
      const b = t.views.use("run-b", "ambient");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      b.watch();
      expect(a.getState().phase).toBe("idle");
      expect(b.getState().phase).toBe("opening");
      expect(t.chat.calls).toEqual(["open req-1 run-a", "close view-a", "open req-2 run-b"]);
      // a streaming card's own Watch changes nothing
      b.watch();
      expect(t.chat.calls).toHaveLength(3);
    });

    it("keeps a hand-back on its way when a waiting card takes the free stream, so the edge hears control go back", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      const b = t.views.use("run-b", "ambient");
      expect(b.getState().phase).toBe("idle");
      // the hand-back goes through a new view: the one that held the browser is gone
      t.chat.tell({ kind: "view_end", view: "view-a", reason: "lost" });
      a.giveBack();
      a.release();
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-a", "control view-a true", "open req-2 run-a", "open req-3 run-b"]);
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: { ...offer("view-a2"), runId: "run-a" } });
      await settle();
      expect(t.chat.calls.slice(-2)).toEqual(["control view-a2 false", "close view-a2"]);
    });

    it("never closes the view of a task the person holds for a screen of another task: the newcomer waits, and the person can hand back", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      expect(t.chat.calls).toEqual(["open req-1 run-a", "control view-a true"]);
      // a second full screen, for another task, is pushed while the person drives a
      const other = t.views.use("run-b");
      expect(other.getState().phase).toBe("idle");
      expect(a.getState().wantsControl).toBe(true);
      expect(t.chat.calls).toEqual(["open req-1 run-a", "control view-a true"]);
      // its Watch and its Take control do not take the person's browser away either
      other.watch();
      other.take();
      expect(t.chat.calls).toHaveLength(2);
      expect(other.getState().wantsControl).toBe(false);
      a.giveBack();
      // once a lets go of the browser, the other task's screen streams, with nothing more asked of it
      expect(t.chat.calls.slice(-3)).toEqual(["control view-a false", "close view-a", "open req-2 run-b"]);
      other.watch();
      expect(t.chat.calls).toHaveLength(5);
    });

    it("holds nothing once the view the person held ended: another task's screen streams, and its waiting reason goes", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      const b = t.views.use("run-b");
      b.watch();
      // while a is held, b waits and says why
      expect(b.getState()).toMatchObject({ phase: "idle", blockedBy: "hands" });
      t.chat.tell({ kind: "view_end", view: "view-a", reason: "ended" });
      expect(a.getState().wantsControl).toBe(false);
      expect(b.getState().blockedBy).toBeUndefined();
      b.watch();
      expect(t.chat.calls).toEqual(["open req-1 run-a", "control view-a true", "open req-2 run-b"]);
    });

    it("holds nothing after a hand-back that was refused: another task's screen streams", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      t.chat.tell({ kind: "view_end", view: "view-a", reason: "lost" });
      a.giveBack();
      // the hand-back asks for a new view, and the box says there is none to hand back
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "not_found" });
      const b = t.views.use("run-b");
      expect(b.getState().phase).toBe("opening");
      expect(t.chat.calls).toEqual(["open req-1 run-a", "control view-a true", "open req-2 run-a", "open req-3 run-b"]);
    });

    it("says why a Watch or a Take control does nothing while another task is in the person's hands, and stops saying it when they hand back", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      const b = t.views.use("run-b", "ambient");
      expect(b.getState()).toMatchObject({ phase: "idle", blockedBy: "hands" });
      b.take();
      expect(b.getState().blockedBy).toBe("hands");
      a.giveBack();
      expect(a.getState().wantsControl).toBe(false);
      expect(b.getState().blockedBy).toBeUndefined();
    });

    it("streams a detail that waited on the person's hands once they hand back, and leaves a card idle with its Watch", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      // task a is held in the docked panel; task b's detail and task c's card open beside it
      const detail = t.views.use("run-b");
      const card = t.views.use("run-c", "ambient");
      expect(detail.getState()).toMatchObject({ phase: "idle", blockedBy: "hands" });
      expect(card.getState()).toMatchObject({ phase: "idle", blockedBy: "hands" });
      a.giveBack();
      // nothing else is needed to start the detail: it asked for the stream the moment the hands were free
      expect(detail.getState()).toMatchObject({ phase: "opening", blockedBy: undefined });
      expect(card.getState()).toMatchObject({ phase: "idle", blockedBy: undefined });
      expect(a.getState().phase).toBe("idle");
      expect(t.chat.calls).toEqual(["open req-1 run-a", "control view-a true", "control view-a false", "close view-a", "open req-2 run-b"]);
    });

    describe("a screen behind a task in the person's hands: the switch", () => {
      async function heldA(extra?: Partial<ViewParts>) {
        const t = setup(undefined, undefined, extra);
        const a = t.views.use("run-a");
        a.take();
        t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
        await settle();
        return { t, a };
      }

      it("names the task in the person's hands on the waiting task's state, and nothing once they are free", async () => {
        const { t, a } = await heldA();
        const b = t.views.use("run-b");
        expect(b.getState()).toMatchObject({ phase: "idle", blockedBy: "hands", blockedRun: "run-a" });
        a.giveBack();
        expect(b.getState().blockedRun).toBeUndefined();
      });

      it("tells which task is in the way of another's screen, never the task itself, and none once handed back", async () => {
        const { t, a } = await heldA();
        expect(t.views.handsBlocking("run-b")).toBe("run-a");
        expect(t.views.handsBlocking("run-a")).toBeUndefined();
        a.giveBack();
        expect(t.views.handsBlocking("run-b")).toBeUndefined();
      });

      it("takes the waiting task the moment the hands are free, when the person asked for it with the hand-back", async () => {
        const { t, a } = await heldA();
        const b = t.views.use("run-b");
        t.views.takeWhenFree("run-b");
        a.giveBack();
        expect(b.getState()).toMatchObject({ phase: "opening", wantsControl: true });
        t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: { ...offer("view-b"), runId: "run-b" } });
        await settle();
        expect(t.chat.calls.slice(-2)).toEqual(["open req-2 run-b", "control view-b true"]);
      });

      it("only streams the waiting task when the person asked to watch it, and takes nothing", async () => {
        const { t, a } = await heldA();
        const b = t.views.use("run-b");
        a.giveBack();
        expect(b.getState()).toMatchObject({ phase: "opening", wantsControl: false });
      });

      it("does not carry a take to a screen that comes after the hands were free: the tap was on a screen that is gone", async () => {
        const { t, a } = await heldA();
        t.views.takeWhenFree("run-b");
        a.giveBack();
        const b = t.views.use("run-b");
        expect(b.getState().wantsControl).toBe(false);
      });

      it("does not carry a take past the last screen of its task", async () => {
        const { t, a } = await heldA();
        const b = t.views.use("run-b");
        t.views.takeWhenFree("run-b");
        b.release();
        a.giveBack();
        const again = t.views.use("run-b");
        expect(again.getState().wantsControl).toBe(false);
      });

      it("streams the screen that asked to take, not the first waiting one, when two screens wait behind the same hands", async () => {
        const { t, a } = await heldA();
        const first = t.views.use("run-b");
        const asked = t.views.use("run-c");
        t.views.takeWhenFree("run-c");
        a.giveBack();
        expect(asked.getState()).toMatchObject({ phase: "opening", wantsControl: true });
        expect(first.getState().phase).toBe("idle");
      });

      it("drops a take that waited too long for the hands: a hand-back that never came takes nothing later", async () => {
        let now = 1000;
        const { t, a } = await heldA({ now: () => now });
        const b = t.views.use("run-b");
        t.views.takeWhenFree("run-b");
        now += 16_000;
        a.giveBack();
        expect(b.getState()).toMatchObject({ phase: "opening", wantsControl: false });
      });
    });

    it("names this screen in each view it asks for, the same one every time (the run names the holder by it)", () => {
      const t = setup();
      t.views.use("run-a");
      t.views.use("run-b");
      expect(t.chat.screens).toHaveLength(2);
      expect(t.chat.screens[0]).toMatch(/^[A-Za-z0-9_-]{22}$/u);
      expect(t.chat.screens[1]).toBe(t.chat.screens[0]);
      expect(t.chat.screens[0]).toBe(thisScreen());
    });

    it("starts the oldest of several screens that waited on the person's hands, and only that one", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      const b = t.views.use("run-b");
      const c = t.views.use("run-c");
      a.giveBack();
      expect(t.chat.calls).toEqual(["open req-1 run-a", "control view-a true", "control view-a false", "close view-a", "open req-2 run-b"]);
      expect(b.getState().phase).toBe("opening");
      // c waits for its Watch (it is no longer told it waits on hands)
      expect(c.getState()).toMatchObject({ phase: "idle", blockedBy: undefined });
    });

    it("takes the stream when the person takes the browser from an idle card", () => {
      const t = setup();
      const a = t.views.use("run-a", "ambient");
      const b = t.views.use("run-b", "ambient");
      b.take();
      expect(a.getState().phase).toBe("idle");
      expect(t.chat.calls).toEqual(["open req-1 run-a", "open req-2 run-b"]);
    });

    it("does not ask again for an idle card, and lets a card whose task has no view to show take the lease from one that was refused", () => {
      const t = setup();
      const a = t.views.use("run-a", "ambient");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "device_required" });
      const b = t.views.use("run-b", "ambient");
      expect(a.getState().phase).toBe("refused");
      expect(b.getState().phase).toBe("opening");
      t.chat.changed();
      expect(t.chat.calls).toEqual(["open req-1 run-a", "open req-2 run-b"]);
    });
  });

  describe("pre-warming", () => {
    it("opens a view a press early, keeps it for the screen that follows, and closes it if none does", async () => {
      const t = setup();
      t.views.warm("run-1");
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      const handle = t.views.use("run-1");
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      expect(handle.getState().phase).toBe("connecting");
      handle.release();
      t.fire();
      expect(t.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
      // a warmed view nobody used is closed after the linger
      t.views.warm("run-2");
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: { ...offer("view-2"), runId: "run-2" } });
      await settle();
      t.fire();
      expect(t.chat.calls.at(-1)).toBe("close view-2");
    });

    it("starts no stream for a view nobody shows, and streams it the moment a screen uses it", async () => {
      const t = setup();
      t.views.warm("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      expect(t.sockets).toHaveLength(0);
      const handle = t.views.use("run-1");
      await settle();
      expect(t.sockets).toHaveLength(1);
      expect(handle.getState().phase).toBe("connecting");
      expect(t.chat.calls).toEqual(["open req-1 run-1"]);
      // a press that never becomes a screen costs no stream at all
      const idle = setup();
      idle.views.warm("run-1");
      idle.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      idle.fire();
      expect(idle.sockets).toHaveLength(0);
      expect(idle.chat.calls).toEqual(["open req-1 run-1", "close view-1"]);
    });

    it("sends a hand-back's controls and closes its view at once when no screen shows the task, while another task streams", async () => {
      const t = setup();
      const a = t.views.use("run-a");
      a.take();
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-a"), runId: "run-a" } });
      await settle();
      t.chat.tell({ kind: "view_end", view: "view-a", reason: "lost" });
      a.giveBack();
      a.release();
      const b = t.views.use("run-b");
      const before = t.sockets.length;
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: { ...offer("view-a2"), runId: "run-a" } });
      await settle();
      expect(t.chat.calls.slice(-2)).toEqual(["control view-a2 false", "close view-a2"]);
      expect(t.sockets).toHaveLength(before);
      expect(b.getState().phase).toBe("opening");
    });

    it("warms nothing for a task in the person's own Chrome: its view opens on their press alone", () => {
      const t = setup();
      t.chat.hosts.set("run-1", "grant-1");
      t.views.warm("run-1");
      expect(t.chat.calls).toEqual([]);
      expect(t.views.stateOf("run-1")).toBeUndefined();
      // the cloud's task still warms
      t.views.warm("run-2");
      expect(t.chat.calls).toEqual(["open req-1 run-2"]);
    });

    it("warms nothing while another task streams, or where views aren't taken", () => {
      const t = setup();
      t.views.use("run-a", "ambient");
      t.views.warm("run-b");
      expect(t.chat.calls).toEqual(["open req-1 run-a"]);
      const off = setup();
      off.chat.takesViews = false;
      off.views.warm("run-1");
      expect(off.chat.calls).toEqual([]);
    });
  });
});

describe("how long a view takes to come up", () => {
  /** A phone's view of one task on a fake clock, with every step of the way in the test's hands. */
  function rig() {
    const chat = new FakeChat();
    const socket: ViewSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
    const peers: (Peer & { connectionState: string })[] = [];
    const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
    const reports: ViewTimingReport[] = [];
    const drives: ViewDriveReport[] = [];
    const copies: PageCopy[] = [];
    let held = false;
    let clock = 5000;
    let ids = 0;
    let decoded = 0;
    const views = new BrowserViews(chat, {
      newId: () => `req-${++ids}`,
      socket: () => socket,
      peer: () => {
        const peer = {
          connectionState: "new",
          remoteDescription: null,
          localDescription: null,
          ontrack: null,
          ondatachannel: null,
          onicecandidate: null,
          onconnectionstatechange: null,
          setRemoteDescription: async () => undefined,
          createAnswer: async () => ({ type: "answer", sdp: "answer-sdp" }),
          setLocalDescription: async () => undefined,
          addIceCandidate: async () => undefined,
          getStats: async () => new Map([["in", { type: "inbound-rtp", kind: "video", framesDecoded: decoded }]]),
          close: () => undefined,
        } as unknown as Peer & { connectionState: string };
        peers.push(peer);
        return peer;
      },
      framesFromStats: true,
      now: () => clock,
      report: (report) => reports.push(report),
      drive: (report) => drives.push(report),
      clipboard: (copy) => copies.push(copy),
      held: () => held,
      later: (ms, run) => {
        const timer = { ms, run, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
    const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
    return {
      chat,
      views,
      socket,
      peers,
      reports,
      drives,
      copies,
      setHeld: (now: boolean) => {
        held = now;
      },
      say,
      tick: (ms: number) => {
        clock += ms;
      },
      setDecoded: (n: number) => {
        decoded = n;
      },
      fire: () => {
        for (const timer of timers.splice(0)) {
          if (!timer.cancelled) {
            timer.run();
          }
        }
      },
    };
  }

  describe("what the page copies while the person holds control", () => {
    async function holding() {
      const t = rig();
      const a = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      t.socket.onopen?.({});
      t.say("system/init", { session_id: "me", control_host: { has_host: false } });
      t.say("signal/provide", { sdp: "offer-sdp" });
      await settle();
      a.take();
      t.say("control/host", { has_host: true, host_id: "me" });
      return { t, a };
    }
    const tap = [nekoInput.move(5, 5), nekoInput.button(BUTTON.left, true), nekoInput.button(BUTTON.left, false)];

    it("reaches the device only in the moment after the person's own tap or key, once for every text the page copies inside it", async () => {
      const { t, a } = await holding();
      t.say("clipboard/updated", { text: "sk-fixture-on-its-own" });
      expect(t.copies).toEqual([]);
      a.send(tap);
      t.tick(300);
      t.say("clipboard/updated", { text: "sk-fixture-1234" });
      expect(t.copies).toEqual([{ text: "sk-fixture-1234" }]);
      t.tick(COPY_WINDOW_MS);
      t.say("clipboard/updated", { text: "sk-fixture-late" });
      expect(t.copies).toHaveLength(1);
      // a key is the person's too
      a.send([nekoInput.key(0x63, true), nekoInput.key(0x63, false)]);
      t.say("clipboard/updated", { text: "selected words" });
      expect(t.copies.at(-1)).toEqual({ text: "selected words" });
    });

    it("is not opened by a move or a wheel, and not by the echo of the person's own paste", async () => {
      const { t, a } = await holding();
      a.send([nekoInput.move(9, 9), nekoInput.scroll(0, 3)]);
      t.say("clipboard/updated", { text: "after a scroll" });
      expect(t.copies).toEqual([]);
      a.setClipboard("from the phone");
      a.send([nekoInput.key(0x76, true), nekoInput.key(0x76, false)]);
      t.say("clipboard/updated", { text: "from the phone" });
      expect(t.copies).toEqual([]);
    });

    it("says a text past the cap is too long and carries none of it, and carries nothing once the person no longer holds control", async () => {
      const { t, a } = await holding();
      a.send(tap);
      t.say("clipboard/updated", { text: "x".repeat(COPY_MAX_CHARS + 1) });
      expect(t.copies).toEqual([{ tooLong: true }]);
      a.send(tap);
      t.say("control/host", { has_host: false });
      t.say("clipboard/updated", { text: "after hand back" });
      expect(t.copies).toEqual([{ tooLong: true }]);
    });
  });

  it("marks each step of the way from the ask to the first frame, and tells it once", async () => {
    const t = rig();
    const handle = t.views.use("run-1");
    expect(handle.getState().timing).toEqual({ askedAt: 5000, reopens: 0 });
    t.tick(40);
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    t.tick(60);
    t.socket.onopen?.({});
    t.say("system/init", { session_id: "me", control_host: { has_host: false } });
    t.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    t.tick(1100);
    const peer = t.peers[0];
    if (peer) {
      peer.connectionState = "connected";
    }
    peer?.onconnectionstatechange?.({});
    const stream: PeerStream = {};
    t.peers[0]?.ontrack?.({ track: { kind: "video" }, streams: [stream] });
    await settle();
    expect(handle.getState().timing).toMatchObject({ askedAt: 5000, offeredAt: 5040, socketOpenAt: 5100, phaseLiveAt: 6200 });
    expect(handle.getState().timing?.firstFrameAt).toBeUndefined();
    expect(t.reports).toEqual([]);
    t.tick(600);
    t.setDecoded(1);
    t.fire();
    await settle();
    expect(handle.getState().timing).toEqual({ askedAt: 5000, offeredAt: 5040, socketOpenAt: 5100, phaseLiveAt: 6200, firstFrameAt: 6800, reopens: 0 });
    expect(t.reports).toEqual([{ outcome: "frame", offerMs: 40, socketMs: 100, liveMs: 1200, frameMs: 1800, reopens: 0, sealed: false }]);
    // the web's video telling the same frame again changes nothing, and nothing is told twice
    frameShown(stream);
    handle.release();
    t.fire();
    expect(t.reports).toHaveLength(1);
  });

  it("takes the web's first frame from the video, which tells the stream it showed", async () => {
    const t = rig();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false } });
    t.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const stream: PeerStream = {};
    t.peers[0]?.ontrack?.({ track: { kind: "video" }, streams: [stream] });
    await settle();
    t.tick(900);
    frameShown(stream);
    expect(handle.getState().timing?.firstFrameAt).toBe(5900);
    expect(t.reports.map((r) => [r.outcome, r.frameMs])).toEqual([["frame", 900]]);
    // a stream that is no longer the view's, or one it never had, marks nothing
    frameShown({});
    expect(t.reports).toHaveLength(1);
  });

  it("counts the times it was asked for again, keeping the first ask, and clears the marks of the try before", async () => {
    const t = rig();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
    expect(handle.getState().timing).toEqual({ askedAt: 5000, reopens: 0 });
    t.tick(2000);
    t.fire();
    expect(handle.getState().timing).toEqual({ askedAt: 5000, reopens: 1 });
    t.tick(10);
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-2") });
    await settle();
    expect(handle.getState().timing).toEqual({ askedAt: 5000, offeredAt: 7010, reopens: 1 });
  });

  it("tells a refusal with its code, and a screen that left before any frame as left", async () => {
    const t = rig();
    t.views.use("run-1");
    t.tick(30);
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "device_required" });
    expect(t.reports).toEqual([{ outcome: "refused", reopens: 0, sealed: false, code: "device_required" }]);

    const u = rig();
    const gone = u.views.use("run-2");
    u.tick(25);
    u.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    gone.release();
    u.fire();
    expect(u.reports).toEqual([{ outcome: "left", offerMs: 25, reopens: 0, sealed: false }]);
  });

  it("tells the wait of a card that goes idle as left, and measures its Watch afresh, not as a reopen after the idle stretch", () => {
    const t = rig();
    const card = t.views.use("run-a", "ambient");
    expect(card.getState().timing).toEqual({ askedAt: 5000, reopens: 0 });
    t.tick(30);
    // a screen the person opened for another task takes the stream: the card idles and its wait is over
    t.views.use("run-b");
    expect(card.getState().phase).toBe("idle");
    expect(t.reports).toEqual([{ outcome: "left", reopens: 0, sealed: false }]);
    t.tick(60_000);
    card.watch();
    // the Watch's measurement starts when it is pressed
    expect(card.getState().phase).toBe("opening");
    expect(card.getState().timing).toEqual({ askedAt: 65_030, reopens: 0 });
    // and the card told again for the next wait: b's, which the Watch idled, was told as left
    expect(t.reports.map((r) => r.outcome)).toEqual(["left", "left"]);
    t.tick(10);
    t.views.use("run-c");
    expect(t.reports.map((r) => r.outcome)).toEqual(["left", "left", "left"]);
    t.tick(1000);
    card.watch();
    expect(card.getState().timing).toEqual({ askedAt: 66_040, reopens: 0 });
  });

  it("starts a detail that waited on the person's hands only once the box confirms they were handed back", async () => {
    const t = rig();
    const a = t.views.use("run-a");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-a") });
    await settle();
    t.socket.onopen?.({});
    t.say("system/init", { session_id: "me", control_host: { has_host: false } });
    t.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    a.take();
    t.say("control/host", { has_host: true, host_id: "me" });
    expect(a.getState().holdsControl).toBe(true);
    const b = t.views.use("run-b");
    expect(b.getState()).toMatchObject({ phase: "idle", blockedBy: "hands" });
    a.giveBack();
    // the person's wish is gone but the box has not said the browser is back: b still waits, and says why
    expect(b.getState()).toMatchObject({ phase: "idle", blockedBy: "hands" });
    expect(t.chat.calls.filter((call) => call.startsWith("open"))).toEqual(["open req-1 run-a"]);
    t.say("control/host", { has_host: false });
    expect(a.getState().holdsControl).toBe(false);
    expect(b.getState()).toMatchObject({ phase: "opening", blockedBy: undefined });
    expect(t.chat.calls.filter((call) => call.startsWith("open"))).toEqual(["open req-1 run-a", "open req-2 run-b"]);
    expect(a.getState().phase).toBe("idle");
  });

  it("tells every ten seconds of a view the person drives, in flags and counts: who holds control, the frames decoded and the input sent or dropped", async () => {
    const t = rig();
    const a = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    t.socket.onopen?.({});
    t.say("system/init", { session_id: "me", control_host: { has_host: false } });
    t.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const peer = t.peers[0];
    if (peer) {
      peer.connectionState = "connected";
    }
    peer?.onconnectionstatechange?.({});
    peer?.ondatachannel?.({ channel: { readyState: "open", binaryType: "", send: () => undefined } });
    t.fire();
    expect(t.drives).toEqual([]);
    a.take();
    t.setHeld(true);
    t.say("control/host", { has_host: true, host_id: "me" });
    a.send([new ArrayBuffer(4), new ArrayBuffer(4)]);
    t.setDecoded(30);
    t.tick(DRIVE_EVERY_MS);
    t.fire();
    await settle();
    expect(t.drives).toEqual([
      {
        host: true,
        wants: true,
        held: true,
        phase: "live",
        channel: true,
        sealed: false,
        ms: DRIVE_EVERY_MS,
        frames: 30,
        framesNew: 30,
        inputs: 2,
        dropped: 0,
        nekoHost: true,
        inputsNew: 2,
        droppedNew: 0,
      },
    ]);
    // Control lost in the box while the task is still held: the screen still shows its driving controls, and the input goes nowhere.
    t.say("control/host", { has_host: false });
    a.send([new ArrayBuffer(4)]);
    t.tick(DRIVE_EVERY_MS);
    t.fire();
    await settle();
    expect(t.drives.at(-1)).toEqual({
      host: false,
      wants: true,
      held: true,
      phase: "live",
      channel: true,
      sealed: false,
      ms: 2 * DRIVE_EVERY_MS,
      frames: 30,
      framesNew: 0,
      inputs: 2,
      dropped: 1,
      // the dead-tap signal: the run says held, neko's own session does not, and the taps since the last report all went nowhere
      nekoHost: false,
      inputsNew: 0,
      droppedNew: 1,
    });
    // Handed back: no more reports.
    a.giveBack();
    t.tick(DRIVE_EVERY_MS);
    t.fire();
    await settle();
    expect(t.drives).toHaveLength(2);
  });

  it("makes a report of numbers and codes alone", () => {
    const report = timingReport({ askedAt: 100.4, offeredAt: 160.6, firstFrameAt: 2100, reopens: 2 }, "frame");
    expect(report).toEqual({ outcome: "frame", offerMs: 60, frameMs: 2000, reopens: 2, sealed: false });
    expect(timingReport({ reopens: 0 }, "left")).toEqual({ outcome: "left", reopens: 0, sealed: false });
  });
});

describe("the cloud's browser in a window with no WebRTC (pictures)", () => {
  function pictured(pictures: boolean, windowView: boolean = false, extra: Partial<ViewParts> = {}) {
    const chat = new FakeChat();
    const sent: string[] = [];
    const socket: ViewSocket = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (data) => sent.push(data),
      close: () => undefined,
    };
    const timers: { ms: number; run: () => void }[] = [];
    let peers = 0;
    const views = new BrowserViews(chat, {
      newId: () => "req-1",
      socket: () => socket,
      peer: () => {
        peers += 1;
        throw new Error("no peer here");
      },
      pictures,
      later: (ms, run) => {
        timers.push({ ms, run });
        return () => undefined;
      },
      ...extra,
    });
    const say = (event: string, payload?: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) });
    const card = views.use("run-1");
    chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: windowView ? { ...offer("view-1"), ice: [], pictures: true } : offer("view-1") });
    return { chat, card, views, socket, sent, say, timers, peers: () => peers };
  }
  const jpeg = (): ArrayBuffer => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).buffer;

  it("shows the box's picture as the view's first frame without a peer, and clears it with the view", async () => {
    const t = pictured(true);
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1920, height: 1200 } });
    expect(t.sent.map((message) => JSON.parse(message).event)).toEqual(["sylo/pictures"]);
    expect(t.card.getState()).toMatchObject({ phase: "connecting", firstFrame: false });
    expect(t.card.getState().picture).toBeUndefined();
    t.socket.onmessage?.({ data: jpeg() });
    expect(t.card.getState()).toMatchObject({ phase: "live", firstFrame: true, picture: { width: 1920, height: 1200, seq: 1 } });
    expect(t.card.getState().stream).toBeUndefined();
    expect(t.card.getState().timing?.firstFrameAt).toBeDefined();
    expect(t.peers()).toBe(0);
    t.socket.onclose?.({ code: 1006 });
    expect(t.card.getState()).toMatchObject({ phase: "ended", firstFrame: false });
    expect(t.card.getState().picture).toBeUndefined();
  });

  /** Two different pictures: the first is `state.picture`, the second is the newest in the slot. */
  const second = (): ArrayBuffer => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]).buffer;
  type Kept = { runId: string; source: unknown; why: string };
  async function drawnPictures(keeping: boolean = true) {
    const kept: Kept[] = [];
    const marks: string[] = [];
    const t = pictured(true, false, {
      ...(keeping ? { keepFrame: (runId: string, source: KeepSource, why: "leave" | "hidden") => void kept.push({ runId, source, why }) } : {}),
      trace: (name, runId) => void marks.push(`${name} ${runId}`),
    });
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1920, height: 1200 } });
    t.socket.onmessage?.({ data: jpeg() });
    t.socket.onmessage?.({ data: second() });
    expect(t.card.getState()).toMatchObject({ firstFrame: true, picture: { seq: 1 } });
    expect(t.card.getState().pictures?.latest()).toMatchObject({ seq: 2 });
    return { ...t, kept, marks };
  }

  it("keeps the NEWEST picture of a view of pictures when its socket closes, before the slot is cleared", async () => {
    const t = await drawnPictures();
    expect(t.kept).toEqual([]);
    t.socket.onclose?.({ code: 1006 });
    expect(t.kept).toEqual([{ runId: "run-1", source: { jpeg: new Uint8Array(second()) }, why: "leave" }]);
    expect(t.card.getState().pictures?.latest()).toBeUndefined();
  });

  it("marks the view's socket made and the pictures asked for, by name alone, in order", async () => {
    const marks: string[] = [];
    const t = pictured(true, false, { trace: (name, runId) => void marks.push(`${name} ${runId}`) });
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false } });
    expect(marks.filter((mark) => /^(view:|neko:|pictures:)/.test(mark))).toEqual(["view:endpoint run-1", "neko:init run-1", "pictures:asked run-1"]);
  });

  it("keeps the newest picture when the grace ends and the views are closed", async () => {
    const t = await drawnPictures();
    t.views.closeAll();
    expect(t.kept).toEqual([{ runId: "run-1", source: { jpeg: new Uint8Array(second()) }, why: "leave" }]);
  });

  it("keeps the newest picture as the app goes to the background, and the leave after it does not keep a second time", async () => {
    const t = await drawnPictures();
    t.views.keepDrawn();
    expect(t.kept).toEqual([{ runId: "run-1", source: { jpeg: new Uint8Array(second()) }, why: "hidden" }]);
    t.socket.onclose?.({ code: 1006 });
    expect(t.kept.map((kept) => kept.why)).toEqual(["hidden", "leave"]);
  });

  it("says why nothing is kept: the task is over, there is no picture to name, or nothing keeps", async () => {
    const over = await drawnPictures();
    over.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
    expect(over.kept).toEqual([]);
    expect(over.marks).toContain("kept:over run-1");
    const none = await drawnPictures();
    none.card.getState().pictures?.clear();
    none.socket.onclose?.({ code: 1006 });
    expect(none.kept).toEqual([]);
    expect(none.marks).toContain("kept:nosource run-1");
    const off = await drawnPictures(false);
    off.socket.onclose?.({ code: 1006 });
    expect(off.marks).toContain("kept:off run-1");
  });

  it("tells a screen of the first picture only, and keeps the newest to be asked for: a page that sends many a second does not make the screen draw for each", async () => {
    const t = pictured(true);
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1920, height: 1200 } });
    let heard = 0;
    t.card.subscribe(() => {
      heard += 1;
    });
    t.socket.onmessage?.({ data: jpeg() });
    expect(t.card.getState().picture).toMatchObject({ seq: 1 });
    const afterFirst = heard;
    expect(afterFirst).toBeGreaterThan(0);
    let told = 0;
    t.card.getState().pictures?.subscribe(() => {
      told += 1;
    });
    for (let n = 0; n < 40; n++) {
      t.socket.onmessage?.({ data: jpeg() });
    }
    // the screen was not told again, and the newest is where the stage asks for it
    expect(heard).toBe(afterFirst);
    expect(told).toBe(40);
    expect(t.card.getState().pictures?.latest()).toMatchObject({ seq: 41 });
    // the view's end leaves none to be drawn as if it were live
    t.socket.onclose?.({ code: 1006 });
    expect(t.card.getState().pictures?.latest()).toBeUndefined();
  });

  it("keeps the same screen object while the box says the same size again, so nothing that reads it draws again for it", async () => {
    const t = pictured(true);
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1920, height: 1200 } });
    const screen = t.card.getState().screen;
    let heard = 0;
    t.card.subscribe(() => {
      heard += 1;
    });
    t.say("screen/updated", { width: 1920, height: 1200 });
    t.say("screen/updated", { width: 1920, height: 1200 });
    expect(t.card.getState().screen).toBe(screen);
    expect(heard).toBe(0);
    t.say("screen/updated", { width: 1280, height: 800 });
    expect(t.card.getState().screen).toEqual({ width: 1280, height: 800 });
    expect(heard).toBe(1);
  });

  it("says the box sent no picture when none comes in the wait, and clears it with the next one", async () => {
    const t = pictured(true);
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false } });
    expect(t.card.getState().noPictures).toBeUndefined();
    t.timers.find((timer) => timer.ms === PICTURE_WAIT_MS)?.run();
    expect(t.card.getState()).toMatchObject({ phase: "connecting", noPictures: true });
    t.socket.onmessage?.({ data: jpeg() });
    expect(t.card.getState().phase).toBe("live");
    expect(t.card.getState().noPictures).toBeUndefined();
  });

  it("builds a pictures-mode view for an offer of pictures on a window that has WebRTC, and still asks for a peer for an offer without", async () => {
    const window = pictured(false, true);
    await settle();
    window.say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1280, height: 800 } });
    expect(window.sent.map((message) => JSON.parse(message).event)).toEqual(["sylo/pictures"]);
    window.socket.onmessage?.({ data: jpeg() });
    expect(window.card.getState()).toMatchObject({ phase: "live", firstFrame: true, picture: { width: 1280, height: 800, seq: 1 } });
    expect(window.peers()).toBe(0);
    const relayed = pictured(false);
    await settle();
    relayed.say("system/init", { session_id: "me", control_host: { has_host: false } });
    expect(relayed.sent.map((message) => JSON.parse(message).event)).toEqual(["signal/request"]);
    relayed.socket.onmessage?.({ data: jpeg() });
    expect(relayed.card.getState().picture).toBeUndefined();
  });

  it("sends the input of a window view as the box's JSON events, only while this view holds control", async () => {
    const t = pictured(false, true);
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false }, screen_size: { width: 1280, height: 800 } });
    t.card.send([nekoInput.move(10, 20)]);
    expect(t.sent.map((message) => JSON.parse(message).event)).toEqual(["sylo/pictures"]);
    t.say("control/host", { has_host: true, host_id: "me" });
    t.card.send([nekoInput.move(10, 20)]);
    expect(t.sent.map((message) => JSON.parse(message).event)).toEqual(["sylo/pictures", "control/move"]);
  });

  it("asks for a peer, as it always did, in a window that has WebRTC", async () => {
    const t = pictured(false);
    await settle();
    t.say("system/init", { session_id: "me", control_host: { has_host: false } });
    expect(t.sent.map((message) => JSON.parse(message).event)).toEqual(["signal/request"]);
    t.socket.onmessage?.({ data: jpeg() });
    expect(t.card.getState().picture).toBeUndefined();
  });
});

describe("a take kept for a task's start, as the tasks hear the task wait", () => {
  const at = Date.UTC(2026, 9, 17, 12, 0, 0);
  const run = (change: Partial<Run> = {}): Run => ({ runId: "run-1", title: "Filling the cart", state: "running", startedAt: at, kind: "browser", ...change });

  // the views read the tasks the way the linked chat's do (features/chat/browser/live/live.ts)
  function linked() {
    const tasks = new BrowserTasks(() => at);
    const t = setup(undefined, (runId) => waitingForBrowser(tasks.get(runId)));
    tasks.seen([run()]);
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
    handle.take();
    return { ...t, tasks, handle, hear: (change: Partial<Run>) => hearRun(tasks, t.views, { kind: "run_update", run: run(change) }) };
  }

  const controls = (t: { chat: { calls: string[] } }) => t.chat.calls.filter((call) => call.startsWith("control"));

  it("is dropped when the task goes back to waiting for a browser, though no screen shows the task", async () => {
    const t = linked();
    expect(t.handle.getState().wantsControl).toBe(true);
    t.hear({ state: "waiting", label: "Waiting for the browser" });
    expect(t.handle.getState().wantsControl).toBe(false);
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(controls(t)).toEqual([]);
  });

  it("is kept when the task waits with its browser for a question, with no label to say what it waits for", async () => {
    const t = linked();
    t.hear({ state: "waiting" });
    expect(t.handle.getState().wantsControl).toBe(true);
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(controls(t)).toEqual(["control view-1 true"]);
  });

  it("is kept for a payment or an approval, whatever words the task waits with", () => {
    const t = linked();
    t.hear({ state: "waiting", label: "Waiting for your approval" });
    expect(t.handle.getState().wantsControl).toBe(true);
  });

  it("is asked for, at a waiting task that is not queued, and refused only at one that is", () => {
    const t = linked();
    t.handle.cancelTake();
    t.hear({ state: "waiting" });
    t.handle.take();
    expect(t.handle.getState().wantsControl).toBe(true);
    t.handle.cancelTake();
    t.hear({ state: "waiting", label: "Waiting for the browser" });
    t.handle.take();
    expect(t.handle.getState().wantsControl).toBe(false);
  });

  it("drops nothing of a task no screen has the view of, and sends the take it kept once the view comes", async () => {
    const t = linked();
    expect(() =>
      hearRun(t.tasks, t.views, { kind: "run_update", run: run({ runId: "run-9", state: "waiting", label: "Waiting for the browser" }) }),
    ).not.toThrow();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: offer("view-1") });
    await settle();
    expect(controls(t)).toEqual(["control view-1 true"]);
  });
});

// The person's own Chrome loses its link to your Sylo (its worker is stopped and starts again): the edge ends the sealed views of it as `expired` and
// the task goes on. The phone must not stand on the page as it was, with a Take control that does nothing; it asks for the view anew, and when the
// browser does not come back it says so and offers Watch again.
describe("a sealed view across a drop of the person's Chrome link", () => {
  const Grant = "grant-1";
  /** The run's held state (the task's `control`, which the edge derives from the lease): the holder a view shows once it is offered again. Held unless a test says not. */
  const heldNow = { value: true };
  beforeEach(() => {
    forgetLastFrames();
    heldNow.value = true;
  });
  const sealedOffer = (view: string): ViewOffer => ({ ...offer(view), ice: [], sealed: true });

  /** The device's side of a sealed view, with the crypto stood in for: a reply is any bytes, and what opens is what the extension sent. */
  function chrome(begin?: SealedViewDevice["begin"], extra?: Partial<ViewParts>) {
    const made: { offer: Uint8Array; dropped: boolean }[] = [];
    const device: SealedViewDevice = {
      begin:
        begin ??
        (async () => {
          const key = { offer: new Uint8Array([1, made.length + 1]), dropped: false };
          made.push(key);
          return {
            sealed: {
              establish: () => ({ ok: true }),
              open: (message: Uint8Array) => ({ ok: true, payload: message }),
              seal: (payload: Uint8Array) => ({ ok: true, message: payload }),
              drop: () => {
                key.dropped = true;
              },
            } as never,
            offer: key.offer,
          };
        }),
      computer: () => ({ label: "Bison", browser: new Uint8Array(65) }),
      forget: () => undefined,
    };
    const t = setup(device, undefined, { held: () => heldNow.value, ...extra });
    t.chat.hosts.set("run-1", Grant);
    return { ...t, made };
  }
  type Rig = ReturnType<typeof chrome>;
  const deliver = (t: Rig, at: number, bytes: Uint8Array): void => {
    t.sockets[at]?.onmessage?.({ data: chunkWire(bytes, false).buffer } as never);
  };
  const say = (t: Rig, at: number, text: string): void => {
    t.sockets[at]?.onmessage?.({ data: text } as never);
  };
  const picture = (seq: number): Uint8Array =>
    encodeDown({ kind: "frame", width: 390, height: 844, seq, at: 1_790_000_000_000, doc: "doc1", jpeg: new Uint8Array([0xff, 0xd8, 0xff, 1]) });
  const control = (held: boolean): Uint8Array => encodeDown({ kind: "control", control: held ? "person" : "sylo", gestures: true, shape: true });
  /** What the device wrote on socket `at`, as the messages that were whole when the last chunk went (the stand-in seal leaves a message as it is). */
  const wrote = (t: Rig, at: number): Uint8Array[] =>
    (t.sent[at] ?? []).map((data) => readChunkWire(data as Uint8Array)?.data).filter((data): data is Uint8Array => data !== undefined);
  const shapes = (t: Rig, at: number) =>
    wrote(t, at)
      .map((bytes) => readUp(bytes))
      .filter((up) => up?.kind === "shape");
  const opens = (t: Rig) => t.chat.calls.filter((call) => call.startsWith("open"));

  /** A view that is live and has drawn a picture, as a person who is watching has; the extension's control note has come. */
  async function watching(pump: () => Promise<unknown> = settle, extra?: Partial<ViewParts>) {
    const t = chrome(undefined, extra);
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
    await pump();
    expect(t.sockets).toHaveLength(1);
    const socket = t.sockets[0];
    if (socket !== undefined) {
      Object.assign(socket, { readyState: 1 });
    }
    socket?.onopen?.({} as never);
    deliver(t, 0, new Uint8Array([7]));
    deliver(t, 0, control(false));
    deliver(t, 0, picture(1));
    expect(handle.getState()).toMatchObject({ phase: "live", sealedTo: "Bison", firstFrame: true });
    expect(handle.getState().picture).toBeDefined();
    return { t, handle };
  }
  const holding = (t: Rig): void => deliver(t, 0, control(true));
  const away = linkWire("away");
  const back = linkWire("back");

  describe("the tabs of the window the person's own Chrome shows", () => {
    const tabsNote = (current: string): Uint8Array =>
      encodeDown({
        kind: "tabs",
        tabs: [
          { id: "t1", title: "Shop", host: "shop.example.com", current: current === "t1" },
          { id: "t2", title: "Sign in", host: "login.example.com", current: current === "t2" },
        ],
      });
    const withTabs = (held: boolean): Uint8Array => encodeDown({ kind: "control", control: held ? "person" : "sylo", gestures: true, shape: true, tabs: true });
    const chosen = (t: Rig) =>
      wrote(t, 0)
        .map((bytes) => readUp(bytes))
        .filter((up) => up?.kind === "tab");

    it("keeps the list the extension sent beside the picture, and drops it with the picture", async () => {
      const { t, handle } = await watching();
      expect(handle.getState().tabs).toBeUndefined();
      deliver(t, 0, tabsNote("t2"));
      expect(handle.getState().tabs?.map((tab) => [tab.id, tab.current])).toEqual([
        ["t1", false],
        ["t2", true],
      ]);
      deliver(t, 0, tabsNote("t1"));
      expect(handle.getState().tabs?.map((tab) => tab.current)).toEqual([true, false]);
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
      expect(handle.getState().tabs).toBeUndefined();
    });

    it("sends the choice at once while the person holds the browser, and ignores a tab the list does not have", async () => {
      const { t, handle } = await watching();
      deliver(t, 0, tabsNote("t2"));
      handle.take();
      deliver(t, 0, withTabs(true));
      handle.chooseTab("t9");
      expect(chosen(t)).toEqual([]);
      handle.chooseTab("t1");
      expect(chosen(t)).toEqual([{ kind: "tab", id: "t1" }]);
    });

    it("keeps a tab chosen before the browser is theirs and chooses it the moment it is, never after a take that was turned down", async () => {
      const { t, handle } = await watching();
      deliver(t, 0, tabsNote("t2"));
      deliver(t, 0, withTabs(false));
      // watching: nothing is sent, the choice waits for the person's hands
      handle.chooseTab("t1");
      expect(chosen(t)).toEqual([]);
      handle.take();
      deliver(t, 0, withTabs(true));
      expect(chosen(t)).toEqual([{ kind: "tab", id: "t1" }]);
      // handed back, then a choice and a take that the extension turns down: the choice is forgotten with the ask
      deliver(t, 0, withTabs(false));
      handle.chooseTab("t2");
      handle.take();
      deliver(t, 0, encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true, tabs: true, refused: true }));
      deliver(t, 0, withTabs(true));
      expect(chosen(t)).toEqual([{ kind: "tab", id: "t1" }]);
    });
  });

  describe("another screen takes the task's window in their own Chrome", () => {
    const moved = encodeDown({ kind: "control", control: "sylo", moved: true, gestures: true, shape: true });

    it("says control moved to another screen after this view held, offers Take control again, and drops the note when this view holds again", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      expect(handle.getState()).toMatchObject({ holdsControl: true });
      expect(handle.getState().movedAway).toBeUndefined();
      deliver(t, 0, moved);
      expect(handle.getState()).toMatchObject({ holdsControl: false, wantsControl: false, movedAway: true });
      // a plain note of Sylo holding (a handshake) does not take the note away; holding again does
      deliver(t, 0, control(false));
      expect(handle.getState().movedAway).toBe(true);
      handle.take();
      holding(t);
      expect(handle.getState()).toMatchObject({ holdsControl: true });
      expect(handle.getState().movedAway).toBeUndefined();
    });

    it("says nothing when this view never held", async () => {
      const { t, handle } = await watching();
      deliver(t, 0, moved);
      expect(handle.getState().movedAway).toBeUndefined();
    });

    it("says control moved when the edge closes the view it held without its asking (another screen attached to the hold), and not when it never held", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "closed" });
      expect(handle.getState()).toMatchObject({ holdsControl: false, wantsControl: false, movedAway: true });
      const other = await watching();
      other.t.chat.tell({ kind: "view_end", view: "view-1", reason: "closed" });
      expect(other.handle.getState().movedAway).toBeUndefined();
    });
  });

  describe("what became of the person's tap in their own Chrome", () => {
    const move = (x: number, y: number): ArrayBuffer => {
      const view = new DataView(new ArrayBuffer(7));
      view.setUint8(0, 1);
      view.setUint16(1, 4);
      view.setUint16(3, x);
      view.setUint16(5, y);
      return view.buffer;
    };
    const button = (op: 5 | 6): ArrayBuffer => {
      const view = new DataView(new ArrayBuffer(7));
      view.setUint8(0, op);
      view.setUint16(1, 4);
      view.setUint32(3, 1);
      return view.buffer;
    };
    const click = (handle: ViewHandle, x: number, y: number): void => handle.send([move(x, y), button(5), button(6)]);
    const sentTaps = (t: Rig) =>
      wrote(t, 0)
        .map((bytes) => readUp(bytes))
        .filter((up) => up?.kind === "tap");
    const answering = encodeDown({ kind: "control", control: "person", gestures: true, shape: true, acks: true });

    it("keeps what the extension answered for each tap, in order, so the screen can say a tap did not land", async () => {
      const { t, handle } = await watching();
      expect(handle.getState().input).toBeUndefined();
      handle.take();
      deliver(t, 0, answering);
      deliver(t, 0, picture(2));
      click(handle, 20, 30);
      expect(sentTaps(t)).toMatchObject([{ kind: "tap", x: 20, y: 30, n: 1 }]);
      deliver(t, 0, encodeDown({ kind: "ack", n: 1, result: "landed" }));
      expect(handle.getState().input).toEqual({ result: "landed", n: 1 });
      click(handle, 21, 30);
      deliver(t, 0, encodeDown({ kind: "ack", n: 2, result: "stale" }));
      expect(handle.getState().input).toEqual({ result: "stale", n: 2 });
      // the same word twice is two things that happened: the screen hears the second too
      click(handle, 22, 30);
      deliver(t, 0, encodeDown({ kind: "ack", n: 3, result: "stale" }));
      expect(handle.getState().input).toEqual({ result: "stale", n: 3 });
    });

    it("forgets it with the picture it was about", async () => {
      const { t, handle } = await watching();
      handle.take();
      deliver(t, 0, answering);
      deliver(t, 0, picture(2));
      click(handle, 20, 30);
      deliver(t, 0, encodeDown({ kind: "ack", n: 1, result: "not_held" }));
      expect(handle.getState().input?.result).toBe("not_held");
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
      expect(handle.getState().input).toBeUndefined();
    });
  });

  it("tells the edge it understands a paused view, by the subprotocol it offers", async () => {
    const { t } = await watching();
    expect(t.protocols[0]).toContain(VIEW_LINK_SUBPROTOCOL);
  });

  it("keeps the newest picture that comes while the app is hidden, undrawn, and draws it when the app is back though the page then sends no other", async () => {
    let hidden = false;
    const fronts = new Set<() => void>();
    const drawn: number[] = [];
    const told: number[] = [];
    const { t, handle } = await watching(settle, {
      hidden: () => hidden,
      shown: (listener) => {
        fronts.add(listener);
        return () => void fronts.delete(listener);
      },
      picture: (_run, each) => void drawn.push(each.seq),
    });
    handle.getState().pictures?.subscribe(() => told.push(handle.getState().pictures?.latest()?.seq ?? -1));
    expect(drawn).toEqual([1]);
    // the app goes to the background: pictures come, and none is told to anyone or drawn
    hidden = true;
    deliver(t, 0, picture(2));
    deliver(t, 0, picture(3));
    expect(told).toEqual([]);
    expect(drawn).toEqual([1]);
    // the newest is the one in hand, so a tap made on return is made on the page as it is now (a take-over)
    expect(handle.getState().pictures?.latest()?.seq).toBe(3);
    expect(handle.getState()).toMatchObject({ phase: "live", firstFrame: true });
    // the return: the page went still, nothing more comes, and the screen is told of the newest
    hidden = false;
    for (const listener of [...fronts]) {
      listener();
    }
    expect(told).toEqual([3]);
    expect(drawn).toEqual([1, 3]);
    // nothing held is told twice
    for (const listener of [...fronts]) {
      listener();
    }
    expect(told).toEqual([3]);
  });

  it("counts a first picture that comes while the app is hidden: the view has its first frame and its picture, undrawn", async () => {
    const drawn: number[] = [];
    const t = chrome(undefined, { hidden: () => true, picture: (_run, each) => void drawn.push(each.seq) });
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
    await settle();
    Object.assign(t.sockets[0] ?? {}, { readyState: 1 });
    t.sockets[0]?.onopen?.({} as never);
    deliver(t, 0, new Uint8Array([7]));
    deliver(t, 0, control(false));
    deliver(t, 0, picture(1));
    expect(handle.getState()).toMatchObject({ phase: "live", firstFrame: true });
    expect(handle.getState().picture).toBeDefined();
    expect(handle.getState().pictures?.latest()?.seq).toBe(1);
    expect(drawn).toEqual([]);
  });

  it("keeps the view and its last picture when the link goes away: no ask, no end, and the screen says it is paused", async () => {
    const { t, handle } = await watching();
    handle.take();
    holding(t);
    expect(handle.getState()).toMatchObject({ holdsControl: true, wantsControl: true });
    say(t, 0, away);
    expect(handle.getState()).toMatchObject({ phase: "live", away: true, stale: true, holdsControl: true, wantsControl: true });
    expect(handle.getState().picture).toBeDefined();
    expect(opens(t)).toEqual(["open req-1 run-1"]);
    expect(t.chat.calls.filter((call) => call.startsWith("close"))).toEqual([]);
    expect(t.timers.some((timer) => !timer.cancelled)).toBe(false);
  });

  it("serves the same view again with one fresh handshake on the same connection: no view_open, no new connection, no take, and the shape said again", async () => {
    const { t, handle } = await watching();
    handle.take();
    holding(t);
    handle.viewport(390, 844);
    await vi.waitFor(() => expect(shapes(t, 0)).toHaveLength(1));
    const before = wrote(t, 0).length;
    const controls = t.chat.calls.filter((call) => call.startsWith("control")).length;
    say(t, 0, away);
    say(t, 0, back);
    await settle();
    // a fresh offer, from a fresh key, on the connection the view already has; the old key is wiped
    expect(t.made).toHaveLength(2);
    expect(t.made[0]?.dropped).toBe(true);
    expect(wrote(t, 0).slice(before)).toEqual([t.made[1]?.offer]);
    expect(t.sockets).toHaveLength(1);
    // the extension's reply opens the channel; its control note and a picture follow
    deliver(t, 0, new Uint8Array([7]));
    expect(handle.getState()).toMatchObject({ phase: "live", holdsControl: true, wantsControl: true });
    expect(handle.getState().away).toBeUndefined();
    deliver(t, 0, control(true));
    deliver(t, 0, picture(2));
    expect(handle.getState()).toMatchObject({ phase: "live", holdsControl: true, wantsControl: true, away: undefined, stale: false });
    expect(opens(t)).toEqual(["open req-1 run-1"]);
    expect(t.chat.calls.filter((call) => call.startsWith("control")).length).toBe(controls);
    // every channel open says the phone's shape again, whatever the extension kept (viewer-build-11): the tab is laid out for the phone on each attach
    expect(shapes(t, 0)).toHaveLength(2);
  });

  it("does the same for a second drop close behind the first, and for a drop in the middle of the handshake", async () => {
    const { t, handle } = await watching();
    for (let drop = 1; drop <= 3; drop++) {
      say(t, 0, away);
      say(t, 0, back);
      await settle();
      expect(t.made).toHaveLength(1 + drop);
      deliver(t, 0, new Uint8Array([7]));
      deliver(t, 0, control(false));
      deliver(t, 0, picture(1 + drop));
      expect(handle.getState()).toMatchObject({ phase: "live", away: undefined, stale: false });
    }
    // away again before the extension answered the offer: that offer reaches nobody, the next back makes a new one
    say(t, 0, away);
    say(t, 0, back);
    await settle();
    say(t, 0, away);
    expect(handle.getState()).toMatchObject({ phase: "live" });
    say(t, 0, back);
    await settle();
    expect(t.made).toHaveLength(6);
    deliver(t, 0, new Uint8Array([7]));
    deliver(t, 0, picture(9));
    expect(handle.getState()).toMatchObject({ phase: "live", away: undefined, stale: false });
    expect(opens(t)).toEqual(["open req-1 run-1"]);
    expect(t.sockets).toHaveLength(1);
  });

  it("is not lost while the link is away, however long the picture stands still; with no word from the edge it stays on its last picture, dimmed, never ended by a clock of its own", async () => {
    vi.useFakeTimers();
    try {
      for (const word of [true, false]) {
        let clock = 1_000_000;
        const t = chrome(undefined, { now: () => clock });
        const handle = t.views.use("run-1");
        t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
        await vi.advanceTimersByTimeAsync(0);
        t.sockets[0]?.onopen?.({} as never);
        deliver(t, 0, new Uint8Array([7]));
        deliver(t, 0, picture(1));
        if (word) {
          say(t, 0, away);
        }
        for (let second = 0; second < 40; second++) {
          clock += 1000;
          await vi.advanceTimersByTimeAsync(1000);
        }
        if (word) {
          expect(handle.getState()).toMatchObject({ phase: "live", away: true });
        } else {
          // whether the browser's link is alive is the edge's word alone: it has said nothing, so the view stands, dimmed, and nothing is closed or asked for
          expect(handle.getState()).toMatchObject({ phase: "live", stale: true });
          expect(t.chat.calls.filter((call) => call.startsWith("close") || call.startsWith("open req-2"))).toEqual([]);
        }
        expect(handle.getState().picture).toBeDefined();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for the view anew, as always, when the edge ends it after the grace: the picture goes, nothing is carried over", async () => {
    const { t, handle } = await watching();
    handle.take();
    holding(t);
    say(t, 0, away);
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
    expect(handle.getState()).toMatchObject({ phase: "ended", retrying: true, wantsControl: false, holdsControl: false, away: undefined });
    expect(handle.getState().picture).toBeUndefined();
    t.fire();
    expect(opens(t)).toEqual(["open req-1 run-1", "open req-2 run-1"]);
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-2") });
    await settle();
    t.sockets[1]?.onopen?.({} as never);
    deliver(t, 1, new Uint8Array([7]));
    deliver(t, 1, picture(1));
    expect(handle.getState()).toMatchObject({ phase: "live", firstFrame: true, retrying: false, wantsControl: false });
    expect(t.chat.calls.filter((call) => call.startsWith("control view-2"))).toEqual([]);
  });

  it("asks once more when the browser does not answer the fresh handshake, and the edge's late word of that end changes nothing", async () => {
    vi.useFakeTimers();
    try {
      const { t, handle } = await watching(() => vi.advanceTimersByTimeAsync(0));
      say(t, 0, away);
      say(t, 0, back);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.made).toHaveLength(2);
      // 8 seconds with no reply
      await vi.advanceTimersByTimeAsync(8100);
      expect(handle.getState()).toMatchObject({ phase: "ended", retrying: true });
      t.fire();
      expect(opens(t)).toHaveLength(2);
      const states: ViewState[] = [];
      handle.subscribe(() => states.push(handle.getState()));
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
      expect(states).toEqual([]);
      expect(handle.getState()).toMatchObject({ phase: "opening", retrying: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks once more when no key can be made for the fresh handshake", async () => {
    let calls = 0;
    const t = chrome(async () => {
      calls += 1;
      return calls === 1
        ? {
            sealed: {
              establish: () => ({ ok: true }),
              open: (m: Uint8Array) => ({ ok: true, payload: m }),
              seal: (p: Uint8Array) => ({ ok: true, message: p }),
              drop: () => undefined,
            } as never,
            offer: new Uint8Array([1]),
          }
        : undefined;
    });
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
    await settle();
    t.sockets[0]?.onopen?.({} as never);
    deliver(t, 0, new Uint8Array([7]));
    deliver(t, 0, picture(1));
    say(t, 0, away);
    say(t, 0, back);
    await settle();
    expect(handle.getState()).toMatchObject({ phase: "ended", retrying: true });
    t.fire();
    expect(opens(t)).toHaveLength(2);
  });

  it("ends the view on a text frame that is no word on the link, as it ends on any message it cannot read", async () => {
    const { t, handle } = await watching();
    say(t, 0, "hello");
    expect(handle.getState().phase).toBe("ended");
  });

  it("is over for a view that is the live one when the edge says it ended, as before", async () => {
    const { t, handle } = await watching();
    handle.take();
    holding(t);
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
    expect(handle.getState()).toMatchObject({ phase: "ended", wantsControl: false, retrying: false });
    expect(t.timers.some((timer) => !timer.cancelled)).toBe(false);
  });

  it("asks again, with no resume of the hold, when an edge that never pauses a view ends it as expired", async () => {
    const { t, handle } = await watching();
    handle.take();
    holding(t);
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
    expect(handle.getState()).toMatchObject({ phase: "ended", wantsControl: false, retrying: true });
    expect(handle.getState().picture).toBeUndefined();
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-2") });
    await settle();
    t.sockets[1]?.onopen?.({} as never);
    deliver(t, 1, new Uint8Array([7]));
    deliver(t, 1, picture(1));
    expect(t.chat.calls.filter((call) => call.startsWith("control view-2"))).toEqual([]);
  });

  describe("why the view ended", () => {
    it("keeps a window the person closed as that, asks for nothing by itself, and Watch again asks anew", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "window_gone" });
      expect(handle.getState()).toMatchObject({
        phase: "ended",
        endedBecause: "window_gone",
        retrying: false,
        holdsControl: false,
        wantsControl: false,
        sealedTo: "Bison",
      });
      expect(handle.getState().picture).toBeUndefined();
      t.fire();
      t.fire();
      expect(opens(t)).toEqual(["open req-1 run-1"]);
      handle.watch();
      expect(opens(t)).toHaveLength(2);
      expect(handle.getState()).toMatchObject({ phase: "opening", endedBecause: undefined });
    });

    it("asks again by itself when Chrome was closed, as for a lapsed view, and says why while it waits", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "chrome_exit" });
      expect(handle.getState()).toMatchObject({ phase: "ended", endedBecause: "chrome_exit", retrying: true, holdsControl: false, wantsControl: false });
      t.fire();
      expect(opens(t)).toEqual(["open req-1 run-1", "open req-2 run-1"]);
      expect(handle.getState().endedBecause).toBeUndefined();
      // no view comes: it is asked for again for as long as a screen shows it
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "unavailable" });
      expect(handle.getState()).toMatchObject({ phase: "refused", code: "unavailable", retrying: true });
      t.fire();
      expect(opens(t)).toHaveLength(3);
    });

    it("names every other end as it was told, a connection that closed as lost, and a task that ended as over", async () => {
      for (const reason of ["lost", "expired", "closed"] as const) {
        const { t, handle } = await watching();
        t.chat.tell({ kind: "view_end", view: "view-1", reason });
        expect(handle.getState().endedBecause, reason).toBe(reason);
      }
      const { t, handle } = await watching();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
      expect(handle.getState()).toMatchObject({ endedBecause: "ended", retrying: false });
    });

    it("says a view this device ended itself because the browser did not answer is a lost link", async () => {
      vi.useFakeTimers();
      try {
        const { t, handle } = await watching(() => vi.advanceTimersByTimeAsync(0));
        say(t, 0, away);
        say(t, 0, back);
        await vi.advanceTimersByTimeAsync(8100);
        expect(handle.getState()).toMatchObject({ phase: "ended", endedBecause: "lost", retrying: true });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("the phone's own link to a view drops with no word from anyone (a spontaneous drop)", () => {
    /** The phone's connection to the view closes under it, as a network blip does: the channel was open, nothing was said. */
    const dropped = (t: Rig, at = 0): void => {
      t.sockets[at]?.onclose?.({ code: 1006 } as never);
    };

    it("keeps a hold through the drop, as through a freeze: asks for the same view again without closing it, and never shows the hold gone", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      dropped(t);
      // the hold is the person's still (the edge parks a view they hold), the screen is on its way back, and the edge is not told to close the view
      expect(handle.getState()).toMatchObject({ phase: "ended", endedBecause: "lost", retrying: true, holdsControl: true, wantsControl: true });
      expect(t.chat.calls.filter((call) => call.startsWith("close"))).toEqual([]);
      t.fire();
      expect(handle.getState()).toMatchObject({ phase: "opening", holdsControl: true, wantsControl: true });
      expect(opens(t)).toHaveLength(2);
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      const socket = t.sockets[1];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
      deliver(t, 1, new Uint8Array([7]));
      deliver(t, 1, control(true));
      deliver(t, 1, picture(1));
      expect(handle.getState()).toMatchObject({ phase: "live", holdsControl: true, wantsControl: true, retrying: false });
      expect(wrote(t, 1).filter((bytes) => readUp(bytes)?.kind === "take")).toEqual([]);
    });

    it("asks again for a view that was only watched, too, and the edge's later word of that end changes nothing", async () => {
      const { t, handle } = await watching();
      dropped(t);
      expect(handle.getState()).toMatchObject({ phase: "ended", endedBecause: "lost", retrying: true });
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
      expect(handle.getState()).toMatchObject({ phase: "ended", endedBecause: "lost", retrying: true });
      t.fire();
      expect(opens(t)).toHaveLength(2);
    });

    it("tells the edge to end the view it parked when the screen is closed before the view came back", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      dropped(t);
      expect(t.chat.calls.filter((call) => call.startsWith("close"))).toEqual([]);
      handle.release();
      for (let n = 0; n < 4; n++) {
        t.fire();
      }
      expect(t.chat.calls.filter((call) => call.startsWith("close"))).toEqual(["close view-1"]);
    });

    it("is not lost when the view never opened", async () => {
      const t = chrome();
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      dropped(t);
      expect(handle.getState().endedBecause).toBeUndefined();
    });
  });

  describe("a view the connection's loss left with the edge (a resume)", () => {
    /** The connection to the edge closed under the held view, and the view is asked for again; the edge offers `view` (the same one, or another). */
    async function offeredAfterLoss(offered: string) {
      const rig = await watching();
      rig.handle.take();
      holding(rig.t);
      rig.t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      rig.t.fire();
      rig.t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer(offered) });
      await settle();
      const socket = rig.t.sockets[1];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
      return rig;
    }
    const takes = (t: Rig, at: number) => wrote(t, at).filter((bytes) => readUp(bytes)?.kind === "take");

    it("says no end to the Chrome when the connection's loss ends the view: an end is the person leaving, and the Chrome stops the page for it", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      const before = wrote(t, 0).length;
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      expect(wrote(t, 0).filter((bytes) => readUp(bytes)?.kind === "end")).toHaveLength(0);
      expect(wrote(t, 0)).toHaveLength(before);
      // the person leaving is another thing: it is said
      const left = await watching();
      left.handle.take();
      holding(left.t);
      left.handle.release();
      left.t.fire();
      expect(wrote(left.t, 0).filter((bytes) => readUp(bytes)?.kind === "end")).toHaveLength(1);
    });

    it("keeps the hold from the loss to the Chrome's report, and takes nothing again", async () => {
      const { t, handle } = await watching();
      handle.take();
      holding(t);
      const controls = t.chat.calls.filter((call) => call.startsWith("control")).length;
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      expect(handle.getState()).toMatchObject({ phase: "ended", endedBecause: "lost", retrying: true, holdsControl: true, wantsControl: true });
      t.fire();
      expect(handle.getState()).toMatchObject({ phase: "opening", holdsControl: true, wantsControl: true });
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      expect(handle.getState()).toMatchObject({ holdsControl: true, wantsControl: true });
      const socket = t.sockets[1];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
      deliver(t, 1, new Uint8Array([7]));
      // (the handshake is answered; the Chrome's own word of who holds is still to come)
      expect(handle.getState()).toMatchObject({ holdsControl: true, wantsControl: true });
      deliver(t, 1, control(true));
      deliver(t, 1, picture(1));
      expect(handle.getState()).toMatchObject({ phase: "live", holdsControl: true, wantsControl: true, retrying: false });
      expect(takes(t, 1)).toEqual([]);
      expect(t.chat.calls.filter((call) => call.startsWith("control")).length).toBe(controls);
    });

    it("drops the hold when the Chrome reports Sylo holds the view, and says nothing is being taken", async () => {
      const { t, handle } = await offeredAfterLoss("view-1");
      deliver(t, 1, new Uint8Array([7]));
      expect(handle.getState()).toMatchObject({ holdsControl: true });
      deliver(t, 1, control(false));
      deliver(t, 1, picture(1));
      expect(handle.getState()).toMatchObject({ phase: "live", holdsControl: false, wantsControl: false });
    });

    it("takes the holder from the run's held state on an offer for another view too: a run no longer held shows no hold, and nothing is taken", async () => {
      heldNow.value = false;
      const { t, handle } = await offeredAfterLoss("view-9");
      expect(handle.getState()).toMatchObject({ holdsControl: false, wantsControl: false });
      deliver(t, 1, new Uint8Array([7]));
      deliver(t, 1, control(false));
      deliver(t, 1, picture(1));
      expect(handle.getState()).toMatchObject({ phase: "live", holdsControl: false, wantsControl: false });
      expect(takes(t, 1)).toEqual([]);
    });

    it("lets the hold go when the view is refused and the run is no longer held, and when the screen goes", async () => {
      const refused = await watching();
      refused.handle.take();
      holding(refused.t);
      refused.t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      heldNow.value = false;
      refused.t.fire();
      refused.t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "chrome_offline" });
      expect(refused.handle.getState()).toMatchObject({ phase: "refused", holdsControl: false, wantsControl: false });

      const spent = await watching();
      spent.handle.take();
      holding(spent.t);
      spent.t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      expect(spent.handle.getState().holdsControl).toBe(true);
      spent.handle.release();
      spent.t.fire();
      expect(spent.handle.getState()).toMatchObject({ holdsControl: false, wantsControl: false });
    });

    it("keeps nothing of a cloud box's view but the ask for control it had, and nothing of a view the person only watched", async () => {
      const cloud = setup();
      const handle = cloud.views.use("run-1");
      handle.take();
      cloud.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      cloud.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      // (as before: the cloud's view is asked for again with the take, and holds nothing until the box says so)
      expect(handle.getState()).toMatchObject({ wantsControl: true, holdsControl: false });
      const { t, handle: watcher } = await watching();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      expect(watcher.getState()).toMatchObject({ holdsControl: false, wantsControl: false });
    });
  });

  // viewer-build-11 (Slice D): the hold is one lease at the edge, and the run's held state (`ViewParts.held`, the task's `control`) is what says who holds. The phone keeps no
  // memory of a hold of its own across a loss of its connection: it is reconnecting with the last holder, and the holder it shows once the view is offered is the run's.
  describe("reconnecting with the last holder (the lease is the edge's)", () => {
    const rig = () => chrome();
    const reopened = async (t: Rig, at: number, view = "view-1") => {
      t.fire();
      t.chat.tell({ kind: "view", requestId: `req-${at + 1}`, outcome: "offered", offer: sealedOffer(view) });
      await settle();
      const socket = t.sockets[at];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
    };
    const live = async () => {
      heldNow.value = true;
      const t = rig();
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      const socket = t.sockets[0];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
      deliver(t, 0, new Uint8Array([7]));
      deliver(t, 0, control(false));
      deliver(t, 0, picture(1));
      handle.take();
      holding(t);
      return { t, handle };
    };

    it("Own-socket loss while holding: the state is reconnecting from the loss to the first picture, never first-start connecting", async () => {
      const { t, handle } = await live();
      expect(handle.getState().reconnecting).toBeUndefined();
      t.sockets[0]?.onclose?.({ code: 1006 } as never);
      expect(handle.getState()).toMatchObject({ phase: "ended", retrying: true, reconnecting: true, holdsControl: true });
      t.fire();
      expect(handle.getState()).toMatchObject({ phase: "opening", reconnecting: true, holdsControl: true });
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      expect(handle.getState()).toMatchObject({ phase: "connecting", reconnecting: true, holdsControl: true });
      const socket = t.sockets[1];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
      deliver(t, 1, new Uint8Array([7]));
      deliver(t, 1, control(true));
      expect(handle.getState().reconnecting).toBe(true);
      deliver(t, 1, picture(2));
      expect(handle.getState()).toMatchObject({ phase: "live", holdsControl: true });
      expect(handle.getState().reconnecting).toBeUndefined();
    });

    // viewer-build-13 (D1): the picture a view kept while it reconnected was marked stale by the loss, and only the lost stream's own event could clear it
    it("is live, undimmed, with Take control's hold intact, from the first picture of the view that answers a loss of the phone's own link", async () => {
      const { t, handle } = await live();
      t.sockets[0]?.onclose?.({ code: 1006 } as never);
      expect(handle.getState().reconnecting).toBe(true);
      await reopened(t, 1);
      deliver(t, 1, new Uint8Array([7]));
      deliver(t, 1, control(true));
      deliver(t, 1, picture(2));
      const state = handle.getState();
      expect(state).toMatchObject({ phase: "live", holdsControl: true, firstFrame: true });
      expect(state.reconnecting).toBeUndefined();
      expect(state.stale).not.toBe(true);
      undimmed(state);
    });

    it("is live again after the edge says the view was lost and offers it again, and after a second loss before the first picture", async () => {
      const { t, handle } = await live();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      expect(handle.getState().reconnecting).toBe(true);
      await reopened(t, 1);
      deliver(t, 1, new Uint8Array([7]));
      deliver(t, 1, control(true));
      // the new stream's own silence is told, and a picture ends it
      t.sockets[1]?.onclose?.({ code: 1006 } as never);
      expect(handle.getState().reconnecting).toBe(true);
      await reopened(t, 2);
      deliver(t, 2, new Uint8Array([7]));
      deliver(t, 2, control(true));
      deliver(t, 2, picture(3));
      undimmed(handle.getState());
    });

    it("is live again after the browser's link is away, back, and dropped under the phone's own link in between", async () => {
      const { t, handle } = await live();
      say(t, 0, away);
      expect(handle.getState().away).toBe(true);
      t.sockets[0]?.onclose?.({ code: 1006 } as never);
      await reopened(t, 1);
      say(t, 1, away);
      say(t, 1, back);
      await settle();
      deliver(t, 1, new Uint8Array([7]));
      deliver(t, 1, control(true));
      deliver(t, 1, picture(5));
      undimmed(handle.getState());
    });

    // viewer-build-13: the hold's first picture of the new stretch is what the touches wait for
    it("takes no touch from the extension's word that the person holds until the first picture after it, then takes them", async () => {
      const t = rig();
      heldNow.value = false;
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      const socket = t.sockets[0];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
      deliver(t, 0, new Uint8Array([7]));
      deliver(t, 0, control(false));
      deliver(t, 0, picture(1));
      handle.take();
      holding(t);
      expect(handle.getState()).toMatchObject({ holdsControl: true, settling: true });
      deliver(t, 0, picture(2));
      expect(handle.getState().settling).toBeFalsy();
      expect(handle.getState().holdsControl).toBe(true);
    });

    it("a loss of the chat connection under a hold reads the same", async () => {
      const { t, handle } = await live();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      expect(handle.getState()).toMatchObject({ phase: "ended", retrying: true, reconnecting: true, holdsControl: true, wantsControl: true });
    });

    it("Offer with link away keeps holdsControl: the Chrome away note and a second loss of the phone's socket change nothing of the hold", async () => {
      const { t, handle } = await live();
      t.sockets[0]?.onclose?.({ code: 1006 } as never);
      await reopened(t, 1);
      // the edge says the Chrome link is away on the new /view connection: the person holds, and the screen says reconnecting
      say(t, 1, away);
      expect(handle.getState()).toMatchObject({ holdsControl: true, wantsControl: true, away: true, reconnecting: true });
      expect(handle.getState().phase).not.toBe("refused");
      // the phone's own socket drops again before the Chrome is back
      t.sockets[1]?.onclose?.({ code: 1006 } as never);
      expect(handle.getState()).toMatchObject({ holdsControl: true, reconnecting: true, retrying: true });
      await reopened(t, 2);
      expect(handle.getState()).toMatchObject({ holdsControl: true, reconnecting: true });
    });

    it("No task.resumed path: the holder shown once the view is offered is the run's held state, not the phone's memory", async () => {
      const { t, handle } = await live();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      // the lease ended while the phone was away: the run is not held any more
      heldNow.value = false;
      t.fire();
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      expect(handle.getState()).toMatchObject({ holdsControl: false, wantsControl: false });
      // and one the run still holds is held on the offer, before the Chrome says anything
      const again = await live();
      heldNow.value = true;
      again.t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      again.t.fire();
      again.t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-9") });
      await settle();
      expect(again.handle.getState()).toMatchObject({ holdsControl: true });
    });

    it("keeps reconnecting, with the hold, when the Chrome is offline and the run is held: the refusal is not shown as waiting for Chrome", async () => {
      const { t, handle } = await live();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      for (let n = 0; n < 6; n++) {
        t.fire();
        t.chat.tell({ kind: "view", requestId: `req-${n + 2}`, outcome: "refused", code: "chrome_offline" });
        expect(handle.getState()).toMatchObject({ retrying: true, reconnecting: true, holdsControl: true });
        expect(handle.getState().phase).not.toBe("refused");
        expect(handle.getState().code).toBeUndefined();
      }
    });

    it("shows a refusal with no lease as before: chrome_offline for a run that is not held waits for Chrome", async () => {
      const { t, handle } = await live();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
      heldNow.value = false;
      t.fire();
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "chrome_offline" });
      expect(handle.getState()).toMatchObject({ phase: "refused", code: "chrome_offline", holdsControl: false, wantsControl: false });
      expect(handle.getState().reconnecting).toBeUndefined();
    });

    it("a live view that ends keeps no frame of the page, for any reason the edge gives: a page that was paid on shows the typed card", async () => {
      for (const reason of ["expired", "window_gone", "chrome_exit", "ended", "closed"] as const) {
        const { t, handle } = await live();
        expect(handle.getState().picture, reason).toBeDefined();
        t.chat.tell({ kind: "view_end", view: "view-1", reason });
        expect(handle.getState().phase, reason).toBe("ended");
        expect(handle.getState().picture, reason).toBeUndefined();
        expect(handle.getState().pictures?.latest(), reason).toBeUndefined();
      }
    });

    it("keeps no frame when the phone's own connection is lost under a view nobody holds, or the screen lets the view go", async () => {
      heldNow.value = false;
      const watched = await watching();
      watched.t.sockets[0]?.onclose?.({ code: 1006 } as never);
      expect(watched.handle.getState().picture).toBeUndefined();
      const left = await watching();
      left.handle.release();
      for (let n = 0; n < 4; n++) {
        left.t.fire();
      }
      expect(left.handle.getState().picture).toBeUndefined();
    });

    it("keeps its last picture, dimmed, while a held view reconnects, and drops it when the lease really ends or the asks end", async () => {
      const { t, handle } = await live();
      t.sockets[0]?.onclose?.({ code: 1006 } as never);
      expect(handle.getState()).toMatchObject({ phase: "ended", reconnecting: true, holdsControl: true });
      expect(handle.getState().picture).toBeDefined();
      // the Chrome being offline under the hold is still reconnecting: the picture stays
      t.fire();
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "chrome_offline" });
      expect(handle.getState().picture).toBeDefined();
      // the lease ended while the phone was away: refused with no hold is the end, and the frame goes with it
      heldNow.value = false;
      t.fire();
      t.chat.tell({ kind: "view", requestId: "req-3", outcome: "refused", code: "chrome_offline" });
      expect(handle.getState()).toMatchObject({ phase: "refused", reconnecting: undefined });
      expect(handle.getState().picture).toBeUndefined();
      // or the edge says the held view ended
      heldNow.value = true;
      const ended = await live();
      ended.t.sockets[0]?.onclose?.({ code: 1006 } as never);
      expect(ended.handle.getState().picture).toBeDefined();
      ended.t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
      expect(ended.handle.getState().picture).toBeUndefined();
    });

    it("a view another device of the person took over ends as closed there: no line that Sylo has the browser again", async () => {
      const { t, handle } = await live();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "closed" });
      expect(handle.getState()).toMatchObject({ phase: "ended", holdsControl: false, wantsControl: false });
      expect(handle.getState().tookBack).toBeUndefined();
      expect(handle.getState().retrying).not.toBe(true);
    });

    it("says the person's hold is over when the edge ends the held view (the lease lapsed), once: no reconnecting, and tookBack for the screen's one line", async () => {
      const { t, handle } = await live();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
      expect(handle.getState()).toMatchObject({ phase: "ended", holdsControl: false, wantsControl: false, tookBack: true });
      // a hold the person never had says nothing
      const watcher = await watching();
      watcher.t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
      expect(watcher.handle.getState().tookBack).toBeUndefined();
    });
  });

  describe("the shape asked for with the view", () => {
    it("goes with the ask for a view of the person's own Chrome once the screen knows it, whole points, and not with the first ask before it", async () => {
      const { t, handle } = await watching();
      expect(opens(t)).toEqual(["open req-1 run-1"]);
      handle.viewport(390.4, 700.6);
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
      t.fire();
      expect(opens(t)).toEqual(["open req-1 run-1", "open req-2 run-1 390x701"]);
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "chrome_offline" });
      handle.watch();
      expect(opens(t).at(-1)).toBe("open req-3 run-1 390x701");
    });

    // viewer-diag-3 N2: the shape is a fact of the screen, handed to `use` before the first ask, whether or not the run's update has named a host yet.
    it("goes with the very first ask for the view when the screen gave its stage to use, before any update names the run's host", () => {
      const t = setup();
      t.views.use("run-1", "deliberate", { width: 390.4, height: 700.6 });
      expect(t.chat.calls.filter((call) => call.startsWith("open"))).toEqual(["open req-1 run-1 390x701"]);
    });

    // viewer-diag-3 N6: the edge knows no such task (it ended while this device was away): nothing is held for it, in the view or in the task's row.
    it("clears the hold the view wanted, and tells the task's row, when the edge answers that no such task is there", async () => {
      const gone: string[] = [];
      const t = setup(undefined, undefined, { gone: (runId) => void gone.push(runId) });
      const handle = t.views.use("run-1");
      handle.take();
      expect(handle.getState().wantsControl).toBe(true);
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "not_found" });
      await settle();
      expect(handle.getState()).toMatchObject({ wantsControl: false, holdsControl: false });
      expect(gone).toEqual(["run-1"]);
    });

    // The edge reads it for a task in the person's own Chrome only (and ignores it for the cloud's box, which takes its shape from a view that holds control): the app
    // does not guess which a run is before its update names the host.
    it("is said with every ask once the screen knows it, whichever browser the run is in: the edge passes it on for the person's own Chrome only", async () => {
      const t = setup();
      const handle = t.views.use("run-1");
      handle.viewport(390, 700);
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
      await settle();
      t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
      t.fire();
      expect(t.chat.calls.filter((call) => call.startsWith("open"))).toEqual(["open req-1 run-1", "open req-2 run-1 390x700"]);
    });
  });

  describe("the shape of the picture", () => {
    it("is said once when the channel opens, to a watcher as to a holder, and again only when it changes", async () => {
      const t = chrome();
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
      await settle();
      const socket = t.sockets[0];
      if (socket !== undefined) {
        Object.assign(socket, { readyState: 1 });
      }
      socket?.onopen?.({} as never);
      // asked for before the channel is open: kept, not lost
      handle.viewport(390, 700);
      deliver(t, 0, new Uint8Array([7]));
      expect(shapes(t, 0)).toEqual([]);
      // the extension says it takes one (this view holds nothing): the shape the screen asked for goes now
      deliver(t, 0, control(false));
      expect(shapes(t, 0)).toEqual([{ kind: "shape", width: 390, height: 700 }]);
      // the same shape again, a take, a hand-back: nothing more
      handle.viewport(390, 700);
      handle.take();
      deliver(t, 0, picture(1));
      deliver(t, 0, control(true));
      handle.giveBack();
      deliver(t, 0, control(false));
      handle.viewport(390, 700);
      expect(shapes(t, 0)).toHaveLength(1);
      // a turn of the phone is a new shape
      handle.viewport(844, 390);
      expect(shapes(t, 0)).toHaveLength(2);
      expect(shapes(t, 0)[1]).toEqual({ kind: "shape", width: 844, height: 390 });
    });

    it("is not said to an extension that never said it takes one", async () => {
      const { t, handle } = await watching();
      deliver(t, 0, encodeDown({ kind: "control", control: "sylo", gestures: true }));
      handle.viewport(500, 900);
      expect(shapes(t, 0).filter((shape) => shape?.kind === "shape" && shape.width === 500)).toEqual([]);
    });
  });

  it("stops at once for each reason their Chrome gives, with no asks to come, and Watch again asks anew", async () => {
    // (no lease: the run is not held, so `chrome_offline` is the Chrome's word and nothing is kept reconnecting)
    heldNow.value = false;
    for (const code of ["no_window", "chrome_refused"]) {
      const t = chrome();
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code });
      expect(handle.getState(), code).toMatchObject({ phase: "refused", code, retrying: false, chrome: "Chrome on Bison" });
      t.fire();
      expect(opens(t), code).toHaveLength(1);
      handle.watch();
      expect(opens(t), code).toHaveLength(2);
      expect(handle.getState().phase).toBe("opening");
    }
  });

  // The edge's `chrome_offline` is its word for "no Chrome of theirs is linked now". A screen that shows the view asks again for as long as it shows it: the host
  // list flipping from offline to online is one way to learn Chrome is back, never the only one, and a count of asks says nothing about a computer that is asleep.
  describe("a view turned down chrome_offline", () => {
    it("is asked for again with no change of the host list, for as long as a screen shows it, and plays when it is offered", async () => {
      heldNow.value = false;
      const t = chrome();
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "chrome_offline" });
      for (let n = 1; n <= 30; n++) {
        expect(handle.getState(), `before ask ${n + 1}`).toMatchObject({ phase: "refused", code: "chrome_offline" });
        t.fire();
        expect(opens(t), `after wait ${n}`).toHaveLength(n + 1);
        t.chat.tell({ kind: "view", requestId: `req-${n + 1}`, outcome: "refused", code: "chrome_offline" });
      }
      t.fire();
      t.chat.tell({ kind: "view", requestId: "req-32", outcome: "offered", offer: sealedOffer("view-9") });
      await settle();
      expect(handle.getState().phase).toBe("connecting");
    });

    it("keeps its refusal on the screen while it is asked for again, so the words do not flicker with every ask", () => {
      heldNow.value = false;
      const t = chrome();
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "chrome_offline" });
      t.fire();
      expect(opens(t)).toHaveLength(2);
      expect(handle.getState()).toMatchObject({ phase: "refused", code: "chrome_offline" });
    });

    it("says it is connecting while the host list shows that Chrome online, and that it is waiting while the list shows it away", () => {
      heldNow.value = false;
      const t = chrome();
      const handle = t.views.use("run-1");
      t.chat.online = true;
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "chrome_offline" });
      expect(handle.getState()).toMatchObject({ phase: "refused", code: "chrome_offline", retrying: true });
      t.chat.online = false;
      t.chat.changed();
      expect(handle.getState()).toMatchObject({ phase: "refused", code: "chrome_offline", retrying: false });
      // the host list says it is back: the view is asked for at once
      t.chat.online = true;
      t.chat.changed();
      expect(handle.getState().phase).toBe("opening");
    });

    it("stops asking when no screen shows the view, and Watch asks anew", () => {
      heldNow.value = false;
      const t = chrome();
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "chrome_offline" });
      handle.release();
      t.fire();
      t.fire();
      expect(opens(t)).toHaveLength(1);
    });
  });

  // A Chrome that is linked and does not answer the view is `unavailable` (the edge no longer calls it offline): it is asked for again as long as a screen shows it.
  it("asks again for ever when their linked Chrome did not answer, the way a view of the cloud's box starting is asked for", () => {
    heldNow.value = false;
    const t = chrome();
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" });
    for (let n = 1; n <= 25; n++) {
      expect(handle.getState().retrying, `ask ${n}`).toBe(true);
      t.fire();
      expect(opens(t), `ask ${n}`).toHaveLength(n + 1);
      t.chat.tell({ kind: "view", requestId: `req-${n + 1}`, outcome: "refused", code: "unavailable" });
    }
  });

  it("asks again when the view lapses and their Chrome does not answer, and Watch again asks anew without waiting", async () => {
    const { t, handle } = await watching();
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
    // the linked Chrome does not answer: the ask is turned down as unavailable, and it is asked for again while the screen shows it
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "unavailable" });
    expect(handle.getState()).toMatchObject({ phase: "refused", code: "unavailable", retrying: true, sealedTo: "Bison" });
    t.fire();
    expect(opens(t)).toHaveLength(3);
    t.chat.tell({ kind: "view", requestId: "req-3", outcome: "refused", code: "unavailable" });
    const asked = opens(t).length;
    handle.watch();
    expect(opens(t)).toHaveLength(asked + 1);
    expect(handle.getState().phase).toBe("opening");
    t.chat.tell({ kind: "view", requestId: `req-${asked + 1}`, outcome: "offered", offer: sealedOffer("view-9") });
    await settle();
    expect(handle.getState().phase).toBe("connecting");
  });

  // The screen's shape belongs to the screen, not to one stream; a view asked for anew (after an expiry, a loss, Watch again) must say it.
  it("says the screen's shape on a view asked for anew, though the screen did not change", async () => {
    const { t, handle } = await watching();
    handle.viewport(390, 700);
    expect(shapes(t, 0)).toEqual([{ kind: "shape", width: 390, height: 700 }]);
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "expired" });
    t.fire();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: sealedOffer("view-2") });
    await settle();
    const socket = t.sockets[1];
    if (socket !== undefined) {
      Object.assign(socket, { readyState: 1 });
    }
    socket?.onopen?.({} as never);
    deliver(t, 1, new Uint8Array([7]));
    deliver(t, 1, control(false));
    deliver(t, 1, picture(1));
    expect(shapes(t, 1)).toEqual([{ kind: "shape", width: 390, height: 700 }]);
  });

  // A held view whose link stalls (no close, so no word from the edge) is not ended by the phone's own clock: it keeps the hold.
  it("a held view is not ended by twenty seconds of silence the edge said nothing about", async () => {
    vi.useFakeTimers();
    try {
      let clock = 1_000_000;
      const t = chrome(undefined, { now: () => clock });
      const handle = t.views.use("run-1");
      t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
      await vi.advanceTimersByTimeAsync(0);
      t.sockets[0]?.onopen?.({} as never);
      deliver(t, 0, new Uint8Array([7]));
      deliver(t, 0, control(false));
      deliver(t, 0, picture(1));
      handle.take();
      deliver(t, 0, control(true));
      for (let second = 0; second < 20; second++) {
        clock += 1000;
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect({
        phase: handle.getState().phase,
        wantsControl: handle.getState().wantsControl,
        closes: t.chat.calls.filter((c) => c.startsWith("close")),
      }).toEqual({
        phase: "live",
        wantsControl: true,
        closes: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });
  // The task has no window yet (another works in the first, or its own was let go of): the edge's record changes when the task next calls and the chat changes
  // with it, so a view turned down `no_window` is asked for at the chat's next change, not only on a Chrome that was seen coming back (it never left).
  it("asks again at the task's own next update after a no_window, spaced, with no count to run out, and not at another change of the chat", () => {
    let clock = 1_000_000;
    const t = chrome(undefined, { now: () => clock });
    const handle = t.views.use("run-1");
    t.chat.online = true;
    t.chat.changed();
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "no_window" });
    const asked = opens(t).length;
    // another change of the chat (another task's steps) asks nothing either, however late
    clock += 2500;
    t.chat.changed();
    expect(opens(t)).toHaveLength(asked);
    t.chat.updated("run-1");
    expect(opens(t)).toHaveLength(asked + 1);
    expect(handle.getState().phase).toBe("opening");
    // refused again: an update inside the gap asks nothing then, and is asked on once the gap has passed
    t.chat.tell({ kind: "view", requestId: `req-${asked + 1}`, outcome: "refused", code: "no_window" });
    t.chat.updated("run-1");
    expect(opens(t)).toHaveLength(asked + 1);
    clock += 2500;
    t.chat.changed();
    expect(opens(t)).toHaveLength(asked + 2);
    // no count ends it: a screen that shows the view asks at the task's pace (one ask for each update, no sooner than the gap) for as long as it shows it
    for (let ask = 0; ask < 30; ask += 1) {
      t.chat.tell({ kind: "view", requestId: `req-${opens(t).length}`, outcome: "refused", code: "no_window" });
      clock += 2500;
      t.chat.updated("run-1");
    }
    expect(opens(t)).toHaveLength(asked + 2 + 30);
  });

  it("does not ask again for a task that is over when its Chrome comes back", async () => {
    const { t } = await watching();
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
    const asked = opens(t).length;
    t.chat.online = true;
    t.chat.changed();
    t.fire();
    expect(opens(t)).toHaveLength(asked);
  });

  it("stops saying it is taking control when the extension refuses", async () => {
    const { t, handle } = await watching();
    handle.take();
    expect(handle.getState()).toMatchObject({ wantsControl: true, holdsControl: false });
    deliver(t, 0, encodeDown({ kind: "control", control: "sylo", gestures: true, shape: true, refused: true }));
    expect(handle.getState()).toMatchObject({ wantsControl: false, holdsControl: false });
  });

  it("says the screen's shape to the first view of a screen that told it before any view was open", async () => {
    const t = chrome();
    const handle = t.views.use("run-1");
    handle.viewport(390, 700);
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: sealedOffer("view-1") });
    await settle();
    const socket = t.sockets[0];
    if (socket !== undefined) {
      Object.assign(socket, { readyState: 1 });
    }
    socket?.onopen?.({} as never);
    deliver(t, 0, new Uint8Array([7]));
    deliver(t, 0, control(false));
    expect(shapes(t, 0)).toEqual([{ kind: "shape", width: 390, height: 700 }]);
  });
});

// What the app's grace in the background asks of the views (core/app-presence.ts, features/chat/browser/live/live.ts): they close first, with the connection's
// goodbye, and a view that was live is asked for again the moment the connection takes views again, with no reopen timer (an app in the background has none that run).
describe("the views through a trip to the background", () => {
  /** A cloud view brought up to live, as a phone sees it, on `setup`'s fakes. */
  async function liveView(parts: Partial<ViewParts> = {}) {
    const peers: (Peer & { connectionState: string })[] = [];
    const t = setup(undefined, undefined, {
      ...parts,
      peer: () => {
        const peer = {
          connectionState: "new",
          remoteDescription: null,
          localDescription: null,
          ontrack: null,
          ondatachannel: null,
          onicecandidate: null,
          onconnectionstatechange: null,
          setRemoteDescription: async () => undefined,
          createAnswer: async () => ({ type: "answer", sdp: "answer-sdp" }),
          setLocalDescription: async () => undefined,
          addIceCandidate: async () => undefined,
          getStats: async () => new Map(),
          close: () => undefined,
        } as Peer & { connectionState: string };
        peers.push(peer);
        return peer;
      },
    });
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    const socket = t.sockets.at(-1);
    const say = (event: string, payload?: unknown) => socket?.onmessage?.({ data: JSON.stringify({ event, payload }) });
    say("system/init", { session_id: "me", control_host: { has_host: false } });
    say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const peer = peers.at(-1);
    if (peer === undefined) {
      throw new Error("no peer");
    }
    peer.connectionState = "connected";
    peer.onconnectionstatechange?.({});
    expect(handle.getState().phase).toBe("live");
    return { t, handle, socket };
  }

  it("marks each step from the view's socket to its peer, by name alone, for the stream that is the view's own", async () => {
    const marks: string[] = [];
    const { handle, socket } = await liveView({ trace: (name, runId) => void marks.push(`${name} ${runId}`) });
    expect(handle.getState().phase).toBe("live");
    socket?.onopen?.({} as never);
    // liveView said init, provide and connected, in that order, with the socket's opening after: the marks keep the order they happened in
    expect(marks.filter((mark) => /^(view:socket|neko:|peer:)/.test(mark))).toEqual([
      "neko:init run-1",
      "neko:provide run-1",
      "peer:connected run-1",
      "view:socket run-1",
    ]);
  });

  const Uri = "data:image/jpeg;base64,AAAA";
  beforeEach(() => forgetLastFrames());
  afterEach(() => forgetLastFrames());

  /** A cloud view brought up to a stream that has drawn (its `toURL` is "stream-1"), with the frame read as `read` says. */
  async function drawnView(read: (url: string) => Promise<string | null>, skip: (runId: string) => boolean = () => false) {
    const asked: [string, string][] = [];
    const keep = keepFrameFrom(
      read,
      () => 1_000,
      skip,
      () => undefined,
    );
    const peers: (Peer & { connectionState: string })[] = [];
    const t = setup(undefined, undefined, {
      framesFromStats: true,
      keepFrame: (runId, source, why) => {
        asked.push([runId, "stream" in source ? source.stream : ""]);
        keep(runId, source, why);
      },
      peer: () => {
        const peer = {
          connectionState: "new",
          remoteDescription: null,
          localDescription: null,
          ontrack: null,
          ondatachannel: null,
          onicecandidate: null,
          onconnectionstatechange: null,
          setRemoteDescription: async () => undefined,
          createAnswer: async () => ({ type: "answer", sdp: "answer-sdp" }),
          setLocalDescription: async () => undefined,
          addIceCandidate: async () => undefined,
          getStats: async () => new Map([["in", { type: "inbound-rtp", kind: "video", framesDecoded: 1 }]]),
          close: () => undefined,
        } as Peer & { connectionState: string };
        peers.push(peer);
        return peer;
      },
    });
    const handle = t.views.use("run-1");
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    const socket = t.sockets.at(-1);
    const say = (event: string, payload?: unknown) => socket?.onmessage?.({ data: JSON.stringify({ event, payload }) });
    say("system/init", { session_id: "me", control_host: { has_host: false } });
    say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const peer = peers.at(-1);
    if (peer === undefined) {
      throw new Error("no peer");
    }
    peer.connectionState = "connected";
    peer.onconnectionstatechange?.({});
    // biome-ignore lint/style/useNamingConvention: react-native-webrtc's own method.
    peer.ontrack?.({ track: { kind: "video" }, streams: [{ toURL: () => "stream-1" }] });
    await settle();
    t.fire();
    await settle();
    expect(handle.getState().firstFrame).toBe(true);
    expect(asked).toEqual([]);
    return { t, handle, socket, asked };
  }

  it("keeps the frame of a drawn stream the foreground loses, and it stands through the paths that clear reconnecting and the reopen the connection cannot serve", async () => {
    const { t, handle, socket, asked } = await drawnView(async () => Uri);
    // the link drops with the app in front (no grace, no closeAll): the stream that had drawn leaves, and its frame is read once
    socket?.onclose?.({ code: 1006 });
    await settle();
    expect(asked).toEqual([["run-1", "stream-1"]]);
    expect(handle.getState()).toMatchObject({ phase: "ended", reconnecting: true, firstFrame: false });
    expect(lastFrameOf("run-1", 2_000)).toEqual({ uri: Uri, at: 1_000 });
    // the chat stops taking views and the reopen runs: the view is `unsupported`, the picture is still held
    t.chat.takesViews = false;
    t.fire();
    expect(handle.getState().phase).toBe("unsupported");
    expect(lastFrameOf("run-1", 2_000)).toBeDefined();
    // a refusal while it is asked for again lets the hold go (reconnecting is cleared), which is not an end: the frame is still held
    t.chat.takesViews = true;
    t.chat.changed();
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "unavailable" });
    expect(handle.getState().reconnecting).toBeUndefined();
    expect(lastFrameOf("run-1", 2_000)).toEqual({ uri: Uri, at: 1_000 });
  });

  it("reads the frame of every stream that has drawn as the app goes to the background, and none of a pay run", async () => {
    const reads: string[] = [];
    const { t, asked } = await drawnView(async (url) => {
      reads.push(url);
      return Uri;
    });
    t.views.keepDrawn();
    await settle();
    expect(asked).toEqual([["run-1", "stream-1"]]);
    expect(lastFrameOf("run-1", 2_000)).toEqual({ uri: Uri, at: 1_000 });
    // the frame taken in the background stands when the stream is lost next, though the read when it leaves comes back empty (a read takes the entry out)
    const gone = await drawnView(async () => null);
    keepLastFrame("run-1", Uri, 500);
    gone.t.views.keepDrawn();
    gone.socket?.onclose?.({ code: 1006 });
    await settle();
    expect(lastFrameOf("run-1", 2_000)).toEqual({ uri: Uri, at: 500 });
    forgetLastFrames();
    const pay = await drawnView(
      async () => Uri,
      (runId) => runId === "run-1",
    );
    pay.t.views.keepDrawn();
    await settle();
    expect(pay.asked).toEqual([["run-1", "stream-1"]]);
    expect(lastFrameOf("run-1", 2_000)).toBeUndefined();
  });

  it("forgets the frame at the end of the task, also when its read was still out, and not at a hold let go", async () => {
    let answer: (uri: string | null) => void = () => undefined;
    const { t, asked } = await drawnView(() => new Promise<string | null>((resolve) => (answer = resolve)));
    // the app goes to the background: the frame is being taken; then the edge's word that the task is over comes, before the take answers
    t.views.keepDrawn();
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
    answer(Uri);
    await settle();
    expect(lastFrameOf("run-1", 2_000)).toBeUndefined();
    // the stream that is let go of by the end of the task is not read at all
    expect(asked).toHaveLength(1);
    // the edge no longer knows the task: it is over too
    const second = await drawnView(async () => Uri);
    second.socket?.onclose?.({ code: 1006 });
    await settle();
    expect(lastFrameOf("run-1", 2_000)).toBeDefined();
    second.t.chat.takesViews = true;
    second.t.chat.changed();
    second.t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "not_found" });
    expect(lastFrameOf("run-1", 2_000)).toBeUndefined();
  });

  it("closes every view with its goodbye, drops the hold, and keeps a view that was live reconnecting for the stage to stand on", async () => {
    const { t, handle } = await liveView();
    handle.take();
    expect(handle.getState().wantsControl).toBe(true);
    t.views.closeAll();
    expect(t.chat.calls).toContain("close view-1");
    expect(handle.getState()).toMatchObject({ phase: "ended", wantsControl: false, holdsControl: false, reconnecting: true, retrying: true });
    // nothing is asked for by a timer while the app is away: the connection's return asks
    t.fire();
    expect(t.chat.calls.filter((call) => call.startsWith("open "))).toEqual(["open req-1 run-1"]);
  });

  it("says nothing to the edge, and keeps nothing reconnecting, for a view that was never live", () => {
    const t = setup();
    const handle = t.views.use("run-1");
    t.views.closeAll();
    expect(t.chat.calls.filter((call) => call.startsWith("close"))).toEqual([]);
    expect(handle.getState().reconnecting).toBeUndefined();
  });

  it("names the tasks a screen holds a view for, which the app asks a picture of as it goes to the background", async () => {
    const { t } = await liveView();
    expect(t.views.heldRuns()).toEqual(["run-1"]);
    t.views.closeAll();
    expect(t.views.heldRuns()).toEqual([]);
  });

  it("is reconnecting when the stream of a live view drops, never for one that never played", async () => {
    const { t, handle, socket } = await liveView();
    socket?.onclose?.({ code: 1006 });
    expect(handle.getState()).toMatchObject({ phase: "ended", reconnecting: true, retrying: true });
    const first = setup();
    const never = first.views.use("run-1");
    first.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: offer("view-1") });
    await settle();
    first.sockets.at(-1)?.onclose?.({ code: 1006 });
    expect(never.getState().reconnecting).toBeUndefined();
    expect(t.chat.calls.filter((call) => call.startsWith("open "))).toHaveLength(1);
  });

  it("asks for a reconnecting view in the tick the connection takes views again, with no reopen wait and the tries from the start", async () => {
    const { t, handle, socket } = await liveView();
    // the app is in the background: the system takes the sockets, and the view's reopen timer is one that does not run
    socket?.onclose?.({ code: 1006 });
    t.chat.takesViews = false;
    t.chat.changed();
    expect(handle.getState().reconnecting).toBe(true);
    expect(t.chat.calls.filter((call) => call.startsWith("open "))).toEqual(["open req-1 run-1"]);
    // the person is back: the chat's welcome is the only event, and the view is asked for in that same tick (the fake `later` is never fired)
    t.chat.takesViews = true;
    t.chat.changed();
    expect(t.chat.calls.filter((call) => call.startsWith("open "))).toEqual(["open req-1 run-1", "open req-2 run-1"]);
    expect(handle.getState()).toMatchObject({ phase: "opening", reconnecting: true });
  });

  it("lets go of the phone's kept frame of a task whose view ended because the task or its box is over, and of none for a view that merely dropped", async () => {
    const { t, handle } = await liveView();
    keepLastFrame("run-1", "data:image/jpeg;base64,AAAA", 1);
    t.chat.tell({ kind: "view_end", view: "view-1", reason: "lost" });
    expect(lastFrameOf("run-1", 2)).toBeDefined();
    handle.release();
    const second = await liveView();
    keepLastFrame("run-1", "data:image/jpeg;base64,AAAA", 1);
    second.t.chat.tell({ kind: "view_end", view: "view-1", reason: "ended" });
    expect(lastFrameOf("run-1", 2)).toBeUndefined();
  });

  it("tells the app's presence at every change of whether a screen holds a view, from every path: the keeper's word is never stale", async () => {
    // what the presence pushes to the keeper is `holdsScreen()` as it stood at the last `holding` call
    let told: boolean | undefined;
    let views: BrowserViews | undefined;
    const sampled = (): boolean | undefined => told;
    const parts = {
      holding: () => {
        told = views?.holdsScreen();
      },
    };
    const { t, handle, socket } = await liveView(parts);
    views = t.views;
    // (the view was brought up before `views` was known here: the next change says it again)
    const agree = (step: string): void => {
      expect([step, sampled()]).toEqual([step, t.views.holdsScreen()]);
    };
    // the screen's own release, a loss, the app's goodbye, the connection's return and its re-ask, a refusal, and the release again
    socket?.onclose?.({ code: 1006 });
    agree("the stream was lost");
    t.views.closeAll();
    expect(t.views.holdsScreen()).toBe(false);
    agree("the grace ended");
    t.chat.takesViews = false;
    t.chat.changed();
    t.chat.takesViews = true;
    t.chat.changed();
    expect(t.views.holdsScreen()).toBe(true);
    agree("the connection took views again and the view was asked for");
    t.chat.tell({ kind: "view", requestId: "req-2", outcome: "refused", code: "unavailable" } as never);
    agree("the view was refused");
    handle.release();
    agree("the screen let go");
    const again = t.views.use("run-1");
    agree("a screen came back");
    again.release();
    agree("it let go again");
  });

  describe("the one spare view socket opened at the return (capability view_late_session)", () => {
    const joinFrame = JSON.stringify({ type: "join", session: "s".repeat(43) });
    const open = (socket: ViewSocket | undefined): void => {
      if (socket !== undefined) {
        (socket as { readyState: number }).readyState = 1;
        socket.onopen?.({});
      }
    };
    const held = { url: "wss://edge.example.com/view", token: "held" };

    /** A cloud view that was live, the app's grace over (`closeAll`), the chat saying `view_late_session` with a token in hand. */
    async function away(marks: string[] = []) {
      const made = await liveView({ trace: (name, runId) => void marks.push(`${name}${runId === undefined ? "" : ` ${runId}`}`) });
      made.t.chat.lateViewsSaid = true;
      made.t.chat.held = held;
      made.t.views.closeAll();
      return made;
    }

    it("opens one socket with the token alone in the tick of the return, takes the view_open without a second, and joins at once on the offer", async () => {
      const marks: string[] = [];
      const { t, handle } = await away(marks);
      const before = t.sockets.length;
      t.views.resume();
      expect(t.sockets).toHaveLength(before + 1);
      expect(t.protocols[before]).toEqual(["sylo.view", "sylo.bearer.held"]);
      expect(marks).toContain("view:spare");
      // resumed twice in a row opens no second
      t.views.resume();
      expect(t.sockets).toHaveLength(before + 1);
      // the connection is back and takes views: the view is asked for, and the spare is its early socket
      t.chat.opensViewEarly = true;
      t.chat.takesViews = false;
      t.chat.changed();
      t.chat.takesViews = true;
      t.chat.changed();
      expect(t.chat.calls.filter((call) => call.startsWith("open "))).toEqual(["open req-1 run-1", "open req-2 run-1"]);
      await settle();
      expect(t.sockets).toHaveLength(before + 1);
      expect(marks.filter((mark) => mark.startsWith("view:early"))).toEqual(["view:early run-1"]);
      open(t.sockets[before]);
      expect(t.sent[before]).toEqual([]);
      t.chat.tell({ kind: "view", requestId: "req-2", outcome: "offered", offer: { ...offer("view-2"), ice: [], pictures: true } });
      await settle();
      expect(t.sockets).toHaveLength(before + 1);
      expect(t.sent[before]).toEqual([joinFrame]);
      expect(handle.getState().phase).not.toBe("ended");
    });

    it("opens none after a short trip (no closeAll), with no token in hand, when the welcome did not say the capability, or for a sealed task", async () => {
      const short = await liveView();
      short.t.chat.lateViewsSaid = true;
      short.t.chat.held = held;
      const shortBefore = short.t.sockets.length;
      short.t.views.resume();
      expect(short.t.sockets).toHaveLength(shortBefore);

      const bare = await away();
      bare.t.chat.held = undefined;
      const bareBefore = bare.t.sockets.length;
      bare.t.views.resume();
      expect(bare.t.sockets).toHaveLength(bareBefore);

      const mute = await away();
      mute.t.chat.lateViewsSaid = false;
      const muteBefore = mute.t.sockets.length;
      mute.t.views.resume();
      expect(mute.t.sockets).toHaveLength(muteBefore);

      // (a task of the person's own Chrome: the run names a host, its view is sealed and presents nothing on the cloud's connection)
      const sealed = await liveView();
      sealed.t.chat.hosts.set("run-1", "grant-1");
      sealed.t.chat.lateViewsSaid = true;
      sealed.t.chat.held = held;
      const sealedBefore = sealed.t.sockets.length;
      sealed.t.views.closeAll();
      sealed.t.views.resume();
      expect(sealed.t.sockets).toHaveLength(sealedBefore);
    });

    it("is wanted once: a second return, and one after the app went to the background again, open none", async () => {
      const { t } = await away();
      const before = t.sockets.length;
      t.views.resume();
      t.views.resume();
      expect(t.sockets).toHaveLength(before + 1);
      const hidden = await away();
      const hiddenBefore = hidden.t.sockets.length;
      hidden.t.views.hide();
      hidden.t.views.resume();
      expect(hidden.t.sockets).toHaveLength(hiddenBefore);
    });

    it("is closed when no view_open takes it within EARLY_VIEW_MS, and at sign-out", async () => {
      const lapsed = await away();
      const before = lapsed.t.sockets.length;
      lapsed.t.views.resume();
      const close = vi.spyOn(lapsed.t.sockets[before] as ViewSocket, "close");
      expect(lapsed.t.timers.some((timer) => timer.ms === EARLY_VIEW_MS && !timer.cancelled)).toBe(true);
      lapsed.t.fire();
      expect(close).toHaveBeenCalled();

      const out = await away();
      const outBefore = out.t.sockets.length;
      out.t.views.resume();
      const closeOut = vi.spyOn(out.t.sockets[outBefore] as ViewSocket, "close");
      out.t.views.dispose();
      expect(closeOut).toHaveBeenCalled();
    });
  });
});

describe("a cloud view's connection opened with the request (capability view_late_session)", () => {
  const joinFrame = JSON.stringify({ type: "join", session: "s".repeat(43) });
  const open = (socket: ViewSocket | undefined): void => {
    if (socket !== undefined) {
      (socket as { readyState: number }).readyState = 1;
      socket.onopen?.({});
    }
  };

  it("is created when view_open is sent with no session in its upgrade, and presents the offer's session as its first message once the offer comes", async () => {
    const t = setup();
    t.chat.opensViewEarly = true;
    t.views.use("run-1");
    await settle();
    expect(t.chat.calls[0]).toBe("open req-1 run-1");
    // before any offer: the socket exists, with the token alone
    expect(t.sockets).toHaveLength(1);
    expect(t.protocols[0]).toEqual(["sylo.view", "sylo.bearer.token"]);
    open(t.sockets[0]);
    expect(t.sent[0]).toEqual([]);
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), ice: [], pictures: true } });
    await settle();
    // the stream took that very socket and said the session on it; no second one was made
    expect(t.sockets).toHaveLength(1);
    expect(t.sent[0]).toEqual([joinFrame]);
    expect(t.timers.some((timer) => timer.ms === EARLY_VIEW_MS && !timer.cancelled)).toBe(false);
  });

  it("says the session when the socket opens after the offer", async () => {
    const t = setup();
    t.chat.opensViewEarly = true;
    t.views.use("run-1");
    await settle();
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), ice: [], pictures: true } });
    await settle();
    expect(t.sockets).toHaveLength(1);
    expect(t.sent[0]).toEqual([]);
    open(t.sockets[0]);
    expect(t.sent[0]).toEqual([joinFrame]);
  });

  it("is not made without the capability: the socket is created after the offer, with the session in its upgrade, and says nothing first", async () => {
    const t = setup();
    t.views.use("run-1");
    await settle();
    expect(t.chat.calls[0]).toBe("open req-1 run-1");
    expect(t.sockets).toHaveLength(0);
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), ice: [], pictures: true } });
    await settle();
    expect(t.sockets).toHaveLength(1);
    expect(t.protocols[0]).toEqual(["sylo.view", "sylo.bearer.token", `sylo.viewer.${"s".repeat(43)}`]);
    open(t.sockets[0]);
    expect(t.sent[0]).toEqual([]);
  });

  it("is not made for a view of the person's own Chrome, which is sealed", async () => {
    const t = setup();
    t.chat.opensViewEarly = true;
    t.chat.hosts.set("run-1", "grant-1");
    t.views.use("run-1");
    await settle();
    expect(t.sockets).toHaveLength(0);
  });

  it("is closed when the view is refused, when the offer is for another view, and when no offer comes in 10 seconds", async () => {
    const refused = setup();
    refused.chat.opensViewEarly = true;
    refused.views.use("run-1");
    await settle();
    const closeRefused = vi.spyOn(refused.sockets[0] as ViewSocket, "close");
    refused.chat.tell({ kind: "view", requestId: "req-1", outcome: "refused", code: "unavailable" } as never);
    expect(closeRefused).toHaveBeenCalled();

    const lapsed = setup();
    lapsed.chat.opensViewEarly = true;
    lapsed.views.use("run-1");
    await settle();
    const closeLapsed = vi.spyOn(lapsed.sockets[0] as ViewSocket, "close");
    expect(lapsed.timers.some((timer) => timer.ms === EARLY_VIEW_MS)).toBe(true);
    lapsed.fire();
    expect(closeLapsed).toHaveBeenCalled();
    // an offer after that opens a socket of its own, with the session in the upgrade
    lapsed.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), ice: [], pictures: true } });
    await settle();
    expect(lapsed.sockets).toHaveLength(2);
    expect(lapsed.protocols[1]).toEqual(["sylo.view", "sylo.bearer.token", `sylo.viewer.${"s".repeat(43)}`]);
  });

  it("is made again after the offer, with the session in the upgrade, when it died before the offer", async () => {
    const t = setup();
    t.chat.opensViewEarly = true;
    t.views.use("run-1");
    await settle();
    t.sockets[0]?.onclose?.({ code: 1006 });
    t.chat.tell({ kind: "view", requestId: "req-1", outcome: "offered", offer: { ...offer("view-1"), ice: [], pictures: true } });
    await settle();
    expect(t.sockets).toHaveLength(2);
    expect(t.protocols[1]).toEqual(["sylo.view", "sylo.bearer.token", `sylo.viewer.${"s".repeat(43)}`]);
  });
});
