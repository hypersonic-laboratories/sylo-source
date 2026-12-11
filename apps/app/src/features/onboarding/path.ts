/**
 * The signed-in onboarding as one description, in the designed order: sign-in and its code first, on every device (where "By continuing, you
 * agree to the Terms and Privacy Policy" is the agreement), then Arrival as the intro for a new person only, then the steps a build turns on (Keys, the Emergency Kit or Join, Autonomy; release.ts has them
 * off), on the iPhone app the yes to what is sent to the AI services, the egg your Sylo hatches from (the default hedgehog, with nothing asked yet), Make it yours (what to call the person, then the name,
 * then the look, which is optional), then Chat, where your Sylo's opening takes them through connecting their email and bringing their facts
 * in (the guide that did this in onboarding is off). A step that isn't real in a signed-in build is declared here and not live: it is skipped,
 * and its screens never open. Turning one on is its `live`, what marks it done, and its screen.
 *
 * Where someone lands is decided by what is true on the device and the account, never by a record of the last screen alone: `resumeRoute` is
 * the first live step that isn't done, and onboarding is over exactly when that is Chat (`isOver`). Pure: state/onboarding.ts builds this
 * build's path and reads the facts from the session and the device.
 *
 *   resumeRoute(path, { phase: "signed-out", ... })                                                     // "/sign-in"
 *   resumeRoute(path, { phase: "meet", ..., eggDue: true, introSeen: false })                         // "/arrival" (the intro)
 *   resumeRoute(path, { phase: "meet", keysDue: false, wordsAnswered: true, consented: true, eggDue: true, introSeen: true })    // "/egg"
 *   resumeRoute(path, { phase: "meet", keysDue: false, wordsAnswered: true, consented: true, eggDue: false, guideDue: false })   // "/name"
 *   resumeRoute(path, { phase: "ready", keysDue: false, wordsAnswered: true, consented: true, eggDue: false, guideDue: true })   // "/chat" (the guide is off)
 *   resumeRoute(path, { phase: "ready", ..., guideDue: false, autonomyDue: true })                       // "/chat" (Autonomy is off; "/autonomy" where it is on)
 */
import { type SessionPhase, WEB_LOGIN_ROUTE } from "../../session/session";

export type OnboardingStep =
  | "arrival"
  | "sign-in"
  | "phone"
  | "code"
  | "keys"
  | "kit"
  /** Where your Sylo lives: on your computer or in the cloud (features/onboarding/where), before the egg it hatches from. */
  | "where"
  /** The recovery words offered to a Sylo that moved to a computer, with Not now: after where it lives, before the egg. */
  | "computer-words"
  | "name"
  /** Look was its own step after Name; Make it yours carries the look now. Kept for a record an older build wrote. */
  | "look"
  | "egg"
  | "guide"
  | "connect"
  | "autonomy"
  | "consent"
  | "recovery"
  | "done";

/** What the walk is decided by: the session, and what this device holds of the person's answers. */
export interface OnboardingFacts {
  /** The session (session/session.ts): signed in, past the phone check, this device on the account, and your Sylo's name and look known. */
  readonly phase: SessionPhase;
  /**
   * The Keys step is due on this device: src/core reported this device made for the account here (it started the account, or joined it) or
   * its enrolment failed, and the person hasn't gone on from Keys yet. An existing tester, a sign-in again and a reinstall that kept the
   * device never have it due: nothing was made for the account here.
   */
  readonly keysDue: boolean;
  /** The recovery words offer answered on this device: words saved, the account had them already, joined with them, or Not now. */
  readonly wordsAnswered: boolean;
  /**
   * The signed-in account said yes, on the consent screen, to what is sent to the AI services (features/onboarding/ai-consent.ts): kept by account,
   * so a sign-out keeps it and another account on this device is asked for its own. Not the Terms, which signing in agrees to.
   */
  readonly consented: boolean;
  /**
   * The egg is due on this device: the person agreed here while your Sylo had no profile yet, and hasn't gone on from the egg yet,
   * hatched or not. A device whose Sylo was made already (a second device, a reinstall with the profile kept) never has it due.
   */
  readonly eggDue: boolean;
  /**
   * The guide (off the path now) is due on this device: the person made their Sylo theirs here (Make it yours went on) and hasn't finished the guide yet
   * ("Done for now"). Only ever due where that happened, so a second device, a reinstall with the profile kept and an existing tester
   * never have it due.
   */
  readonly guideDue: boolean;
  /**
   * The Autonomy step is due on this device: the egg was left here (so only where the person has just set their Sylo up), and they haven't
   * gone on from the step yet. A second device, a reinstall and an existing tester never have it due. A level your Sylo holds already
   * moves the step on by itself (features/onboarding/autonomy/flow.ts), so a person who chose one elsewhere isn't asked again.
   */
  readonly autonomyDue: boolean;
  /**
   * The intro (Arrival, played after sign-in) gone on from on this device: its Next pressed. It is only ever shown where a new person's Sylo
   * is being made (`meet` with the egg due), so a returning person, a second device and a reinstall never see it.
   */
  readonly introSeen: boolean;
  /**
   * Where your Sylo lives, on the device where it is being made: the page the step opens on (features/onboarding/where/route.ts
   * `whereRoute`, from the person's answers and the computer's facts), or null once it is settled; absent where a build doesn't ask it.
   * Asked only where the egg is due.
   */
  readonly where?: string | null;
  /** The person chose a computer for your Sylo on this device (where/route.ts `WhereRecord`), rather than the cloud or nothing yet. */
  readonly onComputer?: boolean;
}

export interface PathStep {
  readonly step: OnboardingStep;
  /** On the walk in this build. A step that isn't live is skipped, and its screens are hidden. */
  readonly live: boolean;
  /** Done, from the facts. */
  readonly done: (facts: OnboardingFacts) => boolean;
  /** Where it opens. */
  readonly route: (facts: OnboardingFacts) => string;
  /** Its screens: the first segments under (onboarding) that are its own. */
  readonly screens: readonly string[];
}

/** What this build has of the steps that are real already. */
export interface PathFlags {
  /** The forge and its receipt: off, the device is still made at sign-in and Settings shows what it holds. */
  readonly keys: boolean;
  /** How much your Sylo does on its own, as a step after the egg: off, the level it holds stands and Settings changes it. */
  readonly autonomy: boolean;
  /** The recovery words offered in the Kit's place. Join is there either way: a device not on the account can't go further without it. */
  readonly recoveryWords: boolean;
  /** Where your Sylo lives, asked before the egg: off (or absent), every new Sylo lives in the cloud, as before. */
  readonly where?: boolean;
  /** The recovery words offered on the computer path: only where the computer's setup is live (`onboarding.where` "on"). */
  readonly computerWords?: boolean;
  /** The yes to what is sent to the AI services, on a screen of its own: only where the app asks it (ai-consent.ts `AI_CONSENT_ASKED`). */
  readonly aiConsent?: boolean;
}

/** The intro is for a new person only: signed in with no Sylo yet and the egg due here, until its Next. */
const pastIntro = (f: OnboardingFacts) => f.introSeen || f.phase !== "meet" || !f.eggDue;
/** Signed in and past the phone check, with this device made (src/core makes it at sign-in, or sends the person back to sign in again). */
const pastSignIn = (f: OnboardingFacts) => f.phase === "join" || f.phase === "meet" || f.phase === "ready";
const onAccount = (f: OnboardingFacts) => f.phase === "meet" || f.phase === "ready";
/** Your Sylo has a name and a look: held by it, or given on this device on its way to it (the session has it from the moment it's sent). */
const hasProfile = (f: OnboardingFacts) => f.phase === "ready";
/** Until a step is real nothing marks it done; it is never reached while it isn't live. */
const notYet = () => false;
const at = (route: string) => () => route;
const signInRoute = (f: OnboardingFacts) => (f.phase === "verify" ? "/verify" : f.phase === "web-login" ? WEB_LOGIN_ROUTE : "/sign-in");

export function signedInPath(flags: PathFlags): readonly PathStep[] {
  return [
    // first, on every device: the email and its code are src/core's sign-in screen; the phone check follows it where the backend asks for
    // one. A browser that logs in through a phone has its own page, the code a phone types, and nothing before it
    { step: "sign-in", live: true, done: pastSignIn, route: signInRoute, screens: ["sign-in", "verify"] },
    // Arrival as the intro (Meet your Sylo, then Next): right after sign-in, for a new person only; a killed app comes back to it until Next
    { step: "arrival", live: true, done: pastIntro, route: at("/arrival"), screens: ["arrival"] },
    // the forge and its receipt (features/onboarding/keys), where this device was made for the account here: after sign-in on a first
    // device, and on a second once Join made it (it waits while the device joins, so the Kit's place comes first there)
    { step: "keys", live: flags.keys, done: (f) => !f.keysDue || f.phase === "join", route: at("/keys"), screens: ["keys"] },
    // the Emergency Kit's place: the recovery words on a device on the account (src/core's screen for now); on one that isn't yet, the
    // new-device page first (its own code for a device on the account to approve), with Join, the words, a choice away on it
    {
      step: "recovery",
      live: true,
      // without the words offer this step is only Join: a device not on the account goes no further without it, and nothing else shows
      done: (f) => (flags.recoveryWords ? onAccount(f) && f.wordsAnswered : f.phase !== "join"),
      route: (f) => (f.phase === "join" ? "/new-device" : "/recovery-words"),
      screens: ["recovery-words", "join", "new-device"],
    },
    // where your Sylo lives (features/onboarding/where): only where it is being made (the egg is due), until the cloud is chosen or the
    // computer's setup is gone on from; the page it opens on is the facts' own (a killed app comes back to the wait, never the start)
    { step: "where", live: flags.where === true, done: (f) => !f.eggDue || (f.where ?? null) === null, route: (f) => f.where ?? "/where", screens: ["where"] },
    // the recovery words, offered with Not now to a Sylo that moved to a computer: a lost computer is a lost Sylo without them or a
    // backup. Only where it is being made, once a computer was chosen and gone on from, until the offer is answered here (saved, the
    // account had them, or Not now); the cloud chosen never meets it
    {
      step: "computer-words",
      live: flags.computerWords === true,
      done: (f) => !f.eggDue || f.onComputer !== true || f.wordsAnswered,
      route: at("/computer-words"),
      screens: ["computer-words"],
    },
    // what is sent to the AI services and who gets it (features/onboarding/Consent), asked of an account that hasn't said yes, before anything after
    // it; where the app doesn't ask it, the sign-in's own line (AgreeLine) agrees to the Terms and there is no page
    { step: "consent", live: flags.aiConsent === true, done: (f) => f.consented, route: at("/consent"), screens: ["consent"] },
    // your Sylo hatches (features/onboarding/egg), the default hedgehog with nothing asked yet: only on the device where the person signed
    // in while it had no profile, until they go on from it
    { step: "egg", live: true, done: (f) => !f.eggDue, route: at("/egg"), screens: ["egg"] },
    // Make it yours: what to call the person, the name, then the look (optional), on one screen; done once your Sylo has a profile
    // (made here, or held already)
    { step: "name", live: true, done: hasProfile, route: at("/name"), screens: ["name"] },
    // the guide (features/onboarding/guide) is off: connecting email and bringing facts in are cards in the chat now (features/chat/onboarding),
    // led by your Sylo's opening; its screens stay until a later release deletes them
    { step: "guide", live: false, done: (f) => !f.guideDue, route: at("/guide"), screens: ["guide", "guide-connect", "guide-import"] },
    { step: "connect", live: false, done: notYet, route: at("/connect"), screens: ["connect", "connect-sheet"] },
    // how much your Sylo does on its own, last (features/onboarding/autonomy): only where the egg was left, until they go on from it; set
    // through your Sylo (client protocol, rules 222 to 233), then Chat, where your Sylo speaks first
    { step: "autonomy", live: flags.autonomy, done: (f) => !f.autonomyDue, route: at("/autonomy"), screens: ["autonomy"] },
    { step: "done", live: true, done: notYet, route: at("/chat"), screens: [] },
  ];
}

/** The live steps, in order. */
export function liveSteps(path: readonly PathStep[]): readonly OnboardingStep[] {
  return path.filter((s) => s.live).map((s) => s.step);
}

/** The screens of the steps that aren't live in this build. */
export function screensNotLive(path: readonly PathStep[]): readonly string[] {
  return path.filter((s) => !s.live).flatMap((s) => s.screens);
}

/** Where someone lands: the first live step that isn't done, or Chat. Null while the session is still being read. */
export function resumeRoute(path: readonly PathStep[], facts: OnboardingFacts): string | null {
  if (facts.phase === "loading") return null;
  return firstOpen(path, facts, 0).route(facts);
}

/** Onboarding is over exactly when it would land in Chat. */
export function isOver(path: readonly PathStep[], facts: OnboardingFacts): boolean {
  return resumeRoute(path, facts) === "/chat";
}

/** The step after `from` that isn't done yet: what a step's own Continue leads to, past whatever the facts have done already. */
export function nextStep(path: readonly PathStep[], from: OnboardingStep, facts: OnboardingFacts): OnboardingStep {
  return firstOpen(path, facts, path.findIndex((s) => s.step === from) + 1).step;
}

/**
 * A name and look your Sylo already holds arriving while the person is choosing them (a second device, a new install): they go on past
 * Make it yours (and the guide, never due where it wasn't made theirs) to where the walk goes next. Anywhere else, nothing moves (a person
 * reading their recovery words, or hatching their egg, is never taken from them).
 */
export function heldMove(path: readonly PathStep[], pathname: string, facts: OnboardingFacts): string | null {
  if (pathname !== "/name") return null;
  const route = resumeRoute(path, facts);
  return route === null || route === pathname ? null : route;
}

function firstOpen(path: readonly PathStep[], facts: OnboardingFacts, from: number): PathStep {
  const done = path[path.length - 1];
  return path.slice(Math.max(0, from)).find((s) => s.live && !s.done(facts)) ?? done;
}
