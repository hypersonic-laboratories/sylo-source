/**
 * Onboarding progress (zustand + MMKV). Survives relaunches and folds.
 * No secrets here: the phone number lives in memory only (never written to disk: `partialize`
 * leaves it out), and is cleared after verification; real builds keep the one-way hash server-side
 * (as the phone step's copy says). Kit words never touch this store.
 *
 *   const name = useOnboarding((s) => s.agentName);
 *   useOnboarding.getState().set({ autonomy: 'conservative' });
 *   useOnboarding.getState().advance('phone');
 */
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { MOCK } from "@/api/config";
import type { Credential } from "@/core/auth/credentials";
import type { DeviceMaking, MadeHow } from "@/core/device/making";
import type { Recovery } from "@/core/recovery/recovery";
import { AI_CONSENT_ASKED, type AiConsentCache, consentAccount, consentCurrent } from "@/features/onboarding/ai-consent";
import { heldMove, isOver, liveSteps, nextStep, type OnboardingFacts, type OnboardingStep, resumeRoute, signedInPath } from "@/features/onboarding/path";
import { shownName, UNNAMED, unnamedSylo } from "@/i18n/words";
import { RELEASE } from "@/release";
import { type SessionPhase, type SessionState, sessionPhase, useSession } from "@/session/session";
import { isPinned } from "../core/server/pinned.ts";
import type { NotedLabels } from "../features/mepedia/noted/source";
import { bornTask, filedTask } from "../features/onboarding/guide/born";
import { forgetGuideNews } from "../features/onboarding/guide/news";
import { connectedTask, type GuideRecord, type GuideTask, importedTask, lostTask, skipTask } from "../features/onboarding/guide/tasks";
import { computersOffered, holdsHere, thisSystem, whereOf } from "../features/onboarding/where/host";
import { type WhereContext, type WhereRecord, whereMode, whereRoute } from "../features/onboarding/where/route";
import { TERMS_VERSION } from "../features/privacy/terms";
import { lookOf } from "../presence/looks";
import type { ShapeId } from "../presence/plush/shapes";
import type { Species } from "../presence/store";
import { deviceAiConsent } from "./ai-consent";
import { reportSendFailure } from "./profile-failure";
import { loadProfileSync } from "./profile-sync";
import { zustandStorage } from "./storage";

export type { OnboardingStep } from "@/features/onboarding/path";
export type Autonomy = "conservative" | "proactive" | "transcendence";

/**
 * Where your Sylo lives, as this build asks it: not at all, with the computer as Coming soon, or with the computer's setup, which needs both
 * release.ts and an environment that offers computers (where/host.ts). The same in the sample-data build, so what it shows is what ships. The
 * desktop window asks it as `wherePc` says on a PC and as `whereMac` says on a Mac (`thisSystem`, undefined anywhere else).
 */
export const WHERE_MODE = whereMode(whereOf(thisSystem), computersOffered);

/**
 * What decides the page the step opens on, besides the person's answers: This computer only for a window that can hold your Sylo, and its
 * permissions first only on a Mac (Computer use's own step; a PC asks for none).
 */
export const WHERE_CONTEXT: WhereContext = { holdsHere, computer: WHERE_MODE === "on", permissions: holdsHere && thisSystem === "mac" };

/**
 * The signed-in path, in the designed order, with what is real in this build (features/onboarding/path.ts): sign-in first (the designed
 * email and code, then the phone check where the backend asks), Arrival as the intro for a new person, Keys (where this device was made for the account here), the recovery words
 * or Join in the Kit's place, Consent, the egg, Make it yours (your name, its name, then the look), the guide, Autonomy, Chat. Connect is declared
 * there and not live yet.
 */
export const SIGNED_IN_PATH = signedInPath({
  keys: RELEASE.onboarding.keys,
  autonomy: RELEASE.onboarding.autonomy,
  recoveryWords: RELEASE.onboarding.recoveryWords,
  // asked with the computer as Coming soon until a computer can really hold your Sylo: the cloud is then the only way on
  where: WHERE_MODE !== "off",
  // the recovery words before the egg, for a Sylo that moved to a computer: only where the computer's setup is live
  computerWords: WHERE_MODE === "on",
  aiConsent: AI_CONSENT_ASKED,
});

/** This device's copy of each account's yes to the AI consent, by the account's user id, which the backend's record settles (state/ai-consent.ts). */
const aiConsent: AiConsentCache = deviceAiConsent;

/**
 * The sample-data build's path: the designed one on the prototype's screens (Phone -> Code -> Arrival as the intro -> Keys -> Kit -> where
 * your Sylo lives -> the AI consent (the iPhone app's) -> the egg -> Make it yours -> Connect -> Autonomy -> first message), as release.ts cuts it: v1
 * is Phone -> Code -> the intro -> where your Sylo lives -> the egg -> Make it yours -> Chat, and the rest come back with their flag. Signing in comes first, as on
 * the signed-in path. There is no guide: as signed in, Chat's opening takes them
 * through connecting email and bringing their facts in, played here by a pretend Sylo (features/chat/onboarding/dev.ts).
 */
const SAMPLE_STEPS: readonly OnboardingStep[] = (
  [
    ["phone", true],
    ["code", true],
    ["arrival", true],
    ["keys", RELEASE.onboarding.keys],
    ["kit", RELEASE.onboarding.kit],
    ["where", WHERE_MODE !== "off"],
    ["computer-words", WHERE_MODE === "on"],
    ["consent", AI_CONSENT_ASKED],
    ["egg", true],
    ["name", true],
    ["connect", RELEASE.onboarding.connect],
    ["autonomy", RELEASE.onboarding.autonomy],
    ["done", true],
  ] as const
)
  .filter(([, on]) => on)
  .map(([step]) => step);

/** The required path, in order (sign-in -> … -> first message): the sample-data build's, or the signed-in one's live steps. */
export const ONBOARDING_STEPS: readonly OnboardingStep[] = MOCK ? SAMPLE_STEPS : liveSteps(SIGNED_IN_PATH);

/** The walk's first step (signing in), where a record that has walked nothing yet stands. */
export const FIRST_STEP: OnboardingStep = ONBOARDING_STEPS[0] ?? "sign-in";

type OnboardingData = {
  step: OnboardingStep;
  phone: string;
  /** ISO region, e.g. 'US', 'CA'. Defaults from the device locale at the phone step. */
  countryCode: string;
  agentName: string;
  /**
   * What the person would like your Sylo to call them, asked right after they name it (Make it yours) and changed in Settings: the name,
   * null when they have none (taken away, or your Sylo holds none), or undefined while this device has heard nothing of it, which leaves
   * whatever your Sylo holds when the profile goes (auth/profile.ts).
   */
  personName: string | null | undefined;
  /** Which creature you chose to see (presence/rig/species.ts): the hedgehog unless you picked another. Kept under a bot, for a creature's places. */
  species: Species;
  /** The plush shape bot you chose instead of a creature (presence/plush, presence/looks.ts), or null for the creature. */
  bot: ShapeId | null;
  /** A look your Sylo holds that this app can't draw (a newer app's), kept so this app never sends its own over it (presence/looks.ts). */
  newerLook: string | null;
  autonomy: Autonomy;
  /** ms epoch when keys were made on this device (null = not yet). The prototype's, on sample data; a signed-in build keeps `keys`. */
  keysMadeAt: number | null;
  /**
   * The Keys step on this device (features/onboarding/keys): set once src/core reports this device made for the account here (it started the
   * account, or joined it with the words) or its enrolment failed, while the Kit hadn't been answered; null before, once the person went on
   * from it, or where nothing was made here (an existing tester, a sign-in again, a reinstall with the Keychain kept). `at` is when the device
   * was made (null for a failure), `how` whether it started the account or joined it (a quit at Keys reopens on the right receipt). No key,
   * id or account: a time and a word.
   */
  keys: { at: number | null; how: MadeHow } | null;
  /**
   * Where your Sylo lives, on the device where it is being made (features/onboarding/where/route.ts): the choice and how far the computer's
   * setup got, or null before the choice. No code, key or device id: answers, a time and the approved computer's name.
   */
  where: WhereRecord | null;
  /** The person went on from where your Sylo lives to the egg: the step is never shown on this device again. */
  whereLeft: boolean;
  /**
   * The person asked to be told when their computer can hold their Sylo ("Tell me when it is ready", while it is Coming soon): kept the moment
   * it is tapped, so the sheet says so again after a killed app. A flag on this device: nothing is sent.
   */
  whereTold: boolean;
  /** ms epoch when the Emergency Kit was saved (null = not yet). */
  kitSavedAt: number | null;
  /** ms epoch when you agreed to the Terms and Privacy Policy, by signing in on this device (null = not yet). */
  consentedAt: number | null;
  /** The version of the terms that agreement read (features/privacy/terms.ts), or null for an agreement that was made before it was recorded. */
  termsVersion: string | null;
  /** The person agreed here before the session knew whether their Sylo is made: the egg is due once it says it isn't (`dueEgg`). */
  eggPending: boolean;
  /** The recovery words offer answered on this device: words saved, the account had them, joined with them, or Not now. */
  recoveryAnswered: boolean;
  /** Sample-data build: when its code step opened (null = none waiting), so a relaunch within the code's life opens on it (features/onboarding/resume.ts). */
  codeSentAt: number | null;
  /**
   * The egg on this device: "due" once the person agreed here while your Sylo had no profile yet, "hatched" once it cracked open and the
   * creature came out, null before, after they went on from it, or on a device whose Sylo was made already.
   */
  egg: "due" | "hatched" | null;
  /**
   * The guide on this device (features/onboarding/guide): which of its tasks were done or skipped, from Make it yours' Continue until "Done
   * for now"; null before, after, or on a device where Sylo was never made theirs. No address and no note's words: what was done, and a count.
   */
  guide: GuideRecord | null;
  /**
   * When the egg was left on this device, while your Sylo's greeting is to be asked for here (client protocol, rules 213 to 221): only where
   * the person has just set their Sylo up, cleared once your Sylo says none will ever come of asking, and asked for a day at most
   * (`greetingDue()`, features/onboarding/greeting.ts). Null before, after, and on every device that never hatched an egg: an existing
   * tester's, a second device, a reinstall. No content: a time.
   */
  greetingDueAt: number | null;
  /**
   * The Autonomy step on this device (features/onboarding/autonomy): due once the egg was left here, until the person goes on from it (the
   * level set, held already, or Not now). False before, after, and on every device that never hatched an egg. No level: a flag.
   */
  autonomyDue: boolean;
  /**
   * The intro (Arrival, after sign-in) gone on from on this device: its Next pressed. Kept so a killed app reopens on the intro only until
   * then; a sign-out clears it with the rest, so the next account's new person meets it again. No content: a flag.
   */
  introSeen: boolean;
  /** Onboarding ended on this device. With a backend it follows the walk (`settleOver`); what decides is `onboardingOver()`. */
  onboarded: boolean;
  /** The server's id for this person, once signed in (no secret: the session token lives in secure storage). */
  userId: string | null;
  /** "+1 ··· 0101", as the server masks it: shown in Settings, never the number. */
  phoneHint: string;
};

type OnboardingStore = OnboardingData & {
  set: (patch: Partial<OnboardingData>) => void;
  /** Mark `from` done and move to the next step. Returns the next step. */
  advance: (from: OnboardingStep) => OnboardingStep;
  /** Dev: wipe progress back to the start (sign-in). */
  reset: () => void;
};

const initial: OnboardingData = {
  step: FIRST_STEP,
  phone: "",
  countryCode: "US",
  agentName: "Sylo",
  personName: undefined,
  species: "hedgehog",
  bot: null,
  newerLook: null,
  autonomy: "proactive",
  keysMadeAt: null,
  keys: null,
  where: null,
  whereLeft: false,
  whereTold: false,
  kitSavedAt: null,
  consentedAt: null,
  termsVersion: null,
  eggPending: false,
  recoveryAnswered: false,
  codeSentAt: null,
  egg: null,
  guide: null,
  greetingDueAt: null,
  autonomyDue: false,
  introSeen: false,
  onboarded: false,
  userId: null,
  phoneHint: "",
};

export const useOnboarding = create<OnboardingStore>()(
  persist(
    (set, get) => ({
      ...initial,
      set: (patch) => set(patch),
      advance: (from) => {
        // with a backend, the next step not done yet: a held name and look skip Make it yours, the account's yes skips Consent
        const next = MOCK ? sampleNext(from) : nextStep(SIGNED_IN_PATH, from, onboardingFacts(useSession.getState(), get()));
        set({ step: next, ...(next === "done" ? { onboarded: true } : null) });
        return next;
      },
      reset: () => set({ ...initial }),
    }),
    {
      name: "sylo.onboarding",
      storage: zustandStorage,
      version: 5,
      migrate: (persisted, version) => {
        const old = (persisted ?? {}) as Partial<OnboardingData>;
        return {
          ...old,
          // v2: consent now names who receives what you write and asks for it on its own box, so anyone who agreed to the
          // older wording is asked again (the gate in app/_layout.tsx sends them to /consent; nothing else changes)
          ...(version < 2 ? { consentedAt: null } : null),
          // v3: the recovery words offer moved from the last step to before the name; whoever finished the old walk answered it there
          ...(version < 3 ? { recoveryAnswered: old.onboarded === true } : null),
          // v5: Arrival moved from before sign-in to after it, as the intro; whoever signed in on an older build met it before signing in
          ...(version < 5 ? { introSeen: old.consentedAt !== null && old.consentedAt !== undefined } : null),
        } as OnboardingStore;
      },
      // why: "never your number" must be literally true on this device too
      partialize: ({ phone: _phone, set: _set, advance: _advance, reset: _reset, ...rest }) => rest,
    },
  ),
);

/**
 * Whether the last name-and-look send did not get as far as being recorded as waiting on the device (auth/profile.ts's `pushNow`, which hands the
 * change to the session: from there the session resends it on each connection until your Sylo shows it took it, core/onboarding/use-profile-sync.ts).
 * Before that (the module not loading, a store not yet there, a throw) nothing waits, so the send is kept here and made again at the next session change,
 * or at the next change of this store, whichever comes first.
 */
let unsent = false;
let inFlight = 0;
let latest = 0;

/** Loads the send lazily (the auth side imports the API client, which imports stores: state/profile-sync.ts) and makes it. It never rejects: a failure is reported and kept for the retry. */
function sendProfile(): void {
  unsent = true;
  inFlight += 1;
  latest += 1;
  const mine = latest;
  loadProfileSync()
    .then((m) => m.syncProfile(() => void (unsent = true)))
    .then(
      () => {
        // a later send decides whether the person's latest change got through; this one only speaks for itself
        if (mine === latest) unsent = false;
      },
      // kept and made again (above); the tracker hears of it once per kind of failure, since every retry meets the same one
      reportSendFailure,
    )
    .finally(() => {
      inFlight -= 1;
    });
}

// name and look changes go to the server (auth/profile.ts compares with what it last said, so applying the
// server's own values back into this store sends nothing). A step change counts too: choosing the name Sylo
// leaves agentName as it was, and it is moving past the name step that makes it the person's choice.
let seenName = useOnboarding.getState().agentName;
let seenPerson = useOnboarding.getState().personName;
let seenSpecies = useOnboarding.getState().species;
let seenBot = useOnboarding.getState().bot;
let seenNewer = useOnboarding.getState().newerLook;
let seenStep = useOnboarding.getState().step;
let seenOnboarded = useOnboarding.getState().onboarded;
useOnboarding.subscribe((s) => {
  if (
    s.agentName === seenName &&
    s.personName === seenPerson &&
    s.species === seenSpecies &&
    s.bot === seenBot &&
    s.newerLook === seenNewer &&
    s.step === seenStep &&
    s.onboarded === seenOnboarded
  )
    return;
  seenName = s.agentName;
  seenPerson = s.personName;
  seenSpecies = s.species;
  seenBot = s.bot;
  seenNewer = s.newerLook;
  seenStep = s.step;
  seenOnboarded = s.onboarded;
  sendProfile();
});

// a person who agreed and then signed in to an account that has its Sylo already (a second device, a reinstall) meets no egg
useSession.subscribe(() => {
  dropEgg();
  // a send that could not be made is made again at the next thing the session does (a connection, a sign-in, what your Sylo holds heard)
  if (unsent && inFlight === 0) sendProfile();
});

/** Route for each step (Expo Router paths). */
export const STEP_ROUTE: Record<OnboardingStep, string> = {
  "sign-in": "/sign-in",
  arrival: "/arrival",
  phone: "/phone",
  code: "/phone-code",
  keys: "/keys",
  kit: "/kit",
  where: "/where",
  "computer-words": "/computer-words",
  name: "/name",
  // a record from when Look was its own step: Make it yours carries the look now
  look: "/name",
  egg: "/egg",
  guide: "/guide",
  connect: "/connect",
  autonomy: "/autonomy",
  consent: "/consent",
  recovery: "/recovery-words",
  done: "/chat",
};

/** The route of the step before `step` on this build's path (Back from a step's first screen). */
export function previousRoute(step: OnboardingStep): string {
  const i = ONBOARDING_STEPS.indexOf(step);
  return STEP_ROUTE[ONBOARDING_STEPS[Math.max(0, i - 1)]];
}

function sampleNext(from: OnboardingStep): OnboardingStep {
  const i = ONBOARDING_STEPS.indexOf(from);
  const next = ONBOARDING_STEPS[Math.min(i + 1, ONBOARDING_STEPS.length - 1)];
  // the computer path's recovery words are only for a Sylo that went to a computer: the cloud chosen steps past them
  return next === "computer-words" && useOnboarding.getState().where?.where !== "computer" ? sampleNext(next) : next;
}

/** What the signed-in walk is decided by: the session, and what this device holds of the person's answers. */
export function onboardingFacts(session: SessionState = useSession.getState(), s: OnboardingData = useOnboarding.getState()): OnboardingFacts {
  return factsFrom(sessionPhase(session), s, consentedBy(session.credential));
}

/** Whether the account a credential signs in to said yes to the disclosure shown now; never for another account, and never while signed out. */
function consentedBy(credential: Credential | undefined): boolean {
  const account = consentAccount(credential);
  return account !== undefined && consentCurrent(aiConsent.accepted(account));
}

/** The facts from the session's phase, this device's record and the account's yes: the one reading, for the functions and the hook alike. */
function factsFrom(phase: SessionPhase, s: OnboardingData, consented: boolean): OnboardingFacts {
  return {
    phase,
    keysDue: s.keys !== null,
    wordsAnswered: s.recoveryAnswered,
    consented,
    eggDue: s.egg !== null,
    guideDue: s.guide !== null,
    autonomyDue: s.autonomyDue === true,
    introSeen: s.introSeen === true,
    // an install pinned to a person's server is never asked where its Sylo lives: it lives on that server
    where: isPinned() ? null : whereRoute(s.where ?? null, s.whereLeft === true || pastWhere(s.step), WHERE_CONTEXT),
    onComputer: !isPinned() && s.where?.where === "computer",
  };
}

/** The steps after where your Sylo lives on the signed-in path ("look" is a record from when the look was its own step). */
const AFTER_WHERE: ReadonlySet<OnboardingStep> = new Set([
  ...SIGNED_IN_PATH.slice(SIGNED_IN_PATH.findIndex((p) => p.step === "where") + 1).map((p) => p.step),
  "look",
]);

/**
 * A record kept at a step after where your Sylo lives, by a build that didn't ask it (left at the egg, say): the step is behind them, so they
 * aren't sent back to it. A new walk never gets there without leaving the step (`leftWhere`).
 */
function pastWhere(step: OnboardingStep): boolean {
  return AFTER_WHERE.has(step);
}

/** The first screen of a walk from the start: signing in, on every device (the sample-data build's own number step). */
export const START_ROUTE: string = STEP_ROUTE[FIRST_STEP];

/**
 * Where the app opens: the start (signing in), the step the walk got to, or Chat.
 * With a backend, the walk decides from the session and this device (features/onboarding/path.ts `resumeRoute`).
 */
export function entryRoute(s: Pick<OnboardingData, "onboarded" | "consentedAt">): string {
  if (!MOCK) return resumeRoute(SIGNED_IN_PATH, onboardingFacts()) ?? START_ROUTE;
  if (!s.onboarded) return sampleWhere() ?? sampleStep();
  return "/chat";
}

/**
 * Sample data: the step the walk got to on this device (the record keeps it), so a relaunch goes on from it (at the egg, the egg). Signing in
 * reopens at the start, where a code still on its way takes over (features/onboarding/resume.ts), as it does on the signed-in path.
 */
function sampleStep(): string {
  const { step } = useOnboarding.getState();
  return ONBOARDING_STEPS.indexOf(step) > ONBOARDING_STEPS.indexOf("code") ? STEP_ROUTE[step] : START_ROUTE;
}

/** Sample data: a computer's setup begun and not gone on from reopens where it got to (waiting for the computer), not at the start. */
function sampleWhere(): string | null {
  const { where, whereLeft } = useOnboarding.getState();
  if (where === null || where.where !== "computer") return null;
  return whereRoute(where, whereLeft, WHERE_CONTEXT);
}

/** With a backend: whether onboarding is over, from the same walk that decides where the app opens, so the two can't disagree. */
export function onboardingOver(): boolean {
  return isOver(SIGNED_IN_PATH, onboardingFacts());
}

/** The same, re-rendered as it changes. */
export function useOnboardingOver(): boolean {
  const phase = useSession(sessionPhase);
  const consented = useAiConsented();
  // why one selector over factsFrom: the hook reads the device's record exactly as onboardingOver() does, so the two can't drift apart
  return useOnboarding((s) => isOver(SIGNED_IN_PATH, factsFrom(phase, s, consented)));
}

/** Keeps the device's record of the end in step with the walk: with a backend, once it's over, the step is done and onboarding ended. */
export function settleOver() {
  const s = useOnboarding.getState();
  if (onboardingOver() && (!s.onboarded || s.step !== "done")) s.set({ step: "done", onboarded: true });
}

/** Where a page the session decides goes on to once the session has moved past it (session/onward.ts): where the walk lands now. */
export function onwardRoute(): string | null {
  dueEgg();
  return resumeRoute(SIGNED_IN_PATH, onboardingFacts());
}

/**
 * src/core's report of the device being made for the account (core/device/making.ts), heard by SessionBridge: the Keys step is due on this
 * device once the device was made here (it started the account, or joined it) or its enrolment failed, so the person sees what happened. An
 * enrolment that lands once the Kit is answered (the chat's retry, later on) is past the step, and leaves the walk where it is. Moves nobody:
 * the walk reads the record.
 */
export function heardDeviceMaking(making: DeviceMaking) {
  const s = useOnboarding.getState();
  if (making.kind === "made" && (making.how !== "start" || !s.recoveryAnswered)) s.set({ keys: { at: making.at, how: making.how } });
  // a failure keeps when a device was made, if one was told before it (never: a made device enrols once), else none
  else if (making.kind === "failed" && !s.recoveryAnswered) s.set({ keys: { at: s.keys?.at ?? null, how: s.keys?.how ?? "start" } });
}

/** The person's answer on where your Sylo lives, or a step of the computer's setup: kept on this device, so a killed app comes back to it. */
export function setWhere(record: WhereRecord) {
  useOnboarding.getState().set({ where: record });
}

/** "Tell me when it is ready": kept on this device at once (the sheet shows it was heard, and again after a killed app). */
export function tellWhenReady() {
  useOnboarding.getState().set({ whereTold: true });
}

/** Where your Sylo lives is settled (the cloud chosen, or the computer's last page gone on from): the walk goes on (the egg). */
export function leftWhere(): OnboardingStep {
  useOnboarding.getState().set({ whereLeft: true });
  return useOnboarding.getState().advance("where");
}

/**
 * The intro's Next (Arrival, after sign-in): it is never shown on this device again, and the walk goes on (where your Sylo lives, then the
 * egg). Kept before the move, so a kill a moment after Next doesn't play it again.
 */
export function leftIntro(): OnboardingStep {
  useOnboarding.getState().set({ introSeen: true });
  return useOnboarding.getState().advance("arrival");
}

/** The person went on from Keys (its receipt, or past a failure): it is never shown on this device again, and the walk goes on (the Kit). */
export function leftKeys(): OnboardingStep {
  useOnboarding.getState().set({ keys: null });
  return useOnboarding.getState().advance("keys");
}

/**
 * The recovery words offer answered (saved, already made, or Not now): the next step not done yet. Keys is behind it: a device made while
 * the Kit was on screen (the chat's retry) never sends the person back to it.
 */
export function answerRecovery(): OnboardingStep {
  useOnboarding.getState().set({ recoveryAnswered: true, keys: null });
  return useOnboarding.getState().advance("recovery");
}

/**
 * The computer path's recovery words answered (saved, already made, or Not now): kept as the recovery offer's answer, so no device-made
 * offer asks again, and the walk goes on (the egg).
 */
export function answerComputerWords(): OnboardingStep {
  useOnboarding.getState().set({ recoveryAnswered: true });
  return useOnboarding.getState().advance("computer-words");
}

/** The egg is due where your Sylo has no profile yet: a device whose Sylo was made already (a second device, a reinstall) goes straight past it. */
function eggFor(phase: SessionPhase): Pick<OnboardingData, "egg"> | null {
  return MOCK || phase === "meet" ? { egg: "due" } : null;
}

/**
 * Signing in is the agreement (the line under its Continue): recorded on this device with the version of the terms it read, once the code
 * is verified. The egg is due where your Sylo isn't made yet: known at once on sample data, and otherwise once the page that moves on asks
 * (`dueEgg`, after the wait for a held Sylo to say so), since a person who signs in to an account that has a Sylo never meets an egg.
 */
export function recordConsent({ egg: eggWanted = true }: { egg?: boolean } = {}) {
  const s = useOnboarding.getState();
  // signing in again (another device, a second code) keeps the first record and never queues the egg a second time
  if (s.consentedAt !== null) return;
  const egg = eggWanted ? eggFor(sessionPhase(useSession.getState())) : null;
  s.set({ consentedAt: Date.now(), termsVersion: TERMS_VERSION, ...(egg ?? (eggWanted ? { eggPending: true } : null)) });
}

/** The consent screen's Allow went through (features/onboarding/consent-answers.ts keeps the account's yes first): the walk goes on. */
export function leftAiConsent(): OnboardingStep {
  return useOnboarding.getState().advance("consent");
}

/** Whether the signed-in account's yes answers the disclosure shown now, re-rendered as this device's copy changes. */
export function useAiConsented(): boolean {
  const credential = useSession((s) => s.credential);
  const read = () => consentedBy(credential);
  return useSyncExternalStore(aiConsent.subscribe, read, read);
}

/**
 * The session has no Sylo for the person after the wait for one (session/onward.ts gives a held Sylo its moment to say so): the egg is due.
 * Asked by the page that moves on, never by the first look at the session, since "no profile yet" is also how a returning person starts.
 */
function dueEgg() {
  const s = useOnboarding.getState();
  if (s.eggPending && sessionPhase(useSession.getState()) === "meet") s.set({ eggPending: false, egg: "due" });
}

/** The session reached "join" or "ready" after the person agreed: the account had its Sylo already, so the egg is not for this person. */
function dropEgg() {
  const s = useOnboarding.getState();
  if (!s.eggPending) return;
  const phase = sessionPhase(useSession.getState());
  if (phase === "ready" || phase === "join") s.set({ eggPending: false });
}

/**
 * Make it yours went on: the next step not done yet (Autonomy, where it is due). The step change sends the profile. The guide that used to
 * follow is off the path (features/onboarding/path.ts), so nothing starts its record.
 */
export function madeItYours(): OnboardingStep {
  return useOnboarding.getState().advance("name");
}

/** The egg cracked open and the creature came out: a quit from here returns to it hatched, never to the egg again. */
export function eggHatched() {
  if (useOnboarding.getState().egg === "due") useOnboarding.getState().set({ egg: "hatched" });
}

/**
 * The person went on from the egg: it is never shown on this device again, and the walk goes on (Make it yours, then Autonomy where it is
 * asked, then Chat). The egg is due only where your Sylo wasn't made yet, so this is where a new person's start ends on this device: the
 * greeting is asked for once they reach Chat (features/onboarding/greeting.ts), where your Sylo's opening takes them through connecting
 * email and bringing their facts in (features/chat/onboarding), and Autonomy is asked last. A typed /egg after that asks nothing again.
 */
export function leftEgg(): OnboardingStep {
  const began = useOnboarding.getState().egg !== null;
  useOnboarding.getState().set({ egg: null, ...(began ? { greetingDueAt: Date.now(), autonomyDue: true } : null) });
  return useOnboarding.getState().advance("egg");
}

/** A move on the guide's record, while it is due; nothing at all where it isn't (finished, or never due on this device). */
function guideMove(move: (record: GuideRecord) => GuideRecord): boolean {
  const record = useOnboarding.getState().guide;
  if (record === null) return false;
  const next = move(record);
  if (next === record) return false;
  useOnboarding.getState().set({ guide: next });
  return true;
}

/** A guide task skipped for now (features/onboarding/guide/tasks.ts `skipTask`). Whether the record changed. */
export function skipGuideTask(task: GuideTask): boolean {
  return guideMove((record) => skipTask(record, task));
}

/** An email account connected while the guide is due. Whether the record changed. */
export function guideConnected(): boolean {
  return guideMove(connectedTask);
}

/** The email connected during the guide went (features/onboarding/guide/tasks.ts `connectionGone`): the task is open again. Whether it changed. */
export function guideConnectionLost(): boolean {
  return guideMove(lostTask);
}

/** An import that brought `notes` in as `batch` while the guide is due; each import counted once. Whether the record changed. */
export function guideImported(batch: string, notes: number): boolean {
  return guideMove((record) => importedTask(record, batch, notes));
}

/**
 * The filing after the guide's import ended (features/onboarding/guide/born.ts `filedTask`): a globe owed where it named someone, or that it
 * named no one or failed. Whether the record changed.
 */
export function guideFiled(labels: NotedLabels | undefined): boolean {
  return guideMove((record) => filedTask(record, labels));
}

/** The globe being born began: born on this device for good, so a quit mid-way never replays it. Whether the record changed. */
export function guideBorn(): boolean {
  return guideMove(bornTask);
}

/**
 * "Done for now" (or Continue, everything answered): the guide is never shown on this device again, and the walk goes on (Autonomy, last,
 * then Chat). The globe being born is the guide's own (features/onboarding/guide/born.ts): it plays before this,
 * never after the record goes.
 */
export function leftGuide(): OnboardingStep {
  // nothing told during it is news any more: a later guide on this device (a new account's) opens on its own line
  forgetGuideNews();
  // the greeting and Autonomy are due from the egg now (`leftEgg`): the guide is off the path, and ending it asks for neither
  useOnboarding.getState().set({ guide: null });
  return useOnboarding.getState().advance("guide");
}

/**
 * The person went on from Autonomy (the level set, a level held already, or Not now): it is never shown on this device again, and the
 * walk goes on (Chat, where your Sylo speaks first).
 */
export function leftAutonomy(): OnboardingStep {
  useOnboarding.getState().set({ autonomyDue: false });
  return useOnboarding.getState().advance("autonomy");
}

/**
 * How long after the guide ends the greeting is asked for: the person has just set their Sylo up (rule 219). Past it, an answer that never
 * settled it (no model where your Sylo runs, a greeting that stays under way) stops being asked, so no device asks forever.
 */
export const GREETING_ASKED_MS = 24 * 60 * 60 * 1000;

/** Whether your Sylo's greeting is to be asked for on this device now. */
export function greetingDue(s: Pick<OnboardingData, "greetingDueAt"> = useOnboarding.getState(), now = Date.now()): boolean {
  return s.greetingDueAt !== null && now - s.greetingDueAt < GREETING_ASKED_MS;
}

/** Your Sylo said no greeting will come of asking (it wrote one, or this person is not new): never asked for on this device again. */
export function greetingSettled() {
  if (useOnboarding.getState().greetingDueAt !== null) useOnboarding.getState().set({ greetingDueAt: null });
}

/** Recovery for the Join screen: joining with the words answers the offer too, since the account has them. */
export function joinAnswers(recovery: Recovery): Recovery {
  return {
    ...recovery,
    join: async (text) => {
      const joined = await recovery.join(text);
      if (joined.ok) useOnboarding.getState().set({ recoveryAnswered: true });
      return joined;
    },
  };
}

/**
 * A name and look your Sylo holds (a second device, a new install) are the person's: the store shows them, and someone on Make it yours goes
 * on past it, as does one at an egg that hasn't hatched (the profile came a moment after the page moved on: there is no Sylo left to hatch, and an egg still due elsewhere is dropped). Returns
 * where to go, or null to stay. `character` is the held look's id (a creature's or a bot's).
 */
export function heardHeldProfile(held: { name: string; character: string; personName?: string | null }, pathname: string): string | null {
  showKeptProfile(held);
  // an egg that hasn't hatched is for a Sylo that isn't made: it is dropped wherever the person is, and moves them only from the egg itself
  // or from the intro before it (a returning person whose Sylo was slow to say so never stays on an intro meant for someone new)
  if (useOnboarding.getState().egg === "due") {
    useOnboarding.getState().set({ egg: null });
    if (pathname === "/egg" || pathname === "/arrival") return onwardRoute();
  }
  return heldMove(SIGNED_IN_PATH, pathname, onboardingFacts());
}

/**
 * The name and look this device kept, shown in the store: at launch whether or not your Sylo has taken them yet. A reinstall's store starts
 * at the defaults ("Sylo", the hedgehog) while the Keychain still holds the person's choice, and the next step change would send the
 * defaults over it (auth/profile.ts). Moves nobody.
 */
export function showKeptProfile(kept: { name: string; character: string; personName?: string | null }) {
  const s = useOnboarding.getState();
  // a look from a newer app this one can't draw is kept by its id (the creature under it drawn meanwhile), never replaced by this app's own
  const look = lookOf(kept.character) ?? { newerLook: kept.character };
  const changed = (Object.keys(look) as (keyof typeof look)[]).some((key) => look[key] !== s[key]);
  // what the person would like to be called, where the profile says (undefined: it says nothing of it, so the store keeps its own)
  const person = kept.personName === undefined || kept.personName === s.personName ? {} : { personName: kept.personName };
  if (s.agentName !== kept.name || changed || "personName" in person) s.set({ agentName: kept.name, ...look, ...person });
}

/**
 * Whether the app past onboarding may open: with a backend, when the walk is over (signed in, this device on the account, where it was due
 * gone on from its egg, your Sylo made theirs and, where a build asks them, the recovery words, the guide and Autonomy answered); on sample
 * data, always (the walk's screens decide where it opens).
 */
export function useAppOpen(): boolean {
  const over = useOnboardingOver();
  return MOCK || over;
}

/** Before naming, the agent is "your Sylo" (the given name everywhere, "your Sylo" before it has one). */
export { UNNAMED };

/** The name you gave your agent, or "your Sylo" (mid-sentence form). */
export function useAgentName(): string {
  return shownName(useOnboarding((s) => s.agentName.trim())) || unnamedSylo();
}

/** What the person would like to be called, or "" while they haven't said (or took it away). */
export function usePersonName(): string {
  return useOnboarding((s) => s.personName?.trim() ?? "");
}

/** The same name at the start of a sentence ("Your Sylo will…", "Sylo will…"). */
export function sentenceCase(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}
