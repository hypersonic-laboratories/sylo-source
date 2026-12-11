// The hooks a screen that shows routines uses: the routines core for the signed-in session, the routine cards waiting for this device with
// their words written here from the schedule and the scopes, and the routines your Sylo lists. The core signs, renews and cancels; a screen
// only calls it and shows what these give: the routine card above the composer and Tasks' Routines (src/features/routines) draw them.

import type { ListedRoutine, RoutineCardFrame, Schedule } from "@sylo/protocol/client/frames";
import { useMemo, useSyncExternalStore } from "react";
import { i18n } from "../../i18n/index.ts";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { ChatSnapshot, ChatStore, RoutineAnswer, RoutineReceipt } from "../chat/store.ts";
import { useChatParts } from "../chat/use-chat-parts.ts";
import type { Endpoints } from "../config/endpoints.ts";
import type { ThisDevice } from "../device/this-device.ts";
import { useCardsShown } from "../diagnostics/cards-shown.ts";
import { holdsOwnLogin } from "../vault/pod-copy.ts";
import type { VaultCore } from "../vault/vault-core.ts";
import { type EditOutcome, type RoutineEdit, RoutinesCore, type RoutinesSnapshot, type RunEnd, type RunNowOutcome } from "./routines-core.ts";
import { TaskKeysCore } from "./task-keys.ts";

export type { EditOutcome, RoutineEdit, RunEnd };

import { allowanceLines, deviceZone, type RoutineWords, routineWords } from "./words.ts";

export interface RoutinesInput {
  /** The chat's connection, once the person is signed in and this device is on the account. */
  readonly chat: ChatStore | undefined;
  readonly device: ThisDevice | undefined;
  readonly endpoints: Endpoints | undefined;
  /** The session's tokens: the backend token puts deposits and writes the Unlock Log. */
  readonly sessions: SessionTokenSource | undefined;
  /** The Vault on this device, which a task's key and a routine's intent ask whether the person has a login that says "On its own" before they name `logins`; none on a device without one. */
  readonly vault?: Pick<VaultCore, "ownLogins" | "subscribe"> | undefined;
}

/**
 * The routines core while the person is signed in, or undefined where routines can't be signed here (no chat yet, no backend). The core for a task's own key
 * (./task-keys.ts) runs beside it on the same device, with no screen: a task that keeps going while the person is away is drawn from the chat's run book.
 */
export function routinesCore(h: Hooks, { chat, device, endpoints, sessions, vault }: RoutinesInput): RoutinesCore | undefined {
  const cores = h.memo(() => {
    const routines = sessions === undefined || endpoints === undefined ? undefined : device?.routines(() => sessions.backendToken(), endpoints.edgeOrigin);
    const ownLogin = vault === undefined ? undefined : () => holdsOwnLogin(vault);
    return chat === undefined || routines === undefined
      ? undefined
      : { core: new RoutinesCore(chat, routines, ownLogin), taskKeys: new TaskKeysCore(chat, routines, ownLogin) };
  }, [chat, device, endpoints, sessions, vault]);
  h.effect(() => {
    if (cores === undefined) {
      return;
    }
    cores.taskKeys.start(cores.core.start());
    return () => {
      cores.taskKeys.dispose();
      cores.core.dispose();
    };
  }, [cores]);
  return cores?.core;
}

export const useRoutinesCore = (...rest: Rest<typeof routinesCore>): ReturnType<typeof routinesCore> => routinesCore(reactHooks, ...rest);

/** A routine card as a screen shows it: what it says, written on this device, and where this device's answer stands. */
export interface RoutineCardShown {
  readonly cardId: string;
  /** The chat it was asked in: a side chat's id, absent for the main chat (client protocol, rule 111). Where it shows, in `core/chat/asks-by-chat.ts`. */
  readonly thread?: string;
  readonly words: RoutineWords;
  /** What your Sylo calls the routine, when the card carries it (client protocol, rule 873): its word, shown set apart from `words`. */
  readonly title?: string;
  /** A change to a routine your Sylo already runs, rather than a new one. */
  readonly isChange: boolean;
  /** Your Sylo opened it only to have this device sign the routine again, nothing changed, and why (capability `routine_resign`); absent from an older Sylo's card. */
  readonly resign?: { readonly why: "ends" | "expired" | "budget"; readonly ends?: number };
  /** When your Sylo stops waiting for an answer. */
  readonly expires: number;
  readonly answer: RoutineAnswer;
  /** This device is signing it: the deposit goes before the intent. */
  readonly isSigning: boolean;
  /**
   * Why this device couldn't sign it, if it couldn't: `cancelled` when the person dismissed the check (Face ID, a fingerprint, the passcode)
   * and nothing was signed, `unavailable` when no such check is set up on this device, or another code.
   */
  readonly failure?: string;
  /** The person has never signed a routine on this device: the card says who holds a routine's keys. */
  readonly isFirst: boolean;
  /** Names the card these words were written from: `sign` takes it back, so a yes signs only what this card showed. Absent on one that changed. */
  readonly reading?: string;
  /** Your Sylo sent the card again changed while it was open: `words` are not to be shown, nothing is signed for it, and it can still be declined. */
  readonly isChanged: boolean;
  /**
   * What it may do without asking (client protocol, rule 794): a line for each allowance, written here; `reading` while this device reads
   * them, `unreadable` for ones it can't read, which it signs nothing for. Absent on a card that carries none.
   */
  readonly allow?: readonly string[] | "reading" | "unreadable";
}

/** The card's `resign` member, when it carries one: the card asks only to sign the routine again. */
function resignOf(card: RoutineCardFrame): Pick<RoutineCardShown, "resign"> {
  return card.resign === undefined ? {} : { resign: card.resign };
}

export interface RoutineCardsState {
  /** The routine cards waiting for the person, oldest first. */
  readonly cards: readonly RoutineCardShown[];
  /** What became of the latest cards this device saw open, newest last. */
  readonly receipts: readonly RoutineReceipt[];
  /** Signs the card's routine with this device's presence key and sends it, for the card as it was shown (`reading`): nothing otherwise. */
  sign(cardId: string, reading: string | undefined): void;
  /** Says no: no routine is made. */
  decline(cardId: string): void;
}

/** A routine your Sylo lists, as a screen shows it. Its title is your Sylo's word; when and what it reads are written here. */
export interface RoutineShown {
  readonly id: string;
  readonly title?: string;
  readonly words: RoutineWords;
  /** Its times and days as your Sylo lists them: what the edit page changes. */
  readonly schedule: Schedule;
  /** The root its newest signed change is under: what an edit page started from names, so a change from a page out of date is refused (client protocol, rule 992). */
  readonly root: string;
  /** What it does, in the person's own words, while your Sylo can read them (client protocol, rule 992). */
  readonly instructions?: string;
  /** Whether this device can sign a change of it: not one that names skills, which no device signs yet. */
  readonly canEdit: boolean;
  readonly state: ListedRoutine["state"];
  /** Its next time, while it runs. */
  readonly next?: number;
  /** What it waits on a device for, which this device sends on its own when it can. */
  readonly needs?: ListedRoutine["needs"];
  /** A pause (true) or resume (false) on its way from this device. */
  readonly pausing?: boolean;
  /** This device is stopping it for good. */
  readonly isRemoving: boolean;
  /** This device asked to run it now, and your Sylo hasn't answered yet. */
  readonly isStarting?: boolean;
  /** What the latest run now this device asked for came to. */
  readonly ranNow?: RunNowOutcome;
  /** When the last run now of it, from any device, ended `done`, as your Sylo lists it (capability `routine_ran_now`): the Last run tile shows the later of this and its newest receipt. */
  readonly ranNowAt?: number;
  /** Where the run now this device asked for stands, for the page's button and the line under it; none before one was asked, and none again `RUN_LINE_MS` after it came to something. */
  readonly run?: RunNowView;
  /** It is the inbox watch of an older Sylo, which reads mail only under a release and is never run now (client protocol, rule 133). */
  readonly isWatch?: true;
  /** It came with Sylo rather than from the person (client protocol, rule 989). */
  readonly isDefault?: true;
}

/**
 * Where a run now this device asked for stands (client protocol, rules 132 to 136): asked and not answered, running until your Sylo says it ended, started on a
 * connection that will not say, ended (and whether it said anything), refused with your Sylo's code, or not answered at all.
 */
export type RunNowView =
  | { readonly state: "asking" }
  | { readonly state: "running" }
  | { readonly state: "started" }
  | ({ readonly state: "ended" } & RunEnd)
  | { readonly state: "refused"; readonly code: string }
  | { readonly state: "offline" };

export interface RoutinesState {
  /** Whether your Sylo lists routines on this connection yet. */
  readonly isListed: boolean;
  readonly routines: readonly RoutineShown[];
  /** Since when background work has been paused because none of the person's devices was used (client protocol, rule 118). */
  readonly pausedSince?: number;
  pause(id: string): void;
  resume(id: string): void;
  /** Stops a routine for good. */
  remove(id: string): void;
  /** Changes a routine's title, words or schedule, signed here and sent (client protocol, rule 992): what came of it. */
  edit(id: string, change: RoutineEdit): Promise<EditOutcome>;
  /** Runs a routine now (client protocol, rule 132); a sample of the list may leave it out, and its page then shows no button. */
  runNow?(id: string): Promise<RunNowOutcome>;
}

/** The routines as `useRoutines` gives them: with `runNow`, which a sample of the list may leave out. */
export interface LiveRoutinesState extends RoutinesState {
  /** Runs a routine now, outside its schedule, under this session's keys (client protocol, rule 132): what came of it, for the button. */
  runNow(id: string): Promise<RunNowOutcome>;
}

/** Where a routine's run now stands, from the core's snapshot: the button is busy while it is asked and while it runs, and each end has its line. */
export function runNowView(state: Pick<RoutinesSnapshot, "starting" | "ranNow" | "waitingForEnd" | "ended">, routine: string): RunNowView | undefined {
  if (state.starting.has(routine)) {
    return { state: "asking" };
  }
  const ran = state.ranNow.get(routine);
  if (ran === undefined) {
    return undefined;
  }
  if (ran.outcome === "refused") {
    return { state: "refused", code: ran.code };
  }
  if (ran.outcome === "offline") {
    return { state: "offline" };
  }
  const ended = state.ended.get(routine);
  if (ended !== undefined) {
    return { state: "ended", ...ended };
  }
  return { state: state.waitingForEnd.has(routine) ? "running" : "started" };
}

const NO_STORE = (): (() => void) => () => undefined;
const NO_CHAT: Pick<ChatSnapshot, "routineCards" | "routineReceipts" | "routines" | "routinesPausing"> = Object.freeze({
  routineCards: [],
  routineReceipts: [],
  routines: undefined,
  routinesPausing: new Map<string, boolean>(),
});
const NO_CORE: RoutinesSnapshot = Object.freeze({
  signing: new Set<string>(),
  failed: new Map<string, string>(),
  removing: new Set<string>(),
  hasSigned: true,
  signed: new Map(),
  starting: new Set<string>(),
  ranNow: new Map<string, RunNowOutcome>(),
  waitingForEnd: new Set<string>(),
  ended: new Map<string, RunEnd>(),
  allowances: new Map(),
});

/** The routine cards and their receipts of the chat, and nothing else of it: a streamed word or a presence frame does not draw the dock. */
const CARD_PARTS = ["routineCards", "routineReceipts"] as const;
/** The language on screen, so words written here are written again when it changes (a hook that is not under the Provider, as the tests' roots are not). */
function useLocale(): string {
  return useSyncExternalStore(
    (listener) => i18n.on("change", listener),
    () => i18n.locale,
  );
}

/** The routines your Sylo lists, and which of them this device is pausing. */
const ROUTINE_PARTS = ["routines", "routinesPausing"] as const;

function useCore(core: RoutinesCore | undefined): RoutinesSnapshot {
  const snapshot = () => core?.getSnapshot() ?? NO_CORE;
  return useSyncExternalStore(core?.subscribe ?? NO_STORE, snapshot, snapshot);
}

/** The routine cards waiting in the chat with your Sylo as a screen shows them, and what became of the latest ones; none while there's no chat. */
function useCardsAsShown(
  store: ChatStore | undefined,
  core: RoutinesCore | undefined,
): { cards: readonly RoutineCardShown[]; receipts: readonly RoutineReceipt[] } {
  const chat = useChatParts(store, CARD_PARTS, NO_CHAT);
  const state = useCore(core);
  const zone = useMemo(() => deviceZone(), []);
  const locale = useLocale();
  const cards = useMemo(
    () =>
      chat.routineCards
        .filter(({ card }) => card.look !== true)
        .map(({ card, answer, reading, isChanged }): RoutineCardShown => {
          const failure = state.failed.get(card.cardId);
          const allow = allowShown(card.allow, state);
          return {
            cardId: card.cardId,
            ...(card.thread === undefined ? {} : { thread: card.thread }),
            words: routineWords(card.schedule, card.scopes, zone),
            ...(card.title === undefined ? {} : { title: card.title }),
            isChange: card.routine !== undefined,
            ...resignOf(card),
            expires: card.expires,
            answer,
            isSigning: state.signing.has(card.cardId),
            ...(failure === undefined ? {} : { failure }),
            isFirst: !state.hasSigned,
            ...(reading === undefined ? {} : { reading }),
            isChanged: isChanged === true,
            ...(allow === undefined ? {} : { allow }),
          };
        }),
    [chat.routineCards, state, zone, locale],
  );
  return { cards, receipts: chat.routineReceipts };
}

/** The routine cards of the chat with your Sylo, re-rendered when they change; none while there's no chat. */
export function useRoutineCards(store: ChatStore | undefined, core: RoutinesCore | undefined): RoutineCardsState {
  const { cards, receipts } = useCardsAsShown(store, core);
  useCardsShown(
    "routine",
    cards.map((card) => card.cardId),
  );
  // one object while the cards, the receipts and the core are the same: the dock above the composer is handed it and draws again only when it changes
  return useMemo(
    () => ({
      cards,
      receipts,
      sign: (cardId, reading) => void core?.sign(cardId, reading),
      decline: (cardId) => core?.decline(cardId),
    }),
    [cards, receipts, core],
  );
}

/**
 * The new routines asked for and waiting for the person's signature, oldest first: what Tasks' Routines lists beside the ones signed. A change to a routine
 * that is kept is not one (that routine has its row). It reports no card as shown: the dock above the composer is where a card is shown and answered.
 */
export function useWaitingRoutines(store: ChatStore | undefined, core: RoutinesCore | undefined): readonly RoutineCardShown[] {
  const { cards } = useCardsAsShown(store, core);
  return useMemo(() => cards.filter((card) => !card.isChange), [cards]);
}

/** A card's allowances as it shows them (client protocol, rule 794): a line each once read here, or where reading them stands. */
function allowShown(allow: string | undefined, state: RoutinesSnapshot): RoutineCardShown["allow"] {
  if (allow === undefined) {
    return undefined;
  }
  const read = state.allowances.get(allow);
  if (read === undefined) {
    return "reading";
  }
  return read === "unreadable" ? read : allowanceLines(read);
}

/** A routine your Sylo lists as a screen shows it: when and what it reads written here, and where this device's asks of it stand. */
function shownRoutine(listed: ListedRoutine, pausing: boolean | undefined, state: RoutinesSnapshot, zone: string | undefined): RoutineShown {
  const ranNow = state.ranNow.get(listed.routine);
  const run = runNowView(state, listed.routine);
  const scopes = [...new Set(listed.scopes.map((named) => named.scope))];
  return {
    id: listed.routine,
    ...(listed.title === undefined ? {} : { title: listed.title }),
    words: routineWords(listed.schedule, scopes, zone),
    schedule: listed.schedule,
    root: listed.root,
    ...(listed.instructions === undefined ? {} : { instructions: listed.instructions }),
    canEdit: listed.skills === undefined || listed.skills.length === 0,
    state: listed.state,
    ...(listed.next === undefined ? {} : { next: listed.next }),
    ...(listed.needs === undefined ? {} : { needs: listed.needs }),
    ...(pausing === undefined ? {} : { pausing }),
    isRemoving: state.removing.has(listed.routine),
    ...(state.starting.has(listed.routine) ? { isStarting: true } : {}),
    ...(ranNow === undefined ? {} : { ranNow }),
    ...(listed.ranNow === undefined ? {} : { ranNowAt: listed.ranNow }),
    ...(run === undefined ? {} : { run }),
    ...(listed.watch === true ? { isWatch: true as const } : {}),
    ...(listed.origin === "default" ? { isDefault: true as const } : {}),
  };
}

/** The routines your Sylo lists, re-rendered when they change; none while there's no chat. */
export function useRoutines(store: ChatStore | undefined, core: RoutinesCore | undefined): LiveRoutinesState {
  const chat = useChatParts(store, ROUTINE_PARTS, NO_CHAT);
  const state = useCore(core);
  const zone = useMemo(() => deviceZone(), []);
  const locale = useLocale();
  const routines = useMemo(
    () =>
      (chat.routines?.routines ?? [])
        .filter((listed) => listed.app !== true)
        .map((listed) => shownRoutine(listed, chat.routinesPausing.get(listed.routine), state, zone)),
    [chat.routines, chat.routinesPausing, state, zone, locale],
  );
  const pausedSince = chat.routines?.paused;
  return {
    isListed: chat.routines !== undefined,
    routines,
    ...(pausedSince === undefined ? {} : { pausedSince }),
    pause: (id) => core?.pause(id, true),
    resume: (id) => core?.pause(id, false),
    remove: (id) => void core?.remove(id),
    edit: (id, change) => core?.edit(id, change) ?? Promise.resolve({ outcome: "offline" }),
    runNow: (id) => core?.runNow(id) ?? Promise.resolve({ outcome: "offline" }),
  };
}
