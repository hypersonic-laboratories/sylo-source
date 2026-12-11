// The signed-in build's adapter (./live.ts), run as the screens run it: its hooks called again after each change, over the real routines
// core and the core's own hooks, with a fake chat and a fake device under them. What a press on the designed list or card reaches, and what
// the list then says, is read from here; nothing draws.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ListedRoutine, RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { SocketLike } from "@/core/chat/connection";
import type { RoutineCardView, RoutineEvent } from "@/core/chat/store";
import type { CancelSent, Prepared, RoutineDevice } from "@/core/routines/routine-device";

import { ChatStore } from "../../core/chat/store";
import { type RoutinesChat, RoutinesCore } from "../../core/routines/routines-core";
import { deviceZone } from "../../core/routines/words";
import { newPressRest } from "../chat/cards/rest";
import { ECHO_MS, useLiveCards, useLiveRoutines } from "./live";
import { cardFace, changedNote, changedTitle, type DockEntry, dockEntries, drawnRoutine, drawnRoutines, REST_MS, restedAnswer, STOP_GRACE_MS } from "./model";

// A screen's hooks, kept between calls as React keeps them: state and refs by the order they are asked for, effects run after each
// call when what they depend on changed. `open` starts a screen afresh (its own state gone, as a sheet closed and opened again).
const screen = vi.hoisted(() => ({
  cells: [] as unknown[],
  at: 0,
  queued: [] as { run: () => unknown; deps: readonly unknown[] | undefined }[],
  effects: [] as { deps: readonly unknown[] | undefined; undo: unknown }[],
  session: { chat: undefined as unknown, routines: undefined as unknown },
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T>(first: T | (() => T)) => {
    const at = screen.at++;
    if (!(at in screen.cells)) screen.cells[at] = typeof first === "function" ? (first as () => T)() : first;
    const set = (next: T | ((before: T) => T)) => {
      screen.cells[at] = typeof next === "function" ? (next as (before: T) => T)(screen.cells[at] as T) : next;
    };
    return [screen.cells[at] as T, set];
  },
  useRef: <T>(first: T) => {
    const at = screen.at++;
    if (!(at in screen.cells)) screen.cells[at] = { current: first };
    return screen.cells[at] as { current: T };
  },
  useMemo: <T>(make: () => T) => make(),
  useEffect: (run: () => unknown, deps?: readonly unknown[]) => {
    screen.queued.push({ run, deps });
  },
  useSyncExternalStore: <T>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
}));
// live.ts names these by the app's alias, which only the app's bundler knows
vi.mock("@/core/routines/use-routines", () => import("../../core/routines/use-routines"));
vi.mock("@/session/session", () => ({
  useSession: <T>(pick: (state: typeof screen.session) => T) => pick(screen.session),
}));

/** Calls the screen's hooks once more and runs the effects whose dependencies changed. */
function draw<T>(hooks: () => T): T {
  screen.at = 0;
  screen.queued = [];
  const shown = hooks();
  screen.queued.forEach(({ run, deps }, at) => {
    const had = screen.effects[at];
    const isSame = had?.deps !== undefined && deps !== undefined && deps.length === had.deps.length && deps.every((dep, i) => Object.is(dep, had.deps?.[i]));
    if (isSame) return;
    if (typeof had?.undo === "function") had.undo();
    screen.effects[at] = { deps, undo: run() };
  });
  return shown;
}

/** The screen closes: its effects are undone and its own state is gone. */
function close(): void {
  for (const effect of screen.effects) {
    if (typeof effect.undo === "function") effect.undo();
  }
  screen.cells = [];
  screen.effects = [];
}

const HERE = deviceZone() ?? "UTC";
const NOW = new Date(2026, 9, 12, 9, 41).getTime();
const HOUR = 3_600_000;
const ROOT = "r".repeat(43);

function listed(routine: string, change: Partial<ListedRoutine> = {}): ListedRoutine {
  return {
    routine,
    title: "Morning brief",
    schedule: { tz: HERE, at: [420], days: [1, 2, 3, 4, 5] },
    scopes: [{ scope: "core", epoch: 1 }],
    root: ROOT,
    intent: ROOT,
    exp: NOW + 300 * 24 * HOUR,
    state: "active",
    next: NOW + HOUR,
    ...change,
  };
}

function card(cardId: string): RoutineCardFrame {
  return { type: "card", cardId, kind: "routine", state: "open", schedule: { tz: HERE, at: [420] }, scopes: ["core"], expires: NOW + HOUR };
}

/** A signed-in session: the chat as the core and its hooks read it, and a device whose cancel the test settles. */
function signIn(options: { readonly cancel?: () => Promise<CancelSent>; readonly hasCore?: boolean; readonly takesRoutineRunEnd?: boolean } = {}) {
  const sent: string[] = [];
  const runs: string[] = [];
  const cancelled: string[] = [];
  const listeners = new Set<(event: RoutineEvent) => void>();
  let cards: RoutineCardView[] = [];
  let routines: RoutinesFrame | undefined;
  let pausing = new Map<string, boolean>();
  const chat: RoutinesChat = {
    ...(options.takesRoutineRunEnd === undefined ? {} : { takesRoutineRunEnd: options.takesRoutineRunEnd }),
    getSnapshot: () => ({ routineCards: cards, routines }),
    runRoutine: (routine, requestId) => {
      sent.push(`run ${routine}`);
      runs.push(requestId);
    },
    // like the real chat: the intent goes only for the reading of the card it holds
    signRoutine: (cardId, intent, reading) => {
      const held = cards.find((each) => each.card.cardId === cardId);
      if (held?.reading === undefined || held.reading !== reading) return false;
      sent.push(`sign ${cardId} ${intent}`);
      return true;
    },
    declineRoutine: (cardId) => sent.push(`decline ${cardId}`),
    renewRoutine: (routine) => sent.push(`renew ${routine}`),
    pauseRoutine: (routine, paused) => {
      sent.push(`pause ${routine} ${paused}`);
      pausing = new Map([...pausing, [routine, paused]]);
    },
    onRoutines: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const device: RoutineDevice = {
    sign: async (asked) => ({ ok: true, intent: `intent-${asked.cardId}`, id: "id", routine: "made", deposited: true }),
    signTask: async () => ({ ok: false, code: "no_device" }),
    renew: async () => ({ ok: false, code: "no_device" }),
    signApp: async () => ({ ok: false, code: "no_device" }),
    signEdit: async () => ({ ok: false, code: "no_device" }),
    needsRenewal: () => false,
    redeposit: async () => true,
    cancel: (target) => {
      cancelled.push("routine" in target ? target.routine : "an intent");
      return (options.cancel ?? (async () => "recorded"))();
    },
    resendCancels: async () => undefined,
    hasSigned: async () => true,
    hasLoginsEpoch: async () => false,
    readAllowances: async () => undefined,
  };
  screen.session.chat = {
    subscribe: () => () => undefined,
    getSnapshot: () => ({ routineCards: cards, routineReceipts: [], routines, routinesPausing: pausing }),
  } as unknown as ChatStore;
  screen.session.routines = options.hasCore === false ? undefined : new RoutinesCore(chat, device);
  const tell = (event: RoutineEvent) => {
    for (const listener of listeners) listener(event);
  };
  return {
    sent,
    cancelled,
    /** Your Sylo's answer to the latest run now asked, and later its end. */
    answered: (outcome: "started" | "refused", code?: string) =>
      tell({ kind: "routine_run", requestId: runs.at(-1) ?? "", outcome, ...(code === undefined ? {} : { code }) }),
    ended: (routine: string, ended: "done" | "failed" | "stopped" | "too_late", said: boolean) => tell({ kind: "routine_run_end", routine, ended, said }),
    wait: (...frames: readonly RoutineCardFrame[]) => {
      cards = frames.map((each) => ({ card: each, reading: `reading-of-${each.cardId}`, answer: { kind: "none" } }));
    },
    list: (list: readonly ListedRoutine[]) => {
      routines = { type: "routines", routines: [...list] };
      pausing = new Map([...pausing].filter(([routine, to]) => list.find((each) => each.routine === routine)?.state !== (to ? "paused" : "active")));
    },
  };
}

const routinesNow = () => draw(() => useLiveRoutines(NOW, "Sylo"));
const rowNow = () => routinesNow().view.groups[0]?.rows[0];
/** Lets what the core awaits (the device) settle. */
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  close();
  screen.session.chat = undefined;
  screen.session.routines = undefined;
  vi.useRealTimers();
});

describe("Tasks' Routines, as a signed-in build reads them", () => {
  test("a confirmed stop reaches the routines core once, and the row says it is stopping", async () => {
    const session = signIn({ cancel: () => new Promise<CancelSent>(() => undefined) });
    session.list([listed("stop-reaches-core")]);
    routinesNow().stop("stop-reaches-core");
    await settle();
    expect(session.cancelled).toEqual(["stop-reaches-core"]);
    expect(rowNow()).toMatchObject({ status: "Deleting…", detail: { action: null, canStop: false } });
  });

  test("a stop that didn't go through says so by itself once its grace has passed, and pausing it then is a plain pause", async () => {
    const session = signIn({ cancel: async () => "failed" });
    session.list([listed("stop-fails")]);
    routinesNow().stop("stop-fails");
    await settle();
    expect(rowNow()?.status).toBe("Deleting…");
    // nobody touches the screen: its own timer reads the clock again when the grace is up
    vi.advanceTimersByTime(STOP_GRACE_MS + 100);
    expect(rowNow()).toMatchObject({
      status: "Deleting hasn't gone through yet. Try again.",
      statusTone: "problem",
      detail: { action: "pause", canStop: true },
    });
    routinesNow().pause("stop-fails");
    expect(session.sent).toEqual(["pause stop-fails true"]);
    expect(rowNow()).toMatchObject({ status: "Pausing…", statusTone: "quiet" });
  });

  // Two stops in flight: the screen's timer waited on the newest one's grace, so the older one said nothing of failing until the newer one's grace
  // was up too, as much as fifteen seconds late.
  test("of two stops asked apart, the first that didn't go through says so when its own grace has passed", async () => {
    const session = signIn({ cancel: async () => "failed" });
    session.list([listed("stop-first"), listed("stop-second", { title: "Evening digest" })]);
    const row = (id: string) =>
      routinesNow()
        .view.groups.flatMap((group) => group.rows)
        .find((each) => each.id === id);
    // each press draws the screen again, as React does when the stops it watches change
    routinesNow().stop("stop-first");
    await settle();
    expect(row("stop-first")?.status).toBe("Deleting…");
    vi.advanceTimersByTime(10_000);
    routinesNow().stop("stop-second");
    await settle();
    expect(row("stop-second")?.status).toBe("Deleting…");
    vi.advanceTimersByTime(STOP_GRACE_MS - 10_000 + 100);
    expect(row("stop-first")?.status).toBe("Deleting hasn't gone through yet. Try again.");
    expect(row("stop-second")?.status).toBe("Deleting…");
    vi.advanceTimersByTime(10_000);
    expect(row("stop-second")?.status).toBe("Deleting hasn't gone through yet. Try again.");
  });

  test("Your Sylo closed mid-stop and opened again still knows the stop was asked, and says so when it didn't go through", async () => {
    let fail: (how: CancelSent) => void = () => undefined;
    const session = signIn({
      cancel: () =>
        new Promise<CancelSent>((done) => {
          fail = done;
        }),
    });
    session.list([listed("stop-then-close")]);
    routinesNow().stop("stop-then-close");
    await settle();
    expect(rowNow()?.status).toBe("Deleting…");
    close();
    fail("failed");
    await settle();
    vi.advanceTimersByTime(STOP_GRACE_MS + 60_000);
    // opened again: the routine is still listed, and the person who held to stop it is told, not shown it running as if nothing was asked
    expect(rowNow()).toMatchObject({ status: "Deleting hasn't gone through yet. Try again.", statusTone: "problem", detail: { canStop: true } });
  });

  test("a stop that went through is forgotten with its routine", async () => {
    const session = signIn();
    session.list([listed("stop-lands"), listed("stays", { title: "Evening digest" })]);
    routinesNow().stop("stop-lands");
    await settle();
    session.list([listed("stays", { title: "Evening digest" })]);
    expect(routinesNow().view.groups[0]?.rows.map((row) => row.id)).toEqual(["stays"]);
    // were it ever listed again, it would not carry a stop nobody is waiting on
    session.list([listed("stop-lands"), listed("stays", { title: "Evening digest" })]);
    vi.advanceTimersByTime(STOP_GRACE_MS + 100);
    expect(rowNow()?.statusTone).toBe("quiet");
  });

  test("a double tap on Pause pauses once: the second tap, on the button that has just turned to Resume, asks nothing", () => {
    const session = signIn();
    session.list([listed("double-tap")]);
    routinesNow().pause("double-tap");
    expect(rowNow()).toMatchObject({ status: "Pausing…", detail: { action: "resume" } });
    vi.advanceTimersByTime(120);
    routinesNow().resume("double-tap");
    expect(session.sent).toEqual(["pause double-tap true"]);
    expect(rowNow()?.status).toBe("Pausing…");
    // a resume the person means, a moment later, goes
    vi.advanceTimersByTime(ECHO_MS);
    routinesNow().resume("double-tap");
    expect(session.sent).toEqual(["pause double-tap true", "pause double-tap false"]);
  });

  test("two routines paused one after the other are both paused", () => {
    const session = signIn();
    session.list([listed("first"), listed("second", { title: "Evening digest" })]);
    routinesNow().pause("first");
    routinesNow().pause("second");
    expect(session.sent).toEqual(["pause first true", "pause second true"]);
  });

  test("a routine that came with Sylo is listed with the routines and can be paused and stopped like any", () => {
    const session = signIn();
    session.list([listed("ordinary"), listed("the-default", { title: "Heads-up", origin: "default", look: true })]);
    const rows = routinesNow().view.groups.flatMap((group) => group.rows);
    expect(rows.map((row) => row.id)).toEqual(expect.arrayContaining(["ordinary", "the-default"]));
    expect(rows.find((row) => row.id === "the-default")?.detail).toMatchObject({ action: "pause", canStop: true });
  });

  // Owner-1682: the web page has a chat and no routines core. It lists the same routines (and the requests waiting), but nothing on it can be pressed to no effect.
  test("a device with a chat and no routines core lists the routines read-only, and its presses reach nothing", () => {
    const session = signIn({ hasCore: false });
    session.list([listed("no-core"), listed("the-default", { title: "Heads-up", origin: "default", look: true })]);
    session.wait(card("card-1"));
    const source = routinesNow();
    expect(source.view.status).toBe("ready");
    const rows = source.view.groups.flatMap((group) => group.rows);
    expect(rows.map((row) => row.id).sort()).toEqual(["no-core", "the-default", "waiting:card-1"]);
    expect(rows.find((row) => row.id === "no-core")?.detail).toMatchObject({ action: null, canStop: false, canEdit: false });
    expect(rows.find((row) => row.id === "waiting:card-1")?.waiting).toEqual({ cardId: "card-1", canOpen: false });
    source.pause("no-core");
    source.stop("no-core");
    source.runNow("no-core");
    expect(rows.find((row) => row.id === "no-core")?.detail?.canRun).toBe(false);
    expect(session.sent).toEqual([]);
    expect(session.cancelled).toEqual([]);
  });

  test("Run now reaches the routines core once, and the page follows it: asking, running, then how it ended, until the next run starts a new line", async () => {
    const session = signIn({ takesRoutineRunEnd: true });
    session.list([listed("run-it")]);
    expect(rowNow()?.detail).toMatchObject({ canRun: true });
    expect(rowNow()?.detail?.run).toBeUndefined();
    routinesNow().runNow("run-it");
    expect(session.sent).toEqual(["run run-it"]);
    expect(rowNow()?.detail?.run).toEqual({ state: "asking" });
    // a second press while it waits sends nothing more
    routinesNow().runNow("run-it");
    expect(session.sent).toEqual(["run run-it"]);
    session.answered("started");
    await settle();
    expect(rowNow()?.detail?.run).toEqual({ state: "running" });
    session.ended("run-it", "done", false);
    expect(rowNow()?.detail?.run).toEqual({ state: "ended", ended: "done", said: false });
    routinesNow().runNow("run-it");
    expect(rowNow()?.detail?.run).toEqual({ state: "asking" });
  });

  test("a run refused says why, and a server that will not say when it ended leaves the line at started", async () => {
    const session = signIn({ takesRoutineRunEnd: false });
    session.list([listed("run-refused"), listed("run-quiet")]);
    const rows = () => routinesNow().view.groups.flatMap((group) => group.rows);
    const detail = (id: string) => rows().find((row) => row.id === id)?.detail;
    routinesNow().runNow("run-refused");
    session.answered("refused", "unavailable");
    await settle();
    expect(detail("run-refused")?.run).toEqual({ state: "refused", code: "unavailable" });
    routinesNow().runNow("run-quiet");
    session.answered("started");
    await settle();
    expect(detail("run-quiet")?.run).toEqual({ state: "started" });
  });

  test("a routine that is stopping, or is the inbox watch, cannot be run now from its page", () => {
    const session = signIn();
    session.list([listed("going", { state: "stopping" }), listed("watching", { watch: true }), listed("fine")]);
    const rows = routinesNow().view.groups.flatMap((group) => group.rows);
    const canRun = Object.fromEntries(rows.map((row) => [row.id, row.detail?.canRun]));
    expect(canRun).toEqual({ going: false, watching: false, fine: true });
  });
});

describe("the routine cards, as a signed-in build reads them", () => {
  test("Sign and Not now go to the routines core, which signs before it sends", async () => {
    const session = signIn();
    session.wait(card("card-1"), card("card-2"));
    const source = draw(() => useLiveCards());
    expect(source.canAnswer).toBe(true);
    expect(source.cards.map((each) => each.cardId)).toEqual(["card-1", "card-2"]);
    source.sign("card-1", source.cards[0]?.reading);
    await settle();
    source.decline("card-2");
    expect(session.sent).toEqual(["sign card-1 intent-card-1", "decline card-2"]);
  });

  test("a device with no routines core can't answer, and says so to the card", () => {
    const session = signIn({ hasCore: false });
    session.wait(card("card-1"));
    const source = draw(() => useLiveCards());
    expect(source.canAnswer).toBe(false);
    expect(source.cards).toHaveLength(1);
    source.sign("card-1", source.cards[0]?.reading);
    source.decline("card-1");
    expect(session.sent).toEqual([]);
  });
});

/** A WebSocket that never touches the network: the test feeds it your Sylo's frames and reads what the app wrote. */
class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    this.sent.push(decoded.frame);
  }

  close(): void {
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

/**
 * The designed card over the real chat and the real routines core: your Sylo's frames come in through a socket, the dock's cards are read
 * through `useLiveCards` and shaped by `cardFace`, and a press is what the card's button does with the face it was drawn on.
 */
async function realChat(options: { readonly whileSigning?: () => void } = {}) {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => `msg-${++next}`,
    random: () => 0.5,
    now: () => NOW,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive({ type: "welcome", minor: 4, latestSeq: 0 }, { type: "presence", state: "needs-you", since: NOW }, { type: "pong" });
  /** Every card this device's key was asked to sign a routine for. */
  const signedCards: RoutineCardFrame[] = [];
  const device: RoutineDevice = {
    sign: async (asked): Promise<Prepared> => {
      signedCards.push(asked);
      options.whileSigning?.();
      return { ok: true, intent: "aW50ZW50", id: "id", routine: "made", deposited: true };
    },
    signTask: async () => ({ ok: false, code: "no_device" }),
    renew: async () => ({ ok: false, code: "no_device" }),
    signApp: async () => ({ ok: false, code: "no_device" }),
    signEdit: async () => ({ ok: false, code: "no_device" }),
    needsRenewal: () => false,
    redeposit: async () => true,
    cancel: async () => "recorded",
    resendCancels: async () => undefined,
    hasSigned: async () => true,
    hasLoginsEpoch: async () => false,
    readAllowances: async () => undefined,
  };
  screen.session.chat = store;
  screen.session.routines = new RoutinesCore(store, device);
  /** The dock's cards as they'd be drawn now: each card's face, and the press its buttons make. */
  const drawn = () => {
    const source = draw(() => useLiveCards());
    return source.cards.map((shown) => {
      const face = cardFace(shown, "Sylo", source.canAnswer);
      return {
        face,
        // RoutineCard draws Sign only on a face that can be signed, and presses it with that face's reading
        sign: face.canAnswer && face.canSign ? () => source.sign(face.cardId, face.reading) : undefined,
        notNow: face.canAnswer ? () => source.decline(face.cardId) : undefined,
      };
    });
  };
  const only = () => {
    const cards = drawn();
    expect(cards).toHaveLength(1);
    return cards[0] as ReturnType<typeof drawn>[number];
  };
  /**
   * The dock as the screen wires it (RoutineDock): the entries it keeps, each waiting card's answers handed over through the dock's rest,
   * and the waiting cards noted as drawn after the draw, as the dock's effect notes them.
   */
  const rest = newPressRest();
  let entries: readonly DockEntry[] | null = null;
  const docked = () => {
    const source = draw(() => useLiveCards());
    entries = dockEntries(entries, source.cards, source.receipts, Date.now());
    const cards = entries
      .filter((entry) => entry.outcome === null)
      .map((entry) => {
        const face = cardFace(entry.card, "Sylo", source.canAnswer);
        const as = drawnRoutine(entry.card);
        const sign = restedAnswer(rest, as, Date.now, source.sign);
        const decline = restedAnswer(rest, as, Date.now, source.decline);
        return {
          face,
          sign: face.canAnswer && face.canSign ? () => sign(face.cardId, face.reading) : undefined,
          notNow: face.canAnswer ? () => decline(face.cardId) : undefined,
        };
      });
    rest.drew(drawnRoutines(entries), Date.now());
    return cards;
  };
  /** The connection drops and the next one opens: its sync shows `frames`. */
  const reconnect = async (...frames: ServerFrame[]) => {
    sockets.at(-1)?.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const next = sockets.at(-1) as FakeSocket;
    next.accept();
    next.receive({ type: "welcome", minor: 4, latestSeq: 0 }, { type: "presence", state: "needs-you", since: NOW }, ...frames, { type: "pong" });
    return next;
  };
  const answers = () => sockets.flatMap((each) => each.sent).filter((frame) => frame.type === "routine_intent" || frame.type === "decline");
  return { store, socket, signedCards, drawn, only, docked, rest, reconnect, answers };
}

describe("the designed routine card, over the real chat", () => {
  const asked: ServerFrame = card("card-1");
  /** The same id, still open, reading more: what a server in the wrong hands would send to swap a routine under a card. */
  const swapped: ServerFrame = { ...card("card-1"), scopes: ["connectors", "core"] };

  test("Sign on the card as drawn signs that card's schedule and scopes, and sends the intent once", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    const shown = t.only();
    expect(shown.face).toMatchObject({ when: "Every day at 7:00 AM", canSign: true, reading: expect.any(String) });
    shown.sign?.();
    await settle();
    expect(t.signedCards).toEqual([asked]);
    expect(t.answers()).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-1" }]);
    expect(t.only().face).toMatchObject({ busy: "sign", line: { tone: "quiet", text: "Approved. Sending it…" } });
  });

  test("a card that names an app, as an older edge opened one, is never drawn in the thread, and nothing is signed for it", async () => {
    const t = await realChat();
    // the frame is the card's own plus the member an app's card carried: the wire's strict schema takes no such card, so the dock never holds it
    t.socket.onmessage?.({ data: encodeServerFrame(asked).replace(/}$/, ',"app":{"id":"usage","run":"refresh"}}') });
    expect(t.drawn()).toEqual([]);
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
    t.socket.receive(asked);
    expect(t.only().face).toMatchObject({ canSign: true });
  });

  test("a routine swapped under a drawn card is never signed: not by a press on the card as drawn, not by any press after", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    const before = t.only();
    // no close in between: the id, still open, comes again reading more, and the finger lands on the Sign that was drawn
    t.socket.receive(swapped);
    before.sign?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
    const after = t.only();
    expect(after.face).toMatchObject({ title: changedTitle(), changed: changedNote(), when: "", zone: "", reads: [], lasts: "", waits: "", canSign: false });
    expect(after.face.reading).toBeUndefined();
    // the changed card has no Sign to press, and the old one's still signs nothing
    expect(after.sign).toBeUndefined();
    before.sign?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
  });

  test("a changed card takes the no alone, sent once, and becomes its declined receipt with nothing of the routine on it", async () => {
    const t = await realChat();
    t.socket.receive(asked, swapped);
    const shown = t.only();
    expect(shown.sign).toBeUndefined();
    const waiting = dockEntries(null, draw(() => useLiveCards()).cards, [], NOW);
    shown.notNow?.();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
    // on its way, the button waits with it; and a second press, on the card as it was drawn or as it is drawn now, sends no second
    const sending = t.only();
    expect(sending.face).toMatchObject({ busy: "decline", canSign: false, line: { tone: "quiet", text: "Saying no…" } });
    expect(sending.sign).toBeUndefined();
    shown.notNow?.();
    sending.notNow?.();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
    t.socket.receive({ ...swapped, state: "declined" } as ServerFrame);
    const source = draw(() => useLiveCards());
    expect(source.cards).toEqual([]);
    const [entry] = dockEntries(waiting, source.cards, source.receipts, NOW + 1000);
    if (entry === undefined) throw new Error("the card left without a word");
    const receipt = cardFace(entry.card, "Sylo", true, entry.outcome);
    expect(receipt.outcome).toBe("declined");
    expect(receipt.receipts.declined).toBe("You said not now. Nothing was signed.");
    expect(receipt.reads).toEqual([]);
    expect(t.answers()).toHaveLength(1);
    expect(t.signedCards).toEqual([]);
  });

  test("a press with a stale reading signs nothing: the card withdrawn and asked again under its id, between the paint and the press", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    const before = t.only();
    t.socket.receive({ ...asked, state: "closed" } as ServerFrame, swapped);
    before.sign?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
    const after = t.only();
    expect(before.face.reads).toHaveLength(1);
    expect(after.face.reads).toHaveLength(2);
    expect(after.face.reading).not.toBe(before.face.reading);
    expect(after.face.line).toEqual({ tone: "problem", text: "This changed after your yes, so nothing was set up. Read it again, then answer." });
    // answered on what it reads now, it is signed as that card
    after.sign?.();
    await settle();
    expect(t.signedCards).toEqual([swapped]);
    expect(t.answers()).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-1" }]);
  });

  test("the same card sent again, as a sync sends it, stays signable from the card as first drawn", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    const before = t.only();
    t.socket.receive(asked, asked);
    expect(t.only().face.reading).toBe(before.face.reading);
    before.sign?.();
    await settle();
    expect(t.signedCards).toEqual([asked]);
    expect(t.answers()).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-1" }]);
  });

  test("a card that changes while its deposit is being put: what was signed is the card that was drawn, and the intent isn't sent", async () => {
    const t = await realChat({ whileSigning: () => t.socket.receive(swapped) });
    t.socket.receive(asked);
    t.only().sign?.();
    await settle();
    expect(t.signedCards).toEqual([asked]);
    expect(t.answers()).toEqual([]);
    expect(t.only().face).toMatchObject({ title: changedTitle(), canSign: false });
  });

  test("a card withdrawn and asked again under its id while its deposit is being put: the first card's intent isn't sent under the second", async () => {
    const t = await realChat({ whileSigning: () => t.socket.receive({ ...asked, state: "closed" } as ServerFrame, swapped) });
    t.socket.receive(asked);
    const before = t.only();
    before.sign?.();
    await settle();
    // what was signed is the card that was drawn; the card now under the id reads more, and no intent went out under it
    expect(t.signedCards).toEqual([asked]);
    expect(t.answers()).toEqual([]);
    const after = t.only();
    expect(after.face.reads).toHaveLength(2);
    expect(after.face.reading).not.toBe(before.face.reading);
    expect(after.face).toMatchObject({ canSign: true, busy: null });
    expect(after.face.line).toEqual({ tone: "problem", text: "This changed after your yes, so nothing was set up. Read it again, then answer." });
  });

  test("a card withdrawn while its deposit is being put gets no intent, and nothing is on its way after", async () => {
    const t = await realChat({ whileSigning: () => t.socket.receive({ ...asked, state: "closed" } as ServerFrame) });
    t.socket.receive(asked);
    t.only().sign?.();
    await settle();
    expect(t.signedCards).toEqual([asked]);
    expect(t.answers()).toEqual([]);
    expect(t.drawn()).toEqual([]);
  });
});

describe("the routine dock rests a card's answers until its words have had time to be read", () => {
  const asked: ServerFrame = card("card-1");
  const swapped: ServerFrame = { ...card("card-1"), scopes: ["connectors", "core"] };
  const one = (t: Awaited<ReturnType<typeof realChat>>) => {
    const cards = t.docked();
    expect(cards).toHaveLength(1);
    return cards[0] as ReturnType<typeof t.docked>[number];
  };

  test("a card just arrived takes no Sign and no Not now for the rest, then takes the press it is given", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    const shown = one(t);
    shown.sign?.();
    shown.notNow?.();
    vi.advanceTimersByTime(REST_MS - 1);
    shown.sign?.();
    shown.notNow?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
    expect(one(t).face).toMatchObject({ busy: null, canSign: true });
    expect(one(t).face.line).toBeUndefined();
    vi.advanceTimersByTime(1);
    shown.sign?.();
    await settle();
    expect(t.signedCards).toEqual([asked]);
    expect(t.answers()).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-1" }]);
  });

  test("an honest card that has been on screen longer than the rest answers at once, though another has just arrived beside it", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    t.docked();
    vi.advanceTimersByTime(60_000);
    t.socket.receive(card("card-2"));
    const [first, second] = t.docked();
    second?.sign?.();
    first?.notNow?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });

  test("the same id withdrawn and asked again reading more: a press on its way to the first answers nothing; after the rest it signs what is drawn", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    t.docked();
    vi.advanceTimersByTime(60_000);
    t.socket.receive({ ...asked, state: "closed" } as ServerFrame, swapped);
    const after = t.docked().find((each) => each.face.reads.length === 2);
    expect(after?.face.canSign).toBe(true);
    after?.sign?.();
    vi.advanceTimersByTime(REST_MS - 1);
    after?.sign?.();
    after?.notNow?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
    vi.advanceTimersByTime(1);
    after?.sign?.();
    await settle();
    expect(t.signedCards).toEqual([swapped]);
    expect(t.answers()).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-1" }]);
  });

  test("a card a sync dropped, then another routine under its id: the same", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    t.docked();
    vi.advanceTimersByTime(60_000);
    const socket = await t.reconnect();
    expect(t.docked()).toEqual([]);
    socket.receive(swapped);
    const after = one(t);
    after.sign?.();
    vi.advanceTimersByTime(REST_MS - 1);
    after.sign?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
    vi.advanceTimersByTime(1);
    after.sign?.();
    await settle();
    expect(t.signedCards).toEqual([swapped]);
  });

  test("a card that settles and a new id in its place: the new card rests from its own first showing", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    t.docked();
    vi.advanceTimersByTime(60_000);
    const other: ServerFrame = { ...card("card-2"), scopes: ["connectors", "core"] };
    t.socket.receive({ ...asked, state: "declined" } as ServerFrame, other);
    const fresh = one(t);
    expect(fresh.face.cardId).toBe("card-2");
    fresh.sign?.();
    vi.advanceTimersByTime(REST_MS - 1);
    fresh.sign?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    vi.advanceTimersByTime(1);
    fresh.sign?.();
    await settle();
    expect(t.signedCards).toEqual([other]);
  });

  test("a press made through the card as it was drawn before another took its id never counts, and a changed card's Not now rests too", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    const before = one(t);
    vi.advanceTimersByTime(60_000);
    t.socket.receive({ ...asked, state: "closed" } as ServerFrame, swapped);
    t.docked();
    vi.advanceTimersByTime(60_000);
    // both cards have long rested; the first one's buttons are still the first one's, and answer nothing
    before.sign?.();
    before.notNow?.();
    await settle();
    expect(t.signedCards).toEqual([]);
    expect(t.answers()).toEqual([]);
    // the card comes again changed while open: its one answer rests from then
    t.socket.receive({ ...swapped, scopes: ["connectors", "conversation", "core"] } as ServerFrame);
    const changed = one(t);
    expect(changed.face).toMatchObject({ title: changedTitle(), canSign: false });
    changed.notNow?.();
    vi.advanceTimersByTime(REST_MS - 1);
    changed.notNow?.();
    expect(t.answers()).toEqual([]);
    vi.advanceTimersByTime(1);
    changed.notNow?.();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });

  test("when the cards move, every card rests: a press just after answers nothing", async () => {
    const t = await realChat();
    t.socket.receive(asked);
    const shown = one(t);
    vi.advanceTimersByTime(60_000);
    t.rest.moved(Date.now());
    shown.notNow?.();
    vi.advanceTimersByTime(REST_MS - 1);
    shown.notNow?.();
    expect(t.answers()).toEqual([]);
    vi.advanceTimersByTime(1);
    shown.notNow?.();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });
});
