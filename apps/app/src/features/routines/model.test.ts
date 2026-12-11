// The designed routine card and Tasks' Routines, driven as a signed-in build drives them: a fake chat snapshot and the real routines
// core over a fake device, read through the core's own hooks (useRoutineCards, useRoutines), then shaped by ./model.ts. Nothing here draws.
import type { ListedRoutine, RoutineCardFrame, RoutinesFrame } from "@sylo/protocol/client/frames";
import type { RoutineAllowance } from "@sylo/protocol/client/routine-allow";
import { describe, expect, test, vi } from "vitest";

import type { ChatStore, RoutineAnswer, RoutineCardView, RoutineEvent, RoutineReceipt } from "@/core/chat/store";
import type { CancelSent, Prepared, RoutineDevice } from "@/core/routines/routine-device";
import { i18n } from "@/i18n";

import { type RoutinesChat, RoutinesCore } from "../../core/routines/routines-core";
import { type RunNowView, useRoutineCards, useRoutines, useWaitingRoutines } from "../../core/routines/use-routines";
import { allowNote, allowReading, allowUnreadable, deviceZone, firstRoutineNote, zoneLabel } from "../../core/routines/words";
import { RELEASE } from "../../release";
import {
  askedRoutines,
  cardFace,
  changedNote,
  changedTitle,
  changeRoutineDraft,
  detailFoot,
  dockEntries,
  dockSays,
  inOrder,
  liveRoutinesView,
  momentOf,
  newRoutineDraft,
  nextLeaving,
  nextWords,
  REST_MS,
  type RoutineRow,
  RUN_NOW_WORDS,
  rowLabel,
  rowNext,
  runNowBusy,
  runNowLine,
  runNowShown,
  STOP_GRACE_MS,
  saidOf,
  shownEntries,
  soonWords,
  stopQuestion,
  takesPress,
} from "./model";

// The core's hooks, run as plain functions: what they memo is computed, a store is read as it stands, and effects don't run.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useMemo: <T>(make: () => T) => make(),
  useEffect: () => undefined,
  useSyncExternalStore: <T>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
}));

const HERE = deviceZone() ?? "UTC";
const ELSEWHERE = HERE === "America/New_York" ? "Asia/Tokyo" : "America/New_York";
const NOW = new Date(2026, 9, 12, 9, 41).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ROOT = "r".repeat(43);

/** An allowances object's text the fake device reads (client protocol, rule 794), and what it says. */
const MAIL_ALLOW = "bWFpbC1hbGxvd2FuY2U";
const MAIL_ALLOWANCE: RoutineAllowance = { command: "mail send", kind: "send", connection: "conn-gmail-1", to: ["ana@example.com"], perRun: 1, perDay: 2 };

function frame(cardId: string, change: Partial<RoutineCardFrame> = {}): RoutineCardFrame {
  return {
    type: "card",
    cardId,
    kind: "routine",
    state: "open",
    schedule: { tz: HERE, at: [420], days: [1, 2, 3, 4, 5] },
    scopes: ["core", "connectors"],
    expires: NOW + 20 * HOUR,
    ...change,
  };
}

function listed(routine: string, change: Partial<ListedRoutine> = {}): ListedRoutine {
  return {
    routine,
    schedule: { tz: HERE, at: [420], days: [1, 2, 3, 4, 5] },
    scopes: [
      { scope: "core", epoch: 1 },
      { scope: "connectors", epoch: 1 },
    ],
    root: ROOT,
    intent: ROOT,
    exp: NOW + 300 * DAY,
    state: "active",
    ...change,
  };
}

/** A promise the test settles when it likes: an answer still on its way. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The chat's name for a card as it opened: one for each card that reads the same, as the real chat keeps one for the frame it holds. */
const readings = new Map<string, string>();
function readingFor(card: RoutineCardFrame): string {
  const key = JSON.stringify(card);
  const known = readings.get(key) ?? `reading-${readings.size + 1}`;
  readings.set(key, known);
  return known;
}

/**
 * A signed-in person's chat as the routines core and the hooks see it: the test sets its cards, receipts and list. Like the real chat, it
 * sends a routine intent only for the reading of the card it holds.
 */
function fakeSession(
  options: { readonly hasSigned?: boolean; readonly sign?: (card: RoutineCardFrame) => Promise<Prepared>; readonly cancel?: () => Promise<CancelSent> } = {},
) {
  const sent: string[] = [];
  const listeners = new Set<(event: RoutineEvent) => void>();
  let cards: RoutineCardView[] = [];
  let receipts: RoutineReceipt[] = [];
  let routines: RoutinesFrame | undefined;
  let pausing = new Map<string, boolean>();
  const chat: RoutinesChat = {
    getSnapshot: () => ({ routineCards: cards, routines }),
    signRoutine: (cardId, intent, reading) => {
      const held = cards.find((each) => each.card.cardId === cardId);
      if (held?.reading === undefined || held.reading !== reading) {
        return false;
      }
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
  const signedCards: RoutineCardFrame[] = [];
  const signs = options.sign ?? (async (card) => ({ ok: true, intent: `intent-${card.cardId}`, id: "id", routine: "made", deposited: true }) as const);
  const device: RoutineDevice = {
    signTask: async () => ({ ok: false, code: "no_device" }),
    sign: (card) => {
      signedCards.push(card);
      return signs(card);
    },
    renew: async () => ({ ok: false, code: "no_device" }),
    signApp: async () => ({ ok: false, code: "no_device" }),
    signEdit: async () => ({ ok: false, code: "no_device" }),
    needsRenewal: () => false,
    redeposit: async () => true,
    cancel: options.cancel ?? (async () => "recorded"),
    resendCancels: async () => undefined,
    hasSigned: async () => options.hasSigned ?? true,
    hasLoginsEpoch: async () => false,
    // Allowances objects by their text: one this device reads, and one it can't.
    readAllowances: async (allow) => (allow === MAIL_ALLOW ? [MAIL_ALLOWANCE] : undefined),
  };
  const store = {
    subscribe: () => () => undefined,
    getSnapshot: () => ({ routineCards: cards, routineReceipts: receipts, routines, routinesPausing: pausing }),
  } as unknown as ChatStore;
  const core = new RoutinesCore(chat, device);
  return {
    store,
    core,
    sent,
    /** Every card the device's key was asked to sign a routine for. */
    signedCards,
    /** The cards waiting, each with this device's answer. */
    wait: (...shown: readonly (RoutineCardFrame | readonly [RoutineCardFrame, RoutineAnswer])[]) => {
      cards = shown.map((each) => {
        const [card, answer]: readonly [RoutineCardFrame, RoutineAnswer] = "cardId" in each ? [each, { kind: "none" }] : each;
        return { card, reading: readingFor(card), answer };
      });
    },
    /** Your Sylo sends a waiting card again with other members: the chat keeps the card it held, marks it, and names no reading for it. */
    change: (cardId: string) => {
      cards = cards.map((each) => (each.card.cardId === cardId ? { card: each.card, isChanged: true, answer: each.answer } : each));
    },
    /** A card settles: it leaves the waiting cards with a receipt, as the chat's store does it. */
    settle: (cardId: string, state: RoutineReceipt["state"]) => {
      cards = cards.filter((each) => each.card.cardId !== cardId);
      receipts = [...receipts, { cardId, state }];
    },
    list: (list: readonly ListedRoutine[] | undefined, paused?: number) => {
      routines = list === undefined ? undefined : { type: "routines", routines: [...list], ...(paused === undefined ? {} : { paused }) };
      pausing = new Map([...pausing].filter(([routine, to]) => list?.find((each) => each.routine === routine)?.state !== (to ? "paused" : "active")));
      if (routines !== undefined) {
        for (const listener of listeners) {
          listener({ kind: "routines", routines });
        }
      }
    },
  };
}

/** What a hook gives now (see the mock above). */
function read<T>(hook: () => T): T {
  return hook();
}

type Session = ReturnType<typeof fakeSession>;
const cardsOf = (session: Session) => read(() => useRoutineCards(session.store, session.core));
/** Sign pressed on the card as it is drawn now: with the reading its face carries, as the designed card presses it. */
const pressSign = (session: Session, cardId: string) => session.core.sign(cardId, cardsOf(session).cards.find((each) => each.cardId === cardId)?.reading);
const faceOf = (session: Session, index = 0) => {
  const shown = cardsOf(session).cards[index];
  if (shown === undefined) throw new Error("no card waits");
  return cardFace(shown, "Sylo", true);
};
const viewOf = (
  session: Session,
  options: {
    now?: number;
    stops?: ReadonlyMap<string, number>;
    clock?: number;
    waiting?: Parameters<typeof liveRoutinesView>[1]["waiting"];
    canAct?: boolean;
  } = {},
) => {
  const state = read(() => useRoutines(session.store, session.core));
  return liveRoutinesView(state, { isAvailable: true, name: "Sylo", now: NOW, ...options });
};
const rowsOf = (session: Session, options: Parameters<typeof viewOf>[1] = {}) => viewOf(session, options).groups.flatMap((group) => group.rows);

describe("the routine card", () => {
  test("a card that arrives says when it runs and what it may read, in this device's words, all of them, and waits for a press", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    const face = faceOf(session);
    expect(face).toMatchObject({
      title: "Sylo wants to run a routine",
      when: "Weekdays at 7:00 AM",
      zone: `Your time, ${zoneLabel(HERE, undefined)}`,
      reads: ["Your notes, and what it should look for", "Your connected accounts, such as your email"],
      lasts: "Runs on its own, even while your devices sleep, until you stop it. At most 400 days.",
      waits: `It waits for your answer until ${momentOf(NOW + 20 * HOUR)}.`,
      canAnswer: true,
      busy: null,
      outcome: null,
      keeps: "No routine is made.",
      arrival: "Sylo wants to run a routine: Weekdays at 7:00 AM.",
    });
    expect(face.line).toBeUndefined();
    expect(face.firstNote).toBeUndefined();
    expect(session.sent).toEqual([]);
  });

  test("a card that only asks to sign the routine again says so and why, not that it changes anything; a card from an older Sylo reads as a change as before (capability routine_resign)", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(
      frame("card-1", { routine: "morningBriefOnWeekdays", resign: { why: "ends", ends: NOW + 9 * 24 * HOUR } }),
      frame("card-2", { routine: "morningBriefOnWeekdays", resign: { why: "budget" } }),
      frame("card-3", { routine: "morningBriefOnWeekdays" }),
    );
    const keep = faceOf(session, 0);
    expect(keep).toMatchObject({
      title: "Sylo needs your OK to keep this running",
      signLabel: "Keep it running",
      reason: `Its permission ends ${i18n.date(NOW + 9 * 24 * HOUR, { weekday: "short", day: "numeric", month: "short" })}.`,
      keeps: "It keeps running until its permission ends.",
      receipts: { signed: "Done. It keeps running." },
    });
    expect(faceOf(session, 1)).toMatchObject({
      reason: "It couldn't run last time: its permission for that run was already used up.",
      keeps: "It doesn't run until you say yes.",
    });
    expect(faceOf(session, 2)).toMatchObject({ title: "Sylo wants to change a routine", signLabel: "Save the change" });
    expect(faceOf(session, 2).reason).toBeUndefined();
  });

  test("a card carrying allowances shows a line for each, read on this device, and takes no signature until they are read", async () => {
    const session = fakeSession();
    session.wait(frame("card-1", { allow: MAIL_ALLOW }));
    expect(faceOf(session)).toMatchObject({ allow: { lines: [], note: allowReading() }, canSign: false });
    await session.core.start();
    await vi.waitFor(() =>
      expect(faceOf(session).allow).toEqual({ lines: ["Can send email to ana@example.com, up to 1 a run and 2 a day"], note: allowNote() }),
    );
    expect(faceOf(session).canSign).toBe(true);
    await pressSign(session, "card-1");
    // The card it signs is the one it holds, its allowances with it: the device names their object in the intent.
    expect(session.signedCards.map((card) => card.allow)).toEqual([MAIL_ALLOW]);
  });

  test("a card whose allowances this device can't read says so and offers only Not now", async () => {
    const session = fakeSession();
    session.wait(frame("card-1", { allow: "dW5yZWFkYWJsZQ" }));
    await session.core.start();
    await vi.waitFor(() => expect(faceOf(session).allow).toEqual({ lines: [], note: allowUnreadable() }));
    expect(faceOf(session)).toMatchObject({ canAnswer: true, canSign: false });
  });

  test("a card that carries no allowances shows none, as before", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    expect(faceOf(session).allow).toBeUndefined();
    expect(faceOf(session).canSign).toBe(true);
  });

  test("every scope a card names is shown, and a zone that isn't this device's is said", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1", { schedule: { tz: ELSEWHERE, at: [0, 545, 1439] }, scopes: ["core", "conversation", "connectors", "files", "profile"] }));
    const face = faceOf(session);
    expect(face.when).toBe("Every day at 12:00 AM, 9:05 AM and 11:59 PM");
    expect(face.zone).toBe(`${zoneLabel(ELSEWHERE, undefined)}, not this device's zone`);
    expect(face.reads).toHaveLength(5);
  });

  test("the note about who holds a routine's keys shows until this device has signed one, with its words as they are", async () => {
    const session = fakeSession({ hasSigned: false });
    await session.core.start();
    session.wait(frame("card-1"), frame("card-2"));
    expect(faceOf(session).firstNote).toBe(firstRoutineNote());
    await pressSign(session, "card-1");
    expect(session.sent).toEqual(["sign card-1 intent-card-1"]);
    expect(faceOf(session, 1).firstNote).toBeUndefined();
  });

  test("a card carrying your Sylo's title heads with it, quoted as theirs, says in the device's words what it asks, and tells how it will tell you", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1", { title: "iPhoneの値下がりを見張る", scopes: ["core"] }), frame("card-2"));
    const face = faceOf(session);
    expect(face).toMatchObject({
      title: "“iPhoneの値下がりを見張る”",
      lead: "Sylo wants to do this for you on a schedule",
      tells: "Writes to you here, in this chat, when it has something for you.",
      reads: ["Your notes, and what it should look for"],
      signLabel: "Set it up",
      arrival: "Sylo wants to do this for you on a schedule: “iPhoneの値下がりを見張る”. Weekdays at 7:00 AM.",
    });
    // no title, no lead: the device's own sentence heads the card
    expect([faceOf(session, 0).title, faceOf(session, 1).title]).toEqual(["“iPhoneの値下がりを見張る”", "Sylo wants to run a routine"]);
    expect(faceOf(session, 1).lead).toBeUndefined();
  });

  test("a change to a routine says so, and what saying no leaves", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1", { routine: "morningBriefOnWeekdays" }));
    const face = faceOf(session);
    expect(face.title).toBe("Sylo wants to change a routine");
    expect(face.keeps).toBe("It keeps running as it does now.");
    expect(face.receipts.declined).toBe("You said not now. It runs as before.");
    expect(face.receipts.signed).toBe("Done. It runs this way from its next time.");
  });

  test("a signature on its way: signing on this device, then sent, both buttons waiting with it", async () => {
    const signing = deferred<Prepared>();
    const session = fakeSession({ sign: () => signing.promise });
    await session.core.start();
    session.wait(frame("card-1"));
    const signed = pressSign(session, "card-1");
    expect(faceOf(session)).toMatchObject({ busy: "sign", line: { tone: "quiet", text: "Checking it's you on this device…" } });
    expect(session.sent).toEqual([]);
    signing.resolve({ ok: true, intent: "intent-1", id: "id", routine: "made", deposited: true });
    await signed;
    expect(session.sent).toEqual(["sign card-1 intent-1"]);
    session.wait([frame("card-1"), { kind: "sending", decision: "sign" }]);
    expect(faceOf(session)).toMatchObject({ busy: "sign", line: { tone: "quiet", text: "Approved. Sending it…" } });
  });

  test("a no on its way", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    cardsOf(session).decline("card-1");
    expect(session.sent).toEqual(["decline card-1"]);
    session.wait([frame("card-1"), { kind: "sending", decision: "decline" }]);
    expect(faceOf(session)).toMatchObject({ busy: "decline", line: { tone: "quiet", text: "Saying no…" } });
  });

  test("refused by your Sylo: the card stays open, with a plain reason and no code", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait([frame("card-1"), { kind: "refused", code: "expired" }]);
    expect(faceOf(session)).toMatchObject({
      busy: null,
      outcome: null,
      line: { tone: "problem", text: "That didn't go through: check this device's clock, then try again." },
    });
    session.wait([frame("card-1"), { kind: "refused", code: "wrong_routine" }]);
    expect(faceOf(session).line).toEqual({ tone: "problem", text: "That didn't go through. Try again in a moment." });
    expect(faceOf(session).line?.text).not.toContain("wrong_routine");
  });

  test("a card this device can't sign says why, sends nothing, and can still be answered", async () => {
    const session = fakeSession({ sign: async () => ({ ok: false, code: "no_current_epoch" }) });
    await session.core.start();
    session.wait(frame("card-1"));
    await pressSign(session, "card-1");
    const face = faceOf(session);
    expect(face.line?.tone).toBe("problem");
    expect(face.line?.text).toContain("your keys don't cover yet");
    expect(face.line?.text).not.toContain("no_current_epoch");
    expect(face.busy).toBeNull();
    expect(session.sent).toEqual([]);
  });

  test("a device with no routines core shows the card whole, says where to answer it, and answers nothing", () => {
    const session = fakeSession();
    session.wait(frame("card-1"));
    const source = read(() => useRoutineCards(session.store, undefined));
    const shown = source.cards[0];
    if (shown === undefined) throw new Error("no card waits");
    const face = cardFace(shown, "Sylo", false);
    expect(face.canAnswer).toBe(false);
    expect(face.when).toBe("Weekdays at 7:00 AM");
    expect(face.reads).toHaveLength(2);
    expect(face.line).toEqual({ tone: "quiet", text: "This device can't sign routines. Answer it on one of your devices that can." });
    source.sign("card-1", shown.reading);
    source.decline("card-1");
    expect(session.sent).toEqual([]);
  });
});

describe("a routine card is signed only as it was drawn", () => {
  const WIDER: Partial<RoutineCardFrame> = { scopes: ["core", "conversation", "connectors", "files", "profile"] };

  test("the face carries the reading of the card its words were written from, and Sign is offered with Not now", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    const shown = cardsOf(session).cards[0];
    const face = faceOf(session);
    expect(face.reading).toEqual(expect.any(String));
    expect(face.reading).toBe(shown?.reading);
    expect(face).toMatchObject({ canAnswer: true, canSign: true });
    expect(face.changed).toBeUndefined();
  });

  test("a press on a card drawn before another took its id signs nothing, says so, and a press on the card as it reads now signs that one", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    const drawn = faceOf(session);
    // withdrawn and asked again under the id, reading more, between the last paint and the press
    const wider = frame("card-1", WIDER);
    session.wait(wider);
    await session.core.sign(drawn.cardId, drawn.reading);
    await session.core.sign(drawn.cardId, undefined);
    expect(session.signedCards).toEqual([]);
    expect(session.sent).toEqual([]);
    const now = faceOf(session);
    expect(now.reads).toHaveLength(5);
    expect(now.reading).not.toBe(drawn.reading);
    expect(now.line).toEqual({ tone: "problem", text: "This changed after your yes, so nothing was set up. Read it again, then answer." });
    expect(now.line?.text).not.toContain("card_changed");
    expect(now).toMatchObject({ canSign: true, busy: null });
    await session.core.sign(now.cardId, now.reading);
    expect(session.signedCards).toEqual([wider]);
    expect(session.sent).toEqual(["sign card-1 intent-card-1"]);
    expect(faceOf(session).line).toBeUndefined();
  });

  test("the same card read again keeps its reading, and a press on the card as it was first drawn signs it", async () => {
    const session = fakeSession();
    await session.core.start();
    const asked = frame("card-1");
    session.wait(asked);
    const drawn = faceOf(session);
    // the chat's snapshot is rebuilt, as it is with every word your Sylo writes, and the card comes again unchanged
    session.wait(asked);
    session.wait(frame("card-1"));
    expect(faceOf(session).reading).toBe(drawn.reading);
    await session.core.sign(drawn.cardId, drawn.reading);
    expect(session.sent).toEqual(["sign card-1 intent-card-1"]);
  });

  test("a card your Sylo sent again changed shows nothing of the routine, offers no Sign, and takes the no alone", async () => {
    const session = fakeSession({ hasSigned: false });
    await session.core.start();
    session.wait(frame("card-1", { routine: "morningBriefOnWeekdays" }));
    const drawn = faceOf(session);
    session.change("card-1");
    const face = faceOf(session);
    expect(face).toEqual({
      cardId: "card-1",
      title: changedTitle(),
      changed: changedNote(),
      when: "",
      zone: "",
      tells: "",
      signLabel: "",
      reads: [],
      lasts: "",
      waits: "",
      canAnswer: true,
      canSign: false,
      busy: null,
      outcome: null,
      receipts: {
        signed: "Done. View your routines to see what runs.",
        declined: "You said not now. Nothing was signed.",
        expired: "This waited too long. Nothing was signed.",
        closed: "No longer needed. Nothing was signed.",
      },
      keeps: "Nothing is signed.",
      arrival: `${changedTitle()}. ${changedNote()}`,
    });
    expect(changedTitle()).toBe("This routine request changed while it waited");
    expect(changedNote()).toBe("This device only signs what it showed you. If you still want it, ask again.");
    // no path from it to a signature: not the reading it had, not none, not whatever a press could carry
    for (const reading of [drawn.reading, undefined, face.reading, "reading-0"]) {
      await session.core.sign("card-1", reading);
    }
    expect(session.signedCards).toEqual([]);
    expect(session.sent).toEqual([]);
    // the failure the core notes for those presses adds nothing to a card that already says it changed
    expect(faceOf(session).line).toBeUndefined();
    cardsOf(session).decline("card-1");
    expect(session.sent).toEqual(["decline card-1"]);
  });

  test("a no on its way from a card that changed, and what became of it", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait([frame("card-1"), { kind: "sending", decision: "decline" }]);
    session.change("card-1");
    expect(faceOf(session)).toMatchObject({ canSign: false, busy: "decline", line: { tone: "quiet", text: "Saying no…" } });
    const waiting = dockEntries([], cardsOf(session).cards, cardsOf(session).receipts, NOW);
    session.settle("card-1", "declined");
    const [entry] = dockEntries(waiting, cardsOf(session).cards, cardsOf(session).receipts, NOW + 1000);
    if (entry === undefined) throw new Error("the card left without a word");
    const settled = cardFace(entry.card, "Sylo", true, entry.outcome);
    expect(settled.outcome).toBe("declined");
    expect(settled.receipts.declined).toBe("You said not now. Nothing was signed.");
    expect(settled.reads).toEqual([]);
  });

  test("a card that changes in the dock stays where it was, as the same card, and a device that can't answer gets no button for it either", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"), frame("card-2"));
    const before = dockEntries(null, cardsOf(session).cards, [], NOW);
    session.change("card-1");
    const after = dockEntries(before, cardsOf(session).cards, [], NOW + 1000);
    expect(after.map((entry) => [entry.card.cardId, entry.card.isChanged, entry.isFresh, entry.outcome])).toEqual([
      ["card-1", true, false, null],
      ["card-2", false, false, null],
    ]);
    const other = after[1];
    if (other === undefined) throw new Error("the other card left");
    expect(cardFace(other.card, "Sylo", true)).toMatchObject({ canSign: true, when: "Weekdays at 7:00 AM" });
    const first = after[0];
    if (first === undefined) throw new Error("the card left");
    expect(cardFace(first.card, "Sylo", false)).toMatchObject({ canAnswer: false, canSign: false, changed: changedNote() });
  });
});

describe("the dock above the composer", () => {
  const LIFE = 6000;

  test("a screen reader hears a card arrive, hears it when a waiting card changes, and hears what became of it, each once", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    // already waiting when Chat opened: it sits still and says nothing
    const opened = dockEntries(null, cardsOf(session).cards, [], NOW);
    expect(dockSays(new Map(), opened, "Sylo", true)).toEqual([]);
    session.wait(frame("card-1"), frame("card-2"));
    const arrived = dockEntries(opened, cardsOf(session).cards, [], NOW + 1000);
    expect(dockSays(saidOf(opened), arrived, "Sylo", true)).toEqual(["Sylo wants to run a routine: Weekdays at 7:00 AM."]);
    expect(dockSays(saidOf(arrived), arrived, "Sylo", true)).toEqual([]);
    // the first card comes again changed: what it now says is said, with nothing of the routine in it
    session.change("card-1");
    const changed = dockEntries(arrived, cardsOf(session).cards, [], NOW + 2000);
    expect(dockSays(saidOf(arrived), changed, "Sylo", true)).toEqual([`${changedTitle()}. ${changedNote()}`]);
    expect(dockSays(saidOf(changed), changed, "Sylo", true)).toEqual([]);
    session.settle("card-1", "declined");
    const settled = dockEntries(changed, cardsOf(session).cards, cardsOf(session).receipts, NOW + 3000);
    expect(dockSays(saidOf(changed), settled, "Sylo", true)).toEqual(["You said not now. Nothing was signed."]);
    expect(dockSays(saidOf(settled), settled, "Sylo", true)).toEqual([]);
  });

  test("a card waiting when Chat opens sits still; one that arrives later appears", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    const opened = dockEntries(null, cardsOf(session).cards, cardsOf(session).receipts, NOW);
    expect(opened.map((entry) => [entry.card.cardId, entry.isFresh, entry.outcome])).toEqual([["card-1", false, null]]);
    session.wait(frame("card-1"), frame("card-2"));
    const later = dockEntries(opened, cardsOf(session).cards, cardsOf(session).receipts, NOW + 1000);
    expect(later.map((entry) => [entry.card.cardId, entry.isFresh])).toEqual([
      ["card-1", false],
      ["card-2", true],
    ]);
  });

  test.each([
    ["signed", "Done. It runs from its next time."],
    ["declined", "You said not now. No routine was made."],
    ["expired", "This waited too long, so no routine was made."],
    ["closed", "No longer needed. Nothing was signed."],
  ] as const)("a card that is %s becomes what became of it, in place, then leaves", async (state, words) => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    const waiting = dockEntries([], cardsOf(session).cards, cardsOf(session).receipts, NOW);
    session.settle("card-1", state);
    const settled = dockEntries(waiting, cardsOf(session).cards, cardsOf(session).receipts, NOW + 2000);
    expect(settled).toHaveLength(1);
    const entry = settled[0];
    if (entry === undefined) throw new Error("the card left without a word");
    expect(entry).toMatchObject({ outcome: state, settledAt: NOW + 2000 });
    const face = cardFace(entry.card, "Sylo", true, entry.outcome);
    expect(face.outcome).toBe(state);
    expect(face.receipts[state]).toBe(words);
    // the same snapshot again changes nothing; its time up, it goes
    expect(dockEntries(settled, cardsOf(session).cards, cardsOf(session).receipts, NOW + 3000)).toEqual(settled);
    expect(nextLeaving(settled, LIFE)).toBe(NOW + 2000 + LIFE);
    expect(shownEntries(settled, NOW + 2000 + LIFE - 1, LIFE)).toHaveLength(1);
    expect(shownEntries(settled, NOW + 2000 + LIFE, LIFE)).toHaveLength(0);
  });

  test("a waiting card never leaves on a timer, and its newest answer shows", async () => {
    const session = fakeSession();
    await session.core.start();
    session.wait(frame("card-1"));
    const waiting = dockEntries([], cardsOf(session).cards, [], NOW);
    expect(nextLeaving(waiting, LIFE)).toBeUndefined();
    expect(shownEntries(waiting, NOW + 100 * DAY, LIFE)).toHaveLength(1);
    session.wait([frame("card-1"), { kind: "refused", code: "expired" }]);
    const refused = dockEntries(waiting, cardsOf(session).cards, [], NOW + 500);
    expect(refused[0]?.outcome).toBeNull();
    expect(refused[0]?.card.answer).toEqual({ kind: "refused", code: "expired" });
  });

  test("Sign and Not now rest while the cards have only just moved, so a finger on its way lands on nothing", () => {
    // a card arrived, became its receipt or left at NOW: whatever is under the finger now may not be what it aimed at
    expect(takesPress(NOW, NOW)).toBe(false);
    expect(takesPress(NOW, NOW + REST_MS - 1)).toBe(false);
    expect(takesPress(NOW, NOW + REST_MS)).toBe(true);
    // nothing has moved yet
    expect(takesPress(undefined, NOW)).toBe(true);
    // long enough for a finger in flight, short enough that a press someone means is never waited for
    expect(REST_MS).toBeGreaterThanOrEqual(400);
    expect(REST_MS).toBeLessThanOrEqual(700);
  });

  test("a card gone with no receipt goes without a word, and a receipt for a card never shown adds nothing", () => {
    const session = fakeSession();
    session.wait(frame("card-1"));
    const waiting = dockEntries([], cardsOf(session).cards, [], NOW);
    session.wait();
    expect(dockEntries(waiting, [], [], NOW + 1)).toEqual([]);
    expect(dockEntries([], [], [{ cardId: "card-9", state: "signed" }], NOW)).toEqual([]);
  });
});

describe("Tasks' Routines", () => {
  test("no routines core on this build or device: said plainly, with nothing to start", () => {
    const session = fakeSession();
    const state = read(() => useRoutines(session.store, undefined));
    const view = liveRoutinesView(state, { isAvailable: false, name: "Sylo", now: NOW });
    expect(view).toEqual({
      status: "unavailable",
      groups: [],
      empty: { title: "Not on this device yet", line: "Routines can't be signed, paused or stopped from this build or device." },
      canStart: false,
    });
  });

  test("not listed on this connection yet: said plainly, never a wait with no words", () => {
    const session = fakeSession();
    const view = viewOf(session);
    expect(view.status).toBe("unlisted");
    expect(view.empty).toEqual({ title: "Can't show your routines yet", line: "They appear here once Sylo lists them." });
    expect(view.groups).toEqual([]);
  });

  test("none yet", () => {
    const session = fakeSession();
    session.list([]);
    const view = viewOf(session);
    expect(view.status).toBe("ready");
    expect(view.empty?.title).toBe("No routines yet");
    expect(view.canStart).toBe(true);
  });

  // Owner-1679, case 6: a routine asked for and not yet signed was not in Routines until it was. It is the first row, marked as waiting for the signature,
  // and it opens its card, not a routine's page.
  test("a request waiting for the person's signature is the first row, marked as waiting, with no page; a change to a kept routine is not one", () => {
    const session = fakeSession();
    session.list([listed("kept", { title: "Morning brief", next: NOW + HOUR })]);
    session.wait(
      frame("card-1", { title: "Portuguese tip", schedule: { tz: HERE, at: [1140], days: [1, 2, 3, 4, 5] }, scopes: ["core"] }),
      frame("card-2", { routine: "kept" }),
      frame("card-3", { scopes: ["core"] }),
    );
    const waiting = read(() => useWaitingRoutines(session.store, session.core));
    expect(waiting.map((card) => card.cardId)).toEqual(["card-1", "card-3"]);
    const view = viewOf(session, { waiting });
    const rows = view.groups.flatMap((group) => group.rows);
    expect(view.empty).toBeUndefined();
    const [first, second, third] = inOrder(view);
    expect(inOrder(view)).toHaveLength(3);
    expect(first).toMatchObject({
      id: "waiting:card-1",
      title: "Portuguese tip",
      line: "Weekdays at 7:00 PM",
      needs: "Waiting for your signature",
      waiting: { cardId: "card-1" },
    });
    expect(first?.detail).toBeUndefined();
    // a request with no word of its own for the routine is still a row, in the order asked
    expect(second).toMatchObject({ id: "waiting:card-3", title: "A new routine", waiting: { cardId: "card-3" } });
    expect(third?.id).toBe("kept");
    expect(third?.waiting).toBeUndefined();
    expect(rowLabel(first as (typeof rows)[number])).toBe("Portuguese tip. Weekdays at 7:00 PM. Waiting for your signature");
  });

  test("with a request waiting and nothing kept, Routines is not empty", () => {
    const session = fakeSession();
    session.list([]);
    session.wait(frame("card-1", { title: "Daily owl fact" }));
    const view = viewOf(session, { waiting: read(() => useWaitingRoutines(session.store, session.core)) });
    expect(view.empty).toBeUndefined();
    expect(view.groups.flatMap((group) => group.rows).map((row) => row.id)).toEqual(["waiting:card-1"]);
  });

  test("a request that changed while it waited shows none of its words", () => {
    const session = fakeSession();
    session.list([]);
    session.wait(frame("card-1", { title: "Daily owl fact" }));
    session.change("card-1");
    const view = viewOf(session, { waiting: read(() => useWaitingRoutines(session.store, session.core)) });
    const [row] = view.groups.flatMap((group) => group.rows);
    expect(row).toMatchObject({ id: "waiting:card-1", title: "A routine request", needs: "Waiting for your signature" });
    expect(row?.line).toBeUndefined();
  });

  // Owner-1682: the web page has a chat and no routines core, and Tasks listed no Routines there at all while the phone listed two on the same account. The list is
  // the same list (same rule, one place); only what a core does is left out, so nothing on it is a button that could not work.
  test("with a chat and no routines core the same routines are listed, read-only, and waiting requests too", () => {
    const session = fakeSession();
    session.list([listed("on", { title: "Morning brief", next: NOW + HOUR, needs: "renewal" }), listed("paused", { title: "Inbox sweep", state: "paused" })]);
    session.wait(frame("card-1", { title: "Portuguese tip" }));
    const waiting = read(() => useWaitingRoutines(session.store, session.core));
    const withCore = inOrder(viewOf(session, { waiting }));
    const readOnly = inOrder(viewOf(session, { waiting, canAct: false }));
    // the same rows in the same order, with the same words
    expect(readOnly.map((row) => [row.id, row.title, row.line, row.status])).toEqual(withCore.map((row) => [row.id, row.title, row.line, row.status]));
    expect(readOnly.map((row) => row.id)).toEqual(["waiting:card-1", "on", "paused"]);
    expect(viewOf(session, { waiting, canAct: false }).status).toBe("ready");
    const [, on, paused] = readOnly;
    for (const row of [on, paused]) {
      expect(row?.detail).toMatchObject({ action: null, canStop: false, canEdit: false, changeInChat: true });
    }
    // with a core the same two have pause or resume, delete and an edit page
    const [, onWith, pausedWith] = withCore;
    expect(onWith?.detail).toMatchObject({ action: "pause", canStop: true, canEdit: true });
    expect(pausedWith?.detail).toMatchObject({ action: "resume", canStop: true });
    // what a device does for a routine on its own is not claimed where there is no core
    expect(on?.needs).toBeUndefined();
    expect(onWith?.needs).toBeDefined();
    // the waiting request still opens its card
    expect(readOnly[0]).toMatchObject({ waiting: { cardId: "card-1", canOpen: false }, needs: "Waiting for your signature" });
    expect(withCore[0]?.waiting).toEqual({ cardId: "card-1", canOpen: true });
  });

  test("on, paused and stopping, each with its words and what can be done", () => {
    const session = fakeSession();
    session.list([
      listed("later", { title: "Evening digest", schedule: { tz: HERE, at: [1140] }, next: NOW + 2 * DAY }),
      listed("paused", { title: "Inbox sweep", state: "paused" }),
      listed("soonest", { title: "Morning brief", next: NOW + DAY }),
      listed("stopping", { title: "Old one", state: "stopping", next: NOW + HOUR }),
    ]);
    const rows = rowsOf(session);
    // the daily one is its own group; among the weekday ones the soonest is first, and one with no next time (paused, stopping) last
    expect(rows.map((row) => [row.id, row.status, row.glyph, row.detail?.action, row.detail?.canStop])).toEqual([
      ["later", `Next ${nextWords(NOW + 2 * DAY, NOW)}`, "on", "pause", true],
      ["soonest", `Next ${nextWords(NOW + DAY, NOW)}`, "on", "pause", true],
      ["paused", "Paused", "paused", "resume", true],
      ["stopping", "Deleting…", "stopping", null, false],
    ]);
    const byId = (id: string) => rows.find((row) => row.id === id) as (typeof rows)[number];
    expect(rows[0]?.detail).toMatchObject({
      when: "Every day at 7:00 PM",
      days: "Every day",
      rest: "at 7:00 PM",
      zone: `Your time, ${zoneLabel(HERE, undefined)}`,
      reads: ["Your notes, and what it should look for", "Your connected accounts, such as your email"],
      next: momentOf(NOW + 2 * DAY),
      note: "Runs on its own, even while your devices sleep, until you delete it.",
    });
    expect(byId("paused").detail?.note).toContain("It stays signed");
    // the page's headline says how it stands: when it runs next, that it is paused, or that it is going
    expect(rows[0]?.detail?.status).toEqual({ tone: "success", headline: `Next run ${soonWords(NOW + 2 * DAY, NOW)}`, line: momentOf(NOW + 2 * DAY) });
    expect(byId("paused").detail?.status).toEqual({ tone: "warning", headline: "Paused", line: "Resume it to run at its next time." });
    expect(byId("stopping").detail?.status).toEqual({ tone: "warning", headline: "Deleting…" });
    expect(byId("stopping").detail?.note).toBe("Deleted. It leaves this list in a moment.");
    expect(rowLabel(byId("soonest"))).toBe(`Morning brief. Weekdays at 7:00 AM. Next ${nextWords(NOW + DAY, NOW)}`);
  });

  test("a routine that runs many times a day reads as its pattern on its row, with each time on its page", () => {
    const session = fakeSession();
    const at = [607, 727, 847, 967, 1087, 1207];
    session.list([listed("looks", { title: "Heads-up", schedule: { tz: HERE, at }, next: NOW + HOUR })]);
    const [row] = rowsOf(session);
    expect(row?.line).toBe("Every day, every 2 hours, 10:07 AM to 8:07 PM");
    expect(row?.detail).toMatchObject({ days: "Every day", rest: "every 2 hours, 10:07 AM to 8:07 PM" });
    expect(row?.line?.length ?? 0).toBeLessThan(60);
    // the page lists every one of them, to change
    expect(row?.detail?.when).toBe("Every day at 10:07 AM, 12:07 PM, 2:07 PM, 4:07 PM, 6:07 PM and 8:07 PM");
  });

  test("the routines come in groups by how often they run, the soonest first in each", () => {
    const session = fakeSession();
    session.list([
      listed("week", { title: "Bills check", schedule: { tz: HERE, at: [480], days: [1] }, next: NOW + HOUR }),
      listed("late", { title: "Evening digest", schedule: { tz: HERE, at: [1140] }, next: NOW + 5 * HOUR }),
      listed("brief", { title: "Morning brief", next: NOW + 2 * HOUR }),
      listed("early", { title: "Inbox sweep", schedule: { tz: HERE, at: [540] }, next: NOW + HOUR }),
      listed("weekend", { title: "Weekend plan", schedule: { tz: HERE, at: [600], days: [6, 7] }, next: NOW + 3 * HOUR }),
    ]);
    const { groups } = viewOf(session);
    expect(groups.map((group) => [group.title, group.rows.map((row) => row.id)])).toEqual([
      ["Daily", ["early", "late"]],
      ["Weekdays", ["brief"]],
      ["Weekly", ["week", "weekend"]],
    ]);
  });

  test("a row's next time is its time of day over the day, left out for today", () => {
    const at = NOW + HOUR;
    expect(rowNext(at, NOW)).toEqual({ time: new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) });
    expect(rowNext(NOW + DAY, NOW).day).toBe("Tomorrow");
    expect(rowNext(NOW + 3 * DAY, NOW).day).toBe(new Date(NOW + 3 * DAY).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }));
    const session = fakeSession();
    session.list([listed("brief", { title: "Morning brief", next: NOW + DAY }), listed("paused", { title: "Inbox sweep", state: "paused" })]);
    const [brief, paused] = rowsOf(session);
    expect(brief).toMatchObject({ next: rowNext(NOW + DAY, NOW), at: NOW + DAY });
    expect(paused?.next).toBeUndefined();
  });

  test("a tap on Schedule starts the person's own sentence about when the routine runs, ending where their words begin", () => {
    expect(changeRoutineDraft("Morning plan")).toBe("Change my Morning plan routine to run ");
    expect(changeRoutineDraft("Pay the rent").endsWith(" ")).toBe(true);
  });

  test("New routine starts the person's own sentence in Chat, ending where their words begin", () => {
    expect(newRoutineDraft()).toBe("Set up a new routine: ");
  });

  test("a routine with no title, and one in another zone", () => {
    const session = fakeSession();
    session.list([listed("untitled", { schedule: { tz: ELSEWHERE, at: [600], days: [6, 7] } })]);
    const [row] = rowsOf(session);
    expect(row?.title).toBe("A routine");
    expect(row?.line).toBe(`Weekends at 10:00 AM, ${zoneLabel(ELSEWHERE, undefined)}`);
    expect(row?.detail?.zone).toBe(`${zoneLabel(ELSEWHERE, undefined)}, not this device's zone`);
  });

  test("a next time already past is never called next", () => {
    const session = fakeSession();
    session.list([listed("stale", { title: "Morning brief", next: NOW - HOUR }), listed("ahead", { title: "Evening digest", next: NOW + HOUR })]);
    const [ahead, stale] = rowsOf(session);
    expect(ahead).toMatchObject({ id: "ahead", status: `Next ${nextWords(NOW + HOUR, NOW)}` });
    expect(stale).toMatchObject({ id: "stale", status: "On" });
    expect(stale?.detail?.next).toBeUndefined();
    expect(stale?.next).toBeUndefined();
    // the same list read a day later: neither time is ahead any more
    expect(rowsOf(session, { now: NOW + DAY }).map((row) => row.next)).toEqual([undefined, undefined]);
  });

  test("waiting on a device: a renewal, a deposit, and what the person should do, if anything", () => {
    const session = fakeSession();
    session.list([listed("renewal", { needs: "renewal", next: NOW + HOUR }), listed("deposit", { needs: "deposit", next: NOW + HOUR })]);
    const [renewal, deposit] = rowsOf(session);
    expect(renewal?.needs).toBe("Waiting to renew its keys. This device does that on its own.");
    // the keys are those of its newest signature, which any device may have made (a silent renewal): never "the device you signed it on"
    expect(deposit?.needs).toBe("Waiting on a device to hand its keys over again. If this stays, open the app on your other devices.");
    expect(deposit?.needs).not.toContain("you signed it on");
    expect(rowLabel(renewal as NonNullable<typeof renewal>)).toContain("Waiting to renew its keys");
  });

  test("the account-wide pause since no device was used: when, why, what ends it, and no next time promised meanwhile", () => {
    const session = fakeSession();
    const since = NOW - 3 * DAY - 2 * HOUR;
    session.list([listed("brief", { title: "Morning brief", next: NOW + HOUR })], since);
    const view = viewOf(session);
    expect(view.notice).toBe(
      `Paused since ${momentOf(since)}, after three days without your devices. Opening the app starts them again. Missed times are skipped.`,
    );
    expect(rowsOf(session)[0]?.status).toBe("On");
    expect(rowsOf(session)[0]?.detail?.next).toBeUndefined();
  });

  test("pause and resume are sent at once, and say they are on their way until your Sylo shows them", () => {
    const session = fakeSession();
    const brief = listed("brief", { title: "Morning brief", next: NOW + HOUR });
    session.list([brief]);
    read(() => useRoutines(session.store, session.core)).pause("brief");
    expect(session.sent).toEqual(["pause brief true"]);
    expect(rowsOf(session)[0]).toMatchObject({ status: "Pausing…", glyph: "paused", detail: { action: "resume", canStop: true } });
    session.list([{ ...brief, state: "paused" }]);
    expect(rowsOf(session)[0]).toMatchObject({ status: "Paused", detail: { action: "resume" } });
    read(() => useRoutines(session.store, session.core)).resume("brief");
    expect(session.sent).toEqual(["pause brief true", "pause brief false"]);
    expect(rowsOf(session)[0]).toMatchObject({ status: "Resuming…", glyph: "on", detail: { action: "pause" } });
    session.list([brief]);
    expect(rowsOf(session)[0]?.status).toBe(`Next ${nextWords(NOW + HOUR, NOW)}`);
  });

  test("a stop the person confirmed: stopping while this device cancels its keys, then gone from the list", async () => {
    const cancelling = deferred<CancelSent>();
    const session = fakeSession({ cancel: () => cancelling.promise });
    session.list([listed("brief", { title: "Morning brief", next: NOW + HOUR })]);
    const stops = new Map([["brief", NOW]]);
    read(() => useRoutines(session.store, session.core)).remove("brief");
    await Promise.resolve();
    const stopping = rowsOf(session, { stops, clock: NOW + 1000 })[0];
    expect(stopping).toMatchObject({ status: "Deleting…", statusTone: "quiet", glyph: "stopping", detail: { action: null, canStop: false } });
    // nothing has stopped until the cancel is recorded: the row doesn't say it runs no more yet
    expect(stopping?.detail?.note).toBe("Deleting. It's gone for good once that goes through.");
    expect(stopping?.detail?.note).not.toContain("runs no more");
    cancelling.resolve("recorded");
    await cancelling.promise;
    await Promise.resolve();
    session.list([]);
    expect(rowsOf(session, { stops, clock: NOW + 2000 })).toEqual([]);
    expect(viewOf(session, { stops, clock: NOW + 2000 }).empty?.title).toBe("No routines yet");
  });

  test("a stop on its way shows from the core alone: a screen opened again mid-stop still says so, with no controls", async () => {
    const cancelling = deferred<CancelSent>();
    const session = fakeSession({ cancel: () => cancelling.promise });
    session.list([listed("brief", { title: "Morning brief", next: NOW + HOUR })]);
    read(() => useRoutines(session.store, session.core)).remove("brief");
    await Promise.resolve();
    expect(rowsOf(session)[0]).toMatchObject({ status: "Deleting…", glyph: "stopping", detail: { action: null, canStop: false } });
    cancelling.resolve("recorded");
  });

  test("a stop that didn't go through says so once nothing is on its way, and can be asked again", async () => {
    const session = fakeSession({ cancel: async () => "failed" });
    session.list([listed("brief", { title: "Morning brief", next: NOW + HOUR })]);
    const stops = new Map([["brief", NOW]]);
    read(() => useRoutines(session.store, session.core)).remove("brief");
    await new Promise((done) => setTimeout(done, 0));
    expect(rowsOf(session, { stops, clock: NOW + STOP_GRACE_MS - 1 })[0]?.status).toBe("Deleting…");
    const late = rowsOf(session, { stops, clock: NOW + STOP_GRACE_MS })[0];
    expect(late).toMatchObject({
      status: "Deleting hasn't gone through yet. Try again.",
      statusTone: "problem",
      glyph: "on",
      detail: { action: "pause", canStop: true },
    });
  });

  test("a paused routine whose stop didn't go through is still paused: Resume, not Pause", async () => {
    const session = fakeSession({ cancel: async () => "failed" });
    session.list([listed("brief", { title: "Morning brief", state: "paused" })]);
    const stops = new Map([["brief", NOW]]);
    read(() => useRoutines(session.store, session.core)).remove("brief");
    await new Promise((done) => setTimeout(done, 0));
    const late = rowsOf(session, { stops, clock: NOW + STOP_GRACE_MS })[0];
    expect(late).toMatchObject({
      status: "Deleting hasn't gone through yet. Try again.",
      statusTone: "problem",
      glyph: "paused",
      detail: {
        action: "resume",
        canStop: true,
        note: "Paused. It stays signed, so you can resume it anytime.",
        status: { tone: "warning", headline: "Paused", line: "Deleting hasn't gone through yet. Try again." },
      },
    });
  });

  test("the stop question shows only while the routine can still be stopped from here", () => {
    const session = fakeSession();
    const brief = listed("brief", { title: "Morning brief", next: NOW + HOUR });
    session.list([brief]);
    const running = rowsOf(session)[0]?.detail;
    if (running === undefined) throw new Error("no detail");
    expect(detailFoot(running, false)).toBe("controls");
    expect(detailFoot(running, true)).toBe("question");
    // your Sylo lists it as stopping while the question is up (stopped from another device, or in Chat): the hold goes, and with it the
    // second cancel a press on it would have signed
    session.list([{ ...brief, state: "stopping" }]);
    const stopping = rowsOf(session)[0]?.detail;
    if (stopping === undefined) throw new Error("no detail");
    expect(detailFoot(stopping, true)).toBe("none");
    expect(detailFoot(stopping, false)).toBe("none");
  });

  test("deleting asks first, and says it can't be taken back", () => {
    expect(stopQuestion("Morning brief")).toEqual({
      title: "Delete “Morning brief”?",
      line: "It won't run again. This can't be undone.",
    });
    expect(stopQuestion("A routine").title).toBe("Delete this routine?");
  });

  test("times ahead read in this device's own zone and locale", () => {
    const at = (days: number, hours: number) => new Date(2026, 9, 12 + days, hours, 0).getTime();
    const clock = (time: number) => new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    expect(nextWords(at(0, 19), NOW)).toBe(`today at ${clock(at(0, 19))}`);
    expect(nextWords(at(1, 7), NOW)).toBe(`tomorrow at ${clock(at(1, 7))}`);
    const later = at(3, 7);
    expect(nextWords(later, NOW)).toBe(
      `${new Date(later).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} at ${clock(later)}`,
    );
  });
});

describe("nothing sample shows in a signed-in build", () => {
  test("a signed routine's row opens only its own detail: no thing, no page, no sample groups", () => {
    const session = fakeSession();
    session.list([listed("brief", { title: "Morning brief", next: NOW + HOUR }), listed("paused", { state: "paused" })]);
    for (const row of rowsOf(session)) {
      expect(row.target).toBeUndefined();
      expect(row.targetHint).toBeUndefined();
      expect(row.kind).toBeUndefined();
      expect(row.site).toBeUndefined();
      expect(row.detail).toBeDefined();
    }
    expect(viewOf(session).groups.map((group) => group.title)).toEqual(["Weekdays"]);
  });

  test("this build has the routine card and Tasks' Routines", () => {
    expect(RELEASE.chat.routineCards).toBe(true);
    expect(RELEASE.yourSylo.routines).toBe(true);
  });
});

describe("one press on the yes signs", () => {
  test("there is no first press that only scrolls: the model keeps no scroll-first", async () => {
    const model = await import("./model");
    expect(model).not.toHaveProperty("yesShowsRest");
    expect(model).not.toHaveProperty("restOffset");
    expect(model).not.toHaveProperty("reachedEnd");
  });
  test("a card that cannot sign yet shows no buttons, and nothing it reads is beside a yes", async () => {
    const session = fakeSession();
    session.wait(frame("card-1", { allow: "dW5yZWFkYWJsZQ" }));
    await session.core.start();
    await vi.waitFor(() => expect(faceOf(session).allow?.note).toBe(allowUnreadable()));
    expect(faceOf(session).canSign).toBe(false);
  });
});

describe("the routines that come with Sylo among the routines", () => {
  const plan = (change: Partial<ListedRoutine> = {}) =>
    listed("morning-plan", { title: "Morning plan", origin: "default", look: true, next: NOW + HOUR, ...change });

  test("a default is an ordinary row: its title, when it runs, its next time, pause and stop", () => {
    const session = fakeSession();
    session.list([plan(), listed("other", { title: "Inbox sweep", next: NOW + 2 * HOUR })]);
    const [row, other] = rowsOf(session);
    expect(row).toMatchObject({ title: "Morning plan", next: rowNext(NOW + HOUR, NOW), glyph: "on" });
    expect(row?.detail).toMatchObject({ action: "pause", canStop: true, title: "Morning plan", canEdit: true, origin: "default" });
    expect(row?.soon).toBe(soonWords(NOW + HOUR, NOW));
    // it differs from any other only in saying where it came from
    expect(row).toMatchObject({ origin: "default" });
    expect(
      Object.keys(row ?? {})
        .filter((key) => key !== "origin")
        .sort(),
    ).toEqual(Object.keys(other ?? {}).sort());
  });

  test("a routine's last run now, as your Sylo lists it, reaches its page as ranNowAt, and a routine without one has none", () => {
    const session = fakeSession();
    session.list([plan({ ranNow: NOW - HOUR }), listed("other", { title: "Inbox sweep", next: NOW + 2 * HOUR })]);
    const [row, other] = rowsOf(session);
    expect(row?.detail).toMatchObject({ ranNowAt: NOW - HOUR });
    expect(other?.detail).not.toHaveProperty("ranNowAt");
  });

  test("a routine naming skills can be changed only in Chat: its page has no Done", () => {
    const session = fakeSession();
    session.list([plan({ skills: [{ name: "plan", hash: "a".repeat(64) }] })]);
    expect(rowsOf(session)[0]?.detail).toMatchObject({ canEdit: false });
  });

  test("a paused default reads as any paused routine and offers Resume", () => {
    const session = fakeSession();
    session.list([plan({ state: "paused" })]);
    const row = rowsOf(session)[0];
    expect(row).toMatchObject({ glyph: "paused", detail: { action: "resume", canStop: true } });
  });

  test("a routine an older server lists as the inbox watch is an ordinary row too: its watch, cadence and plan are ignored", () => {
    const session = fakeSession();
    session.list([listed("inbox-watch", { title: "Check-ins", watch: true, cadence: "morning", plan: false, next: NOW + HOUR })]);
    const row = rowsOf(session)[0];
    expect(row).toMatchObject({ title: "Check-ins", glyph: "on", detail: { action: "pause", canStop: true } });
    expect(row).not.toHaveProperty("watch");
  });

  test("Today lists the routines the person asked for and not the ones that came with Sylo, which run through the day", () => {
    const session = fakeSession();
    session.list([plan(), listed("brief", { title: "Morning brief", next: NOW + HOUR })]);
    const shown = read(() => useRoutines(session.store, session.core)).routines;
    expect(shown).toHaveLength(2);
    expect(shown.map((each) => each.isDefault)).toEqual([true, undefined]);
    expect(askedRoutines(shown).map((each) => each.title)).toEqual(["Morning brief"]);
  });

  test("the account-wide pause holds a default like every routine: no next time", () => {
    const session = fakeSession();
    session.list([plan()], NOW - HOUR);
    const row = rowsOf(session)[0];
    expect(row?.next).toBeUndefined();
  });
});

describe("Run now on a routine's page", () => {
  const ended = (end: "done" | "failed" | "stopped" | "too_late", said: boolean): RunNowView => ({ state: "ended", ended: end, said });

  // every state the page can be in, to the one line under the button and whether the button is busy
  test.each<[string, RunNowView | undefined, string | undefined, boolean]>([
    ["idle: nothing asked yet", undefined, undefined, false],
    ["asking: the button is busy", { state: "asking" }, "Running. What it finds arrives in Chat.", true],
    ["running: busy until your Sylo says it ended", { state: "running" }, "Running. What it finds arrives in Chat.", true],
    ["started on a server that does not say when it ends", { state: "started" }, "Started. What it finds arrives in Chat.", false],
    ["done and it said something", ended("done", true), "Done. It's in Chat.", false],
    ["done and it found nothing", ended("done", false), "Nothing new right now.", false],
    ["failed", ended("failed", false), "It didn't finish. Try again later.", false],
    ["stopped", ended("stopped", false), "It didn't finish. Try again later.", false],
    ["its hour of waiting for keys went by", ended("too_late", false), "It didn't finish. Try again later.", false],
    ["refused: already running", { state: "refused", code: "running" }, "It's already running.", false],
    ["refused: the day's limit (unavailable)", { state: "refused", code: "unavailable" }, "It can't run right now. Try again later.", false],
    ["refused: no keys", { state: "refused", code: "locked" }, "It can't run right now. Try again later.", false],
    ["refused: a code a later version adds", { state: "refused", code: "somethingnew" }, "It can't run right now. Try again later.", false],
    ["not answered", { state: "offline" }, "Your Sylo didn't answer, so it may not have started.", false],
  ])("%s", (_name, run, line, busy) => {
    expect(runNowLine(run)).toBe(line);
    expect(runNowBusy(run)).toBe(busy);
  });

  test("says a failed run's line even when it said something before it failed", () => {
    expect(runNowLine(ended("failed", true))).toBe("It didn't finish. Try again later.");
  });

  test("the words are plain: no em dash, none of the words the copy lint bans, and the button's hint says what it does to the times", () => {
    const words = Object.values(RUN_NOW_WORDS);
    for (const text of words) {
      expect(text).not.toMatch(/—/u);
      expect(text).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|machines?|workers?)\b/iu);
    }
    expect(RUN_NOW_WORDS.label).toBe("Run now");
    expect(RUN_NOW_WORDS.hint).toBe("Runs it once now. Its times stay as they are.");
  });

  // review: the button is on the hub part of a routine that can be run from here, and nowhere else
  test("runNowShown: the hub of a routine this device can run, and not the words, the runs, the delete question or a routine it cannot run", () => {
    const can = { detail: { canRun: true } } as Pick<RoutineRow, "detail">;
    const cannot = { detail: { canRun: false } } as Pick<RoutineRow, "detail">;
    expect(runNowShown(can, "hub", "controls")).toBe(true);
    expect(runNowShown(can, "hub", "none")).toBe(true);
    expect(runNowShown(can, "hub", "question")).toBe(false);
    expect(runNowShown(can, "words", "controls")).toBe(false);
    expect(runNowShown(can, "runs", "controls")).toBe(false);
    expect(runNowShown(cannot, "hub", "controls")).toBe(false);
    expect(runNowShown({} as Pick<RoutineRow, "detail">, "hub", "controls")).toBe(false);
  });
});
