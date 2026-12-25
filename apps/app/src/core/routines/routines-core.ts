// Routines from this device (client protocol, rules 111 to 120; key release spec, rules 38, 40, 44 and 45): a routine card signed with the
// presence key once the person says yes, its deposit put before the intent goes; a change's replaced root cancelled silently once the list names it;
// a card that only looks signed at once with the background key; renewals signed silently when epochs turn; deposits made again when your Sylo says one is missing; and the cancel statement a routine your
// Sylo lists as stopping asks for. No screen of its own: the hooks in use-routines.ts hand all of it to whichever screen shows routines.
import type { ListedRoutine, RoutinesFrame, Schedule } from "@sylo/protocol/client/frames";
import type { RoutineAllowance } from "@sylo/protocol/client/routine-allow";
import type { RoutineCardView, RoutineEvent } from "../chat/store.ts";
import { presenceRole } from "../device/custody-state.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { newId } from "../platform/random.ts";
import { mayNameLogins } from "../vault/pod-copy.ts";
import { isLookShaped } from "./look.ts";
import type { AppRoutineDraft, RoutineDevice, StorageStarts } from "./routine-device.ts";

/** What the core needs of the chat's connection: its routine cards and list, the frames it sends, and hearing about routines. */
export interface RoutinesChat {
  getSnapshot(): {
    readonly routineCards: readonly RoutineCardView[];
    readonly routines: RoutinesFrame | undefined;
    readonly isCompanion?: boolean | undefined;
  };
  /** Sends the intent if `reading` still names the card the chat holds; whether it is on its way. */
  signRoutine(cardId: string, intent: string, reading: string | undefined): boolean;
  declineRoutine(cardId: string): void;
  renewRoutine(routine: string, intent: string, intentId: string): void;
  pauseRoutine(routine: string, paused: boolean): void;
  /** Sends the routine intent this device signed for one schedule entry of a pod app (capability `pod_app_routines`); whether it is on its way. A chat without it can't. */
  appRoutine?(app: string, version: number, run: string, intent: string): boolean;
  /** Asks for a run now; a chat without it can't, and every run now it is asked for is `offline`. */
  runRoutine?(routine: string, requestId: string): void;
  /** Whether this connection is told how a run now ended (capability `routine_run_end`): a chat without it, or a server that does not speak it, is not. */
  readonly takesRoutineRunEnd?: boolean;
  /** Whether the copies of "On its own" logins are kept on this connection (capability `vault_pod`): a routine's intent names `logins` only where they are. */
  readonly takesVaultPod?: boolean;
  /** The list of copies the connection was told last: `on` is false where this Sylo keeps none, and then no intent names `logins`. */
  readonly podLoginsHeard?: { readonly on: boolean; readonly makes?: true } | undefined;
  /** Changes a routine with an intent this device signed (client protocol, rule 992); a chat without it can't, and every change is `offline`. */
  setRoutine?(
    opId: string,
    routine: string,
    change: { readonly replaces: string; readonly title?: string; readonly instructions?: string; readonly intent?: string },
  ): void;
  onRoutines(listener: (event: RoutineEvent) => void): () => void;
}

/**
 * What a run now came to (client protocol, rules 132 and 133): started, refused with your Sylo's code (`unknown_routine`, `stopping`,
 * `running`, `locked`, `unavailable`, or one a later version adds), or `offline`: your Sylo couldn't be asked, or didn't answer, so it may
 * or may not have started.
 */
export type RunNowOutcome = { readonly outcome: "started" } | { readonly outcome: "refused"; readonly code: string } | { readonly outcome: "offline" };

/** How a run now ended and whether it said anything (client protocol, rule 134, capability `routine_run_end`): content-free, as your Sylo tells it. */
export interface RunEnd {
  readonly ended: "done" | "failed" | "stopped" | "too_late";
  readonly said: boolean;
}

export interface RoutinesSnapshot {
  /** The cards this device is signing now: the intent goes once its deposit is put. */
  readonly signing: ReadonlySet<string>;
  /** Why this device couldn't sign a card, by card: the crypto core's code, `no_device`, or `card_changed` for a card that no longer reads as pressed. */
  readonly failed: ReadonlyMap<string, string>;
  /** The routines being stopped for good from this device. */
  readonly removing: ReadonlySet<string>;
  /** Whether this device has signed a routine before: the first card says who holds a routine's keys. */
  readonly hasSigned: boolean;
  /** The routine cards this device signed in this run of the app, by card: the routine the intent named and the schedule the card showed. */
  readonly signed: ReadonlyMap<string, SignedHere>;
  /** The routines this device asked to run now that your Sylo hasn't answered for yet. */
  readonly starting: ReadonlySet<string>;
  /** What the latest run now this device asked for each routine came to, in this run of the app. */
  readonly ranNow: ReadonlyMap<string, RunNowOutcome>;
  /** The routines whose run now this device started on a connection that will say when it ends: running until that comes (or `RUN_LINE_MS` passes). */
  readonly waitingForEnd: ReadonlySet<string>;
  /** How the latest run now of each routine ended, in this run of the app: told to every device of the person, so a run another device or a chat request started is here too. */
  readonly ended: ReadonlyMap<string, RunEnd>;
  /**
   * What each routine card's allowances object says, read on this device, by the object's text (client protocol, rule 794): `unreadable` for
   * one it can't read, which it signs nothing for. One not here yet is still being read.
   */
  readonly allowances: ReadonlyMap<string, readonly RoutineAllowance[] | "unreadable">;
}

/** What the person changes about a routine on this device's edit page: any of its title, its words and its schedule. */
export interface RoutineEdit {
  /** The root the page started from (a listed routine's `root`); your Sylo refuses the change as `stale` when the routine has another by now. */
  readonly replaces: string;
  readonly title?: string;
  readonly instructions?: string;
  readonly schedule?: Schedule;
}

/**
 * What a change came to (client protocol, rule 992): `done`; `refused` with your Sylo's code (`stale`: the routine changed since the page was shown); `offline`, so it may or may not have gone through; or `unsigned`, this
 * device signed nothing (the person dismissed the check, the routine isn't listed, or this device can't sign it) and nothing was sent.
 */
export type EditOutcome =
  | { readonly outcome: "done" }
  | { readonly outcome: "refused"; readonly code: string }
  | { readonly outcome: "offline" }
  | { readonly outcome: "unsigned"; readonly code: string };

/** How long a change waits for your Sylo's answer before it counts as `offline`. */
export const EDIT_ANSWER_MS = 20_000;

/** A routine card signed on this device: the routine's id (made here for a new one, crypto objects rule 29) and its schedule. */
export interface SignedHere {
  readonly routine: string;
  readonly schedule: Schedule;
  /** The person did not sign it: a look card this device signed by itself (`#signLooks`), which asks nothing of them, not even for notifications. */
  readonly silent?: true;
}

const EMPTY: RoutinesSnapshot = Object.freeze({
  signing: new Set<string>(),
  failed: new Map<string, string>(),
  removing: new Set<string>(),
  hasSigned: true,
  signed: new Map<string, SignedHere>(),
  starting: new Set<string>(),
  ranNow: new Map<string, RunNowOutcome>(),
  waitingForEnd: new Set<string>(),
  ended: new Map<string, RunEnd>(),
  allowances: new Map<string, readonly RoutineAllowance[] | "unreadable">(),
});
/** How long a run now waits for your Sylo's answer before it counts as `offline`. */
export const RUN_NOW_ANSWER_MS = 20_000;
/** How long what became of a run now stays on a routine's page: its line is gone after this, so a day-old "Done" never stands there, and a lost end notice cannot keep the button busy. */
export const RUN_LINE_MS = 10 * 60_000;

export class RoutinesCore {
  readonly #chat: RoutinesChat;
  readonly #device: RoutineDevice;
  readonly #listeners = new Set<() => void>();
  readonly #stopHearing: () => void;
  #snapshot: RoutinesSnapshot = EMPTY;
  /** A change's card, signed from here, with the root it replaces: cancelled once the card shows it signed (rule 44). */
  readonly #replacing = new Map<string, string>();
  /** What this run of the app already did for a listed routine, so a list sent again asks for nothing twice. */
  readonly #renewedFrom = new Set<string>();
  readonly #redeposited = new Set<string>();
  /** The allowances objects read or being read, so each is read once. */
  readonly #reading = new Set<string>();
  readonly #stopped = new Set<string>();
  /** The replaced roots this run of the app sent a cancel for. */
  readonly #cancelledRoots = new Set<string>();
  /** The storage starts this run of the app last gave the device, so a list sent again sends no cancel again. */
  #starts: StorageStarts = {};
  /** The timer that takes a routine's run-now line away, by routine. */
  readonly #lineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Each run now on its way, by its request id: the routine, and who waits for its answer. */
  readonly #asked = new Map<string, { readonly routine: string; readonly settle: (outcome: RunNowOutcome) => void }>();
  /** The look cards this run of the app already handled, so a card sent again asks for nothing twice. */
  readonly #looked = new Set<string>();
  /** Each change on its way, by its op id: who waits for its answer. */
  readonly #edits = new Map<string, (outcome: EditOutcome) => void>();

  /** Whether the person has a login that says "On its own"; absent where this device holds no Vault (a build with none, a companion), which never names `logins`. */
  readonly #ownLogin: (() => Promise<boolean>) | undefined;
  /** The routines this run of the app began to re-sign for `logins`, by the intent they had, so a list sent again asks the person once, and again only after the check was answered or dismissed with a new intent. */
  readonly #leased = new Set<string>();

  constructor(chat: RoutinesChat, device: RoutineDevice, ownLogin?: () => Promise<boolean>) {
    this.#chat = chat;
    this.#device = device;
    this.#ownLogin = ownLogin;
    this.#stopHearing = chat.onRoutines((event) => this.#heard(event));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): RoutinesSnapshot => this.#snapshot;

  /** Reads whether this device has signed one before, and sends again the cancel statements the key-release Worker hasn't recorded. */
  async start(): Promise<void> {
    for (const { card } of this.#chat.getSnapshot().routineCards) {
      this.#readAllowances(card.allow);
    }
    this.#set({ hasSigned: await this.#device.hasSigned() });
    this.#signLooks();
    const list = this.#chat.getSnapshot().routines;
    if (list !== undefined) {
      this.#tend(list);
    }
    await this.#device.resendCancels();
  }

  dispose(): void {
    this.#stopHearing();
    this.#listeners.clear();
    for (const { settle } of [...this.#asked.values()]) {
      settle({ outcome: "offline" });
    }
    for (const settle of [...this.#edits.values()]) {
      settle({ outcome: "offline" });
    }
    // after the settling above, which sets a line's timer
    for (const timer of this.#lineTimers.values()) {
      clearTimeout(timer);
    }
    this.#lineTimers.clear();
  }

  /**
   * Signs every open card that carries `look` and reads as a routine that can only look (`isLookShaped`, this device's own check), at once and with no screen:
   * the background key asks the person for nothing. A `look` card that reads otherwise is declined, never signed. Each card is handled once per run of the app.
   */
  #signLooks(): void {
    for (const view of this.#chat.getSnapshot().routineCards) {
      const { card } = view;
      // A card drawn from what the last launch kept is not signed: no connection has named it, and the sync may find it ended. It is looked at again when one does (`synced`).
      if (
        card.look !== true ||
        card.state !== "open" ||
        this.#looked.has(card.cardId) ||
        view.isChanged === true ||
        view.isUnconfirmed === true ||
        view.reading === undefined
      ) {
        continue;
      }
      this.#looked.add(card.cardId);
      if (isLookShaped(card)) {
        void this.sign(card.cardId, view.reading);
      } else {
        appLog.record("routine.signed", { card: card.cardId, outcome: "not_look" });
        this.decline(card.cardId);
      }
    }
  }

  /**
   * The person says yes to routine card `cardId` as the screen showed it (`reading`, from the card's view): this device signs its routine
   * intent with the presence key (the background key for a look card, `#signLooks`), puts the deposit and logs it, then sends the intent
   * (client protocol, rule 113). A deposit the backend didn't take is made again when your Sylo says it's missing.
   *
   * Only the card the yes was given to is signed: one that reads otherwise by now, or that changed while it was open, gets no signature,
   * and an intent whose card changed while its deposit was being put isn't sent.
   */
  async sign(cardId: string, reading: string | undefined): Promise<void> {
    const view = this.#chat.getSnapshot().routineCards.find((each) => each.card.cardId === cardId);
    if (view === undefined || this.#snapshot.signing.has(cardId)) {
      return;
    }
    if (view.isChanged === true || view.reading === undefined || view.reading !== reading) {
      appLog.record("routine.signed", { card: cardId, outcome: "card_changed" });
      this.#set({ failed: new Map([...this.#snapshot.failed, [cardId, "card_changed"]]) });
      return;
    }
    const { card } = view;
    const replaced = card.routine === undefined ? undefined : this.#listed(card.routine)?.root;
    this.#set({ signing: new Set([...this.#snapshot.signing, cardId]), failed: without(this.#snapshot.failed, cardId) });
    try {
      const prepared = await this.#device.sign(card, await this.#mayLease());
      appLog.record("routine.signed", { card: cardId, role: presenceRole(), outcome: prepared.ok ? "signed" : prepared.code });
      if (!prepared.ok) {
        this.#set({ failed: new Map([...this.#snapshot.failed, [cardId, prepared.code]]) });
        return;
      }
      if (!this.#chat.signRoutine(cardId, prepared.intent, reading)) {
        this.#set({ failed: new Map([...this.#snapshot.failed, [cardId, "card_changed"]]) });
        return;
      }
      if (replaced !== undefined) {
        this.#replacing.set(cardId, replaced);
      }
      const here: SignedHere = { routine: prepared.routine, schedule: card.schedule, ...(card.look === true ? { silent: true as const } : {}) };
      this.#set({ hasSigned: true, signed: new Map([...this.#snapshot.signed, [cardId, here]]) });
    } finally {
      this.#set({ signing: withoutItem(this.#snapshot.signing, cardId) });
    }
  }

  /**
   * Signs the routine an app's grant sheet asks for with the presence key and sends it as `app_routine` (client protocol, rule 1094): no card, and nothing in the thread. The draft
   * comes from the app's verified manifest (`appRoutineDrafts`); false when this device can't sign it or the connection does not take it.
   */
  async signApp(app: string, version: number, run: string, draft: AppRoutineDraft): Promise<boolean> {
    // a browser companion signs nothing: its connection is refused the frame
    if (this.#chat.appRoutine === undefined || this.#chat.getSnapshot().isCompanion === true) {
      return false;
    }
    const prepared = await this.#device.signApp(draft);
    appLog.record("routine.signed", { card: "pod-app", role: presenceRole(), outcome: prepared.ok ? "signed" : prepared.code });
    if (!prepared.ok) {
      return false;
    }
    this.#set({ hasSigned: true });
    return this.#chat.appRoutine(app, version, run, prepared.intent);
  }

  /** The person says no to routine card `cardId`. A no already on its way for it is not sent again by a second press. */
  decline(cardId: string): void {
    const answer = this.#chat.getSnapshot().routineCards.find((each) => each.card.cardId === cardId)?.answer;
    if (answer?.kind === "sending" && answer.decision === "decline") {
      return;
    }
    this.#chat.declineRoutine(cardId);
  }

  /** Pauses `routine`, or resumes it: your Sylo's own record, no presence key needed (rule 115). */
  pause(routine: string, paused: boolean): void {
    this.#chat.pauseRoutine(routine, paused);
  }

  /** Stops `routine` for good: a cancel statement this device signs, which your Sylo and the key-release Worker keep for good (rule 117). */
  async remove(routine: string): Promise<void> {
    if (this.#snapshot.removing.has(routine)) {
      return;
    }
    this.#stopped.add(routine);
    this.#set({ removing: new Set([...this.#snapshot.removing, routine]) });
    try {
      await this.#device.cancel({ routine });
    } finally {
      this.#set({ removing: withoutItem(this.#snapshot.removing, routine) });
    }
  }

  /**
   * Asks your Sylo to run `routine` now, outside its schedule (client protocol, rules 132 to 136): under the session's keys, with nothing of
   * its schedule changed. Resolves with what came of it; one already on its way from this device is refused here as `running`.
   */
  runNow(routine: string): Promise<RunNowOutcome> {
    if (this.#snapshot.starting.has(routine)) {
      return Promise.resolve({ outcome: "refused", code: "running" });
    }
    const requestId = newId();
    // a new run starts a new line: what the last one came to is not this one's
    this.#forgetLine(routine);
    this.#set({ starting: new Set([...this.#snapshot.starting, routine]) });
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle({ outcome: "offline" }), RUN_NOW_ANSWER_MS);
      const settle = (outcome: RunNowOutcome) => {
        if (!this.#asked.delete(requestId)) {
          return;
        }
        clearTimeout(timer);
        // a started run is waited on to its end only where the connection will say it; elsewhere the line stays "Started" until it goes
        const waits = outcome.outcome === "started" && this.#chat.takesRoutineRunEnd === true;
        this.#set({
          starting: withoutItem(this.#snapshot.starting, routine),
          ranNow: new Map([...this.#snapshot.ranNow, [routine, outcome]]),
          ...(waits ? { waitingForEnd: new Set([...this.#snapshot.waitingForEnd, routine]) } : {}),
        });
        this.#expireLine(routine);
        resolve(outcome);
      };
      this.#asked.set(requestId, { routine, settle });
      if (this.#chat.runRoutine === undefined) {
        settle({ outcome: "offline" });
      } else {
        this.#chat.runRoutine(routine, requestId);
      }
    });
  }

  /**
   * Changes `routine` as the person asked on its edit page (client protocol, rule 992), from the root the page started from. A change of the schedule is signed here
   * (a routine intent for the schedule it will have), its deposit put, and sent with the words that changed; a change of words alone signs nothing, because the intent
   * never covered the words. Resolves with what came of it. The root it replaces is cancelled from the list, not from this answer (`#tend`): the answer may never come.
   */
  async edit(routine: string, change: RoutineEdit): Promise<EditOutcome> {
    const listed = this.#listed(routine);
    if (listed === undefined) {
      return { outcome: "unsigned", code: "unknown_routine" };
    }
    if (this.#chat.setRoutine === undefined) {
      return { outcome: "offline" };
    }
    let intent: string | undefined;
    if (change.schedule !== undefined) {
      const prepared = await this.#device.signEdit(listed, change.schedule, await this.#mayLease());
      // An edit is not a card's signing: it is logged as an edit, and counts for no signed routine.
      appLog.record("routine.edited", { role: presenceRole(), outcome: prepared.ok ? "signed" : prepared.code });
      if (!prepared.ok) {
        return { outcome: "unsigned", code: prepared.code };
      }
      intent = prepared.intent;
    }
    const opId = newId();
    return new Promise<EditOutcome>((resolve) => {
      const timer = setTimeout(() => settle({ outcome: "offline" }), EDIT_ANSWER_MS);
      const settle = (answer: EditOutcome) => {
        if (!this.#edits.delete(opId)) {
          return;
        }
        clearTimeout(timer);
        resolve(answer);
      };
      this.#edits.set(opId, settle);
      this.#chat.setRoutine?.(opId, routine, {
        replaces: change.replaces,
        ...(change.title === undefined ? {} : { title: change.title }),
        ...(change.instructions === undefined ? {} : { instructions: change.instructions }),
        ...(intent === undefined ? {} : { intent }),
      });
    });
  }

  #heard(event: RoutineEvent): void {
    if (event.kind === "routine_set" || event.kind === "routine_run") {
      this.#answered(event);
    } else if (event.kind === "routine_run_end") {
      this.#set({
        waitingForEnd: withoutItem(this.#snapshot.waitingForEnd, event.routine),
        ended: new Map([...this.#snapshot.ended, [event.routine, { ended: event.ended, said: event.said }]]),
      });
      this.#expireLine(event.routine);
    } else if (event.kind === "routine_card" && event.card.state === "open") {
      this.#readAllowances(event.card.allow);
      if (event.card.look === true) {
        // the card is in the chat's snapshot by the time this runs
        queueMicrotask(() => this.#signLooks());
      }
    } else if (event.kind === "synced") {
      // the sync has named what is still open: the look cards that were only drawn from what was kept can be signed now
      queueMicrotask(() => this.#signLooks());
    } else if (event.kind === "routines") {
      this.#tend(event.routines);
    } else if (event.kind === "routine_card" && event.card.state !== "open") {
      const replaced = this.#replacing.get(event.card.cardId);
      this.#replacing.delete(event.card.cardId);
      // The new root runs alone once the old one is cancelled (key release spec, rule 44). A Sylo that lists `replaced` has said so already; this is for one that doesn't.
      if (replaced !== undefined && event.card.state === "signed") {
        this.#cancelReplaced(replaced);
      }
    }
  }

  /** Takes a routine's run-now line away `RUN_LINE_MS` from now (again from now if it was set before). */
  #expireLine(routine: string): void {
    const before = this.#lineTimers.get(routine);
    if (before !== undefined) {
      clearTimeout(before);
    }
    this.#lineTimers.set(
      routine,
      setTimeout(() => this.#forgetLine(routine), RUN_LINE_MS),
    );
  }

  /** What a routine's last run now came to, forgotten: its page shows no line and its button is the button again. */
  #forgetLine(routine: string): void {
    const timer = this.#lineTimers.get(routine);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#lineTimers.delete(routine);
    }
    const { ranNow, ended, waitingForEnd } = this.#snapshot;
    if (ranNow.has(routine) || ended.has(routine) || waitingForEnd.has(routine)) {
      this.#set({
        ranNow: new Map([...ranNow].filter(([each]) => each !== routine)),
        ended: new Map([...ended].filter(([each]) => each !== routine)),
        waitingForEnd: withoutItem(waitingForEnd, routine),
      });
    }
  }

  /** Your Sylo's answer to a change or a run now: whoever waits for it hears it. */
  #answered(event: Extract<RoutineEvent, { readonly kind: "routine_set" | "routine_run" }>): void {
    if (event.kind === "routine_set") {
      this.#edits.get(event.opId)?.(event.outcome === "refused" ? { outcome: "refused", code: event.code ?? "refused" } : { outcome: event.outcome });
    } else {
      this.#asked
        .get(event.requestId)
        ?.settle(event.outcome === "refused" ? { outcome: "refused", code: event.code ?? "refused" } : { outcome: event.outcome });
    }
  }

  /** Cancels a root a change replaced, once: an id this run of the app already cancelled is not sent again (a statement is kept for good and sent again until recorded). */
  #cancelReplaced(root: string): void {
    if (!this.#cancelledRoots.has(root)) {
      this.#cancelledRoots.add(root);
      void this.#device.cancel({ intent: root });
    }
  }

  /**
   * What the list asks of a device: a cancel for a routine stopping, a cancel for each root a change replaced (`replaced`: the routine is listed under its new root, and
   * stays under the old one too until the cancel is recorded, so this holds whichever connection heard a change's answer, or none), a renewal when epochs turned, a deposit
   * made again, and every cancel kept sent again when the key-release Worker's storage or your Sylo's own began anew. A root any listed routine names as its own is never cancelled here.
   */
  #tend(list: RoutinesFrame): void {
    const starts = {
      ...this.#starts,
      ...(list.releases === undefined ? {} : { releases: list.releases.since }),
      ...(list.began === undefined ? {} : { sylo: list.began }),
    };
    if (starts.releases !== this.#starts.releases || starts.sylo !== this.#starts.sylo) {
      this.#starts = starts;
      void this.#device.resendCancels(starts).catch(() => undefined);
    }
    this.#cancelReplacedBy(list);
    for (const listed of list.routines) {
      if (listed.state === "stopping" && !this.#stopped.has(listed.routine)) {
        this.#stopped.add(listed.routine);
        void this.#device.cancel({ routine: listed.routine });
        continue;
      }
      if (listed.needs === "deposit" && !this.#redeposited.has(listed.intent)) {
        this.#redeposited.add(listed.intent);
        void this.#device.redeposit(listed);
      }
      this.#leaseLogins(listed);
      if ((listed.needs === "renewal" || this.#device.needsRenewal(listed)) && !this.#renewedFrom.has(listed.intent)) {
        this.#renewedFrom.add(listed.intent);
        void this.#renew(listed);
      }
    }
  }

  /** Whether an intent this device signs now names `logins`: it may (`mayNameLogins`) and its chain lists the epoch, which comes with the first copy of an "On its own" login. */
  async #mayLease(): Promise<boolean> {
    return (await mayNameLogins(this.#chat, this.#ownLogin)) && (await this.#device.hasLoginsEpoch().catch(() => false));
  }

  /** A cancel for each root the list says a change replaced, unless a listed routine names it as its own, or its routine is stopping (that cancel covers it). */
  #cancelReplacedBy(list: RoutinesFrame): void {
    const live = new Set(list.routines.flatMap((listed) => [listed.root, listed.intent]));
    for (const listed of list.routines) {
      for (const root of listed.state === "stopping" ? [] : (listed.replaced ?? [])) {
        if (!live.has(root)) {
          this.#cancelReplaced(root);
        }
      }
    }
  }

  /**
   * A routine that reads `profile` and whose newest intent does not name `logins` is signed again, as an edit does, once the person has a login that says "On its own"
   * on a connection that keeps the copies: a renewal keeps an intent's scopes (key release spec, rule 70). The opposite is never done: a routine keeps `logins` until it
   * is signed again. A routine is asked about once for each intent it had in this run of the app, so a person who dismisses the check is not asked at every list.
   */
  #leaseLogins(listed: ListedRoutine): void {
    if (
      listed.logins === true ||
      listed.look === true ||
      listed.state === "stopping" ||
      !listed.scopes.some((named) => named.scope === "profile") ||
      this.#leased.has(listed.intent)
    ) {
      return;
    }
    this.#leased.add(listed.intent);
    void (async () => {
      if (await this.#mayLease()) {
        await this.edit(listed.routine, { replaces: listed.root, schedule: listed.schedule });
      } else {
        // Nothing to name yet (the Vault is not read, or no login says "On its own"): asked again at the next list.
        this.#leased.delete(listed.intent);
      }
    })();
  }

  async #renew(listed: ListedRoutine): Promise<void> {
    const prepared = await this.#device.renew(listed);
    if (prepared.ok) {
      this.#chat.renewRoutine(listed.routine, prepared.intent, prepared.id);
    }
  }

  #listed(routine: string): ListedRoutine | undefined {
    return this.#chat.getSnapshot().routines?.routines.find((each) => each.routine === routine);
  }

  /** Reads a card's allowances object on this device once, for the card to show; a card that carries none has nothing to read. */
  #readAllowances(allow: string | undefined): void {
    if (allow === undefined || this.#reading.has(allow)) {
      return;
    }
    this.#reading.add(allow);
    const read = async (): Promise<void> => {
      const allowances = await this.#device.readAllowances(allow).catch(() => undefined);
      this.#set({ allowances: new Map([...this.#snapshot.allowances, [allow, allowances ?? "unreadable"]]) });
    };
    void read();
  }

  #set(change: Partial<RoutinesSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

function without(map: ReadonlyMap<string, string>, key: string): ReadonlyMap<string, string> {
  return new Map([...map].filter(([each]) => each !== key));
}

function withoutItem(set: ReadonlySet<string>, item: string): ReadonlySet<string> {
  return new Set([...set].filter((each) => each !== item));
}
