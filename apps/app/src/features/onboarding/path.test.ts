// The signed-in walk: one description in the designed order, and where a person lands from what is true on the device and the account.
// Every state is in a table: the session's eight phases, each with the seven things only the device knows (Keys due because this device was
// made for the account here, the recovery words answered, consent given, the egg due because they agreed here before their Sylo had a profile, the guide due
// (off the path: it changes nothing), Autonomy due because the egg was left here, the intro gone on from), on a build with every real step and on builds
// without Consent or the words offer.
import { describe, expect, it } from "vitest";
import type { SessionPhase } from "../../session/session.ts";
import { heldMove, isOver, liveSteps, nextStep, type OnboardingFacts, type PathFlags, resumeRoute, screensNotLive, signedInPath } from "./path.ts";

const ALL: PathFlags = { keys: true, autonomy: true, recoveryWords: true };
const PHASES: readonly SessionPhase[] = ["loading", "broken", "signed-out", "sign-in-again", "verify", "join", "meet", "ready"];
const BOOLS = [false, true] as const;

/** Every state: each phase with each of the device's seven answers. */
const STATES: readonly OnboardingFacts[] = PHASES.flatMap((phase) =>
  BOOLS.flatMap((keysDue) =>
    BOOLS.flatMap((wordsAnswered) =>
      BOOLS.flatMap((consented) =>
        BOOLS.flatMap((eggDue) =>
          BOOLS.flatMap((guideDue) =>
            BOOLS.flatMap((autonomyDue) => BOOLS.map((introSeen) => ({ phase, keysDue, wordsAnswered, consented, eggDue, guideDue, autonomyDue, introSeen }))),
          ),
        ),
      ),
    ),
  ),
);

/** The six answers the intro doesn't change, as the table below writes them. */
const key6 = (f: OnboardingFacts) =>
  `${f.phase} ${f.keysDue ? "keys" : "-"} ${f.wordsAnswered ? "words" : "-"} ${f.consented ? "agreed" : "-"} ${f.eggDue ? "egg" : "-"} ${f.guideDue ? "guide" : "-"} ${f.autonomyDue ? "autonomy" : "-"}`;
const key = (f: OnboardingFacts) => `${key6(f)} ${f.introSeen ? "intro" : "-"}`;

/**
 * Where each state lands with every real step on the path and the intro gone on from, written out. Before the person is signed in, signing
 * in is the start (a broken build's sign-in page says why it can't); on the account, Keys comes first where it is due (whatever else the device holds: it is only ever due before the Kit is answered, or right after a
 * join), then the recovery words, then the egg (agreeing is the sign-in's own line, no step of its own) where it is due, then Make it yours (until your Sylo has a profile), then
 * Autonomy where it is due, then Chat. The guide is off the path, due or not. A device joining (`join`) goes to the new-device page (its own code, with
 * Join a choice away), Keys due or not: the device it joins with is made there.
 */
const SEEN: Readonly<Record<string, string | null>> = {
  ...table("loading", () => null),
  ...table("broken", () => "/sign-in"),
  ...table("signed-out", () => "/sign-in"),
  ...table("sign-in-again", () => "/sign-in"),
  ...table("verify", () => "/verify"),
  ...table("join", () => "/new-device"),
  // made for the account here (or its enrolment failed): Keys, before anything else on the account
  ...keysTable("meet", () => "/keys"),
  ...keysTable("ready", () => "/keys"),
  "meet - - - - - -": "/recovery-words",
  "meet - - - - - autonomy": "/recovery-words",
  "meet - - - - guide -": "/recovery-words",
  "meet - - - - guide autonomy": "/recovery-words",
  "meet - - - egg - -": "/recovery-words",
  "meet - - - egg - autonomy": "/recovery-words",
  "meet - - - egg guide -": "/recovery-words",
  "meet - - - egg guide autonomy": "/recovery-words",
  "meet - - agreed - - -": "/recovery-words",
  "meet - - agreed - - autonomy": "/recovery-words",
  "meet - - agreed - guide -": "/recovery-words",
  "meet - - agreed - guide autonomy": "/recovery-words",
  "meet - - agreed egg - -": "/recovery-words",
  "meet - - agreed egg - autonomy": "/recovery-words",
  "meet - - agreed egg guide -": "/recovery-words",
  "meet - - agreed egg guide autonomy": "/recovery-words",
  "meet - words - - - -": "/name",
  "meet - words - - - autonomy": "/name",
  "meet - words - - guide -": "/name",
  "meet - words - - guide autonomy": "/name",
  "meet - words - egg - -": "/egg",
  "meet - words - egg - autonomy": "/egg",
  "meet - words - egg guide -": "/egg",
  "meet - words - egg guide autonomy": "/egg",
  "meet - words agreed - - -": "/name",
  "meet - words agreed - - autonomy": "/name",
  // agreed here with no profile yet: the egg while it is due (hatched or not), then Make it yours; a guide due with no profile (a quit before
  // it was kept) means Make it yours again
  "meet - words agreed - guide -": "/name",
  "meet - words agreed - guide autonomy": "/name",
  "meet - words agreed egg - -": "/egg",
  "meet - words agreed egg - autonomy": "/egg",
  "meet - words agreed egg guide -": "/egg",
  "meet - words agreed egg guide autonomy": "/egg",
  "ready - - - - - -": "/recovery-words",
  "ready - - - - - autonomy": "/recovery-words",
  "ready - - - - guide -": "/recovery-words",
  "ready - - - - guide autonomy": "/recovery-words",
  "ready - - - egg - -": "/recovery-words",
  "ready - - - egg - autonomy": "/recovery-words",
  "ready - - - egg guide -": "/recovery-words",
  "ready - - - egg guide autonomy": "/recovery-words",
  "ready - - agreed - - -": "/recovery-words",
  "ready - - agreed - - autonomy": "/recovery-words",
  "ready - - agreed - guide -": "/recovery-words",
  "ready - - agreed - guide autonomy": "/recovery-words",
  "ready - - agreed egg - -": "/recovery-words",
  "ready - - agreed egg - autonomy": "/recovery-words",
  "ready - - agreed egg guide -": "/recovery-words",
  "ready - - agreed egg guide autonomy": "/recovery-words",
  "ready - words - - - -": "/chat",
  "ready - words - - - autonomy": "/autonomy",
  "ready - words - - guide -": "/chat",
  "ready - words - - guide autonomy": "/autonomy",
  "ready - words - egg - -": "/egg",
  "ready - words - egg - autonomy": "/egg",
  "ready - words - egg guide -": "/egg",
  "ready - words - egg guide autonomy": "/egg",
  // a profile held (a second device, a reinstall, a tester), or the guide finished: Chat
  "ready - words agreed - - -": "/chat",
  // the egg left here and Autonomy not gone on from: Autonomy, last
  "ready - words agreed - - autonomy": "/autonomy",
  // a guide due (an old record's, or one opened by its address): the guide is off the path, so Chat, or Autonomy where that is due
  "ready - words agreed - guide -": "/chat",
  "ready - words agreed - guide autonomy": "/autonomy",
  // a profile held with the egg still due (it arrived a moment after consent): the egg, hatched or not, then on
  "ready - words agreed egg - -": "/egg",
  "ready - words agreed egg - autonomy": "/egg",
  "ready - words agreed egg guide -": "/egg",
  "ready - words agreed egg guide autonomy": "/egg",
};

/**
 * Every state: as written above with the intro gone on from; not gone on from, a new person (signed in with no Sylo yet, the egg due here)
 * lands on the intro right after sign-in, before anything else, and everyone else lands where they would anyway (a returning person, a
 * second device, a reinstall and a profile held never see it).
 */
const LANDS: Readonly<Record<string, string | null>> = Object.fromEntries(
  STATES.map((f) => [key(f), !f.introSeen && f.phase === "meet" && f.eggDue ? "/arrival" : (SEEN[key6(f)] ?? null)]),
);

function table(phase: SessionPhase, route: () => string | null): Record<string, string | null> {
  return Object.fromEntries(STATES.filter((f) => f.phase === phase).map((f) => [key6(f), route()]));
}

/** Every state of `phase` with Keys due. */
function keysTable(phase: SessionPhase, route: () => string | null): Record<string, string | null> {
  return Object.fromEntries(STATES.filter((f) => f.phase === phase && f.keysDue).map((f) => [key6(f), route()]));
}

const facts = (phase: SessionPhase, more: Partial<OnboardingFacts> = {}): OnboardingFacts => ({
  phase,
  keysDue: false,
  wordsAnswered: false,
  consented: false,
  eggDue: false,
  guideDue: false,
  autonomyDue: false,
  introSeen: true,
  ...more,
});

describe("the signed-in path", () => {
  it("is the designed order: sign-in first, the intro after it, Keys after that, the egg, Make it yours after the egg, Autonomy last; the AI consent is live only where the app asks it (the iPhone app), and the sign-in's line agrees to the Terms", () => {
    const path = signedInPath(ALL);
    expect(path.map((s) => s.step)).toEqual([
      "sign-in",
      "arrival",
      "keys",
      "recovery",
      "where",
      "computer-words",
      "consent",
      "egg",
      "name",
      "guide",
      "connect",
      "autonomy",
      "done",
    ]);
    expect(liveSteps(path)).toEqual(["sign-in", "arrival", "keys", "recovery", "egg", "name", "autonomy", "done"]);
    // where your Sylo lives is asked only in a build whose computer can hold it (features/onboarding/where/host.ts)
    expect(liveSteps(signedInPath({ ...ALL, where: true }))).toEqual(["sign-in", "arrival", "keys", "recovery", "where", "egg", "name", "autonomy", "done"]);
    expect(path.find((s) => s.step === "consent")?.live).toBe(false);
    expect(liveSteps(signedInPath({ ...ALL, aiConsent: true }))).toEqual([
      "sign-in",
      "arrival",
      "keys",
      "recovery",
      "consent",
      "egg",
      "name",
      "autonomy",
      "done",
    ]);
    // the guide is off: connecting email and bringing facts in are cards in the chat, so its screens (its own, its connect sheet, Mepedia's
    // Import inside onboarding) never open in a signed-in build until a later release deletes them
    expect(path.find((s) => s.step === "guide")?.live).toBe(false);
    expect(screensNotLive(path)).toEqual(["where", "computer-words", "consent", "guide", "guide-connect", "guide-import", "connect", "connect-sheet"]);
    expect(path.find((s) => s.step === "autonomy")?.screens).toEqual(["autonomy"]);
    expect(path.map((s) => s.step)).not.toContain("look");
  });

  it("is the lean walk in the shipped build: sign-in, the intro, the egg, Make it yours, Chat; Keys, the Kit's words and Autonomy are off and stay reachable from Settings", () => {
    expect(liveSteps(signedInPath({ keys: false, autonomy: false, recoveryWords: false }))).toEqual(["sign-in", "arrival", "recovery", "egg", "name", "done"]);
    expect(screensNotLive(signedInPath({ keys: false, autonomy: false, recoveryWords: false }))).toEqual([
      "keys",
      "where",
      "computer-words",
      "consent",
      "guide",
      "guide-connect",
      "guide-import",
      "connect",
      "connect-sheet",
      "autonomy",
    ]);
  });
});

describe("where a person lands", () => {
  it("covers every state", () => {
    expect(Object.keys(LANDS).sort()).toEqual(STATES.map(key).sort());
    expect(STATES).toHaveLength(1024);
    expect(Object.keys(SEEN)).toHaveLength(512);
  });

  it.each(STATES.map((f) => [key(f), f] as const))("%s", (_, f) => {
    const path = signedInPath(ALL);
    expect(resumeRoute(path, f)).toBe(LANDS[key(f)]);
    // onboarding is over exactly where it lands in Chat
    expect(isOver(path, f)).toBe(LANDS[key(f)] === "/chat");
  });

  it("goes past the words offer or Keys where the build has them off, and to the egg wherever it is due", () => {
    const lean = signedInPath({ keys: false, autonomy: false, recoveryWords: false });
    // the new-device page and Join stay: a device not on the account goes no further without one of them
    expect(resumeRoute(lean, facts("join"))).toBe("/new-device");
    // Keys off: the device is still made at sign-in, and nothing asks
    expect(resumeRoute(lean, facts("meet", { keysDue: true }))).toBe("/name");
    expect(resumeRoute(lean, facts("ready", { keysDue: true, wordsAnswered: true }))).toBe("/chat");
    // Autonomy off: the egg left here never opens it
    expect(resumeRoute(lean, facts("ready", { wordsAnswered: true, autonomyDue: true }))).toBe("/chat");
    expect(resumeRoute(lean, facts("meet", { wordsAnswered: true }))).toBe("/name");
    expect(resumeRoute(lean, facts("meet", { wordsAnswered: true, eggDue: true }))).toBe("/egg");
    const noWords = signedInPath({ ...ALL, recoveryWords: false });
    expect(resumeRoute(noWords, facts("meet"))).toBe("/name");
    expect(resumeRoute(noWords, facts("ready", { consented: true }))).toBe("/chat");
    expect(resumeRoute(noWords, facts("ready", { consented: true, eggDue: true }))).toBe("/egg");
    expect(resumeRoute(noWords, facts("ready", { consented: true, guideDue: true }))).toBe("/chat");
    // Keys stays where the build has it on: it is about the device, not the words
    expect(resumeRoute(noWords, facts("meet", { keysDue: true }))).toBe("/keys");
  });
});

describe("sign-in first, then the intro", () => {
  const lean = signedInPath({ keys: false, autonomy: false, recoveryWords: false, where: true });

  it("opens every device on signing in, whatever it holds: the walk has nothing before it", () => {
    for (const f of STATES.filter((s) => s.phase === "signed-out" || s.phase === "sign-in-again")) expect(resumeRoute(lean, f), key(f)).toBe("/sign-in");
  });

  it("plays the intro to a new person right after sign-in, and again after a kill on it, until its Next", () => {
    const signedIn = facts("meet", { consented: true, eggDue: true, introSeen: false, where: "/where" });
    expect(resumeRoute(lean, signedIn)).toBe("/arrival");
    // killed on the intro: the facts are the same on relaunch, so it opens on the intro again
    expect(resumeRoute(lean, { ...signedIn })).toBe("/arrival");
    // Next: where your Sylo lives, then the egg
    expect(resumeRoute(lean, { ...signedIn, introSeen: true })).toBe("/where");
    expect(nextStep(lean, "arrival", { ...signedIn, introSeen: true })).toBe("where");
  });

  it("never plays it to someone returning: a profile held, a device joining, a reinstall with no egg due", () => {
    expect(resumeRoute(lean, facts("ready", { introSeen: false, wordsAnswered: true, consented: true }))).toBe("/chat");
    expect(resumeRoute(lean, facts("join", { introSeen: false }))).toBe("/new-device");
    // signed in with no profile heard yet and no egg made due (a returning person while their Sylo is still to say so): Make it yours waits
    expect(resumeRoute(lean, facts("meet", { introSeen: false, consented: true }))).toBe("/name");
    // a profile that arrived after the egg was made due: the egg, never the intro
    expect(resumeRoute(lean, facts("ready", { introSeen: false, eggDue: true, consented: true }))).toBe("/egg");
  });
});

describe("the recovery words on the computer path", () => {
  const soon = signedInPath({ keys: false, autonomy: false, recoveryWords: false, where: true });
  const on = signedInPath({ keys: false, autonomy: false, recoveryWords: false, where: true, computerWords: true });
  const making = facts("meet", { consented: true, eggDue: true, introSeen: true, where: null });

  it("is in the walk only where the computer's setup is live: after where your Sylo lives, before the egg", () => {
    expect(liveSteps(soon)).toEqual(["sign-in", "arrival", "recovery", "where", "egg", "name", "done"]);
    expect(screensNotLive(soon)).toContain("computer-words");
    expect(liveSteps(on)).toEqual(["sign-in", "arrival", "recovery", "where", "computer-words", "egg", "name", "done"]);
    expect(screensNotLive(on)).not.toContain("computer-words");
  });

  it("is offered once a computer was chosen and gone on from, and the egg follows its answer (saved or Not now)", () => {
    const moved = { ...making, onComputer: true };
    expect(resumeRoute(on, moved)).toBe("/computer-words");
    expect(nextStep(on, "where", moved)).toBe("computer-words");
    expect(resumeRoute(on, { ...moved, wordsAnswered: true })).toBe("/egg");
    expect(nextStep(on, "computer-words", { ...moved, wordsAnswered: true })).toBe("egg");
    // still setting the computer up: the setup first
    expect(resumeRoute(on, { ...moved, where: "/where/connected" })).toBe("/where/connected");
  });

  it("is never met in the cloud, on a device where the Sylo isn't being made, or in a build with the computer Coming soon", () => {
    expect(resumeRoute(on, { ...making, onComputer: false })).toBe("/egg");
    expect(nextStep(on, "where", { ...making, onComputer: false })).toBe("egg");
    expect(resumeRoute(on, facts("ready", { consented: true, wordsAnswered: false, onComputer: true }))).toBe("/chat");
    expect(resumeRoute(soon, { ...making, onComputer: true })).toBe("/egg");
  });
});

describe("a step's Continue", () => {
  const path = signedInPath(ALL);

  it("leads to the next step, past what the facts have done already", () => {
    // sign-in's own move on: the intro for a new person (made due by the egg), past it for anyone else
    expect(nextStep(path, "sign-in", facts("meet", { eggDue: true, introSeen: false }))).toBe("arrival");
    expect(nextStep(path, "sign-in", facts("meet", { introSeen: false }))).toBe("recovery");
    expect(nextStep(path, "sign-in", facts("ready", { eggDue: true, introSeen: false, wordsAnswered: true }))).toBe("egg");
    // the intro's Next (it keeps the intro seen first): on to the words, or where your Sylo lives and the egg
    expect(nextStep(path, "arrival", facts("meet", { eggDue: true, wordsAnswered: true }))).toBe("egg");
    // Keys' Continue clears it first: on to the Kit, or past it on a second device that joined (the words answered by the join)
    expect(nextStep(path, "keys", facts("meet"))).toBe("recovery");
    expect(nextStep(path, "keys", facts("meet", { wordsAnswered: true }))).toBe("name");
    expect(nextStep(path, "keys", facts("ready", { wordsAnswered: true, consented: true }))).toBe("done");
    // a first device: the words, the egg (made due when the code was verified), Make it yours, then Chat
    expect(nextStep(path, "recovery", facts("meet", { wordsAnswered: true }))).toBe("name");
    expect(nextStep(path, "recovery", facts("meet", { wordsAnswered: true, consented: true, eggDue: true }))).toBe("egg");
    // the egg's Continue: on to Make it yours, whose profile isn't there yet
    expect(nextStep(path, "egg", facts("meet", { wordsAnswered: true, consented: true }))).toBe("name");
    // Make it yours' Continue sends the profile, which is still on its way: the walk from it doesn't wait, and the guide is never next
    expect(nextStep(path, "name", facts("meet", { wordsAnswered: true, consented: true, guideDue: true }))).toBe("done");
    // Autonomy is next where the egg's Continue made it due
    expect(nextStep(path, "name", facts("meet", { wordsAnswered: true, consented: true, autonomyDue: true }))).toBe("autonomy");
    // the guide's own Done for now (its address, opened by hand): on to Chat once nothing else is due
    expect(nextStep(path, "guide", facts("ready", { wordsAnswered: true, consented: true }))).toBe("done");
    // a Make it yours' Continue opened again after onboarding: Chat
    expect(nextStep(path, "name", facts("ready", { wordsAnswered: true, consented: true }))).toBe("done");
    // a held profile (a second device, a reinstall): past Make it yours and the egg
    expect(nextStep(path, "recovery", facts("ready", { wordsAnswered: true }))).toBe("done");
    expect(nextStep(path, "recovery", facts("ready", { wordsAnswered: true, consented: true }))).toBe("done");
  });

  it("never steps on to the egg where it isn't due, and always where it is, from the words", () => {
    for (const f of STATES) {
      const to = nextStep(path, "recovery", f);
      if (f.eggDue) expect(to, key(f)).toBe("egg");
      else expect(to, key(f)).not.toBe("egg");
    }
  });

  it("never steps on to the guide, due or not: it is off the path", () => {
    for (const f of STATES) {
      expect(nextStep(path, "name", f), key(f)).not.toBe("guide");
      expect(resumeRoute(path, f), key(f)).not.toBe("/guide");
    }
  });

  it("keeps Autonomy last: after Make it yours, and the guide's Done leads to it only where it is due", () => {
    const steps = path.map((s) => s.step);
    expect(steps.indexOf("autonomy")).toBeGreaterThan(steps.indexOf("guide"));
    expect(steps.indexOf("autonomy")).toBe(steps.indexOf("done") - 1);
    expect(nextStep(path, "guide", facts("ready", { wordsAnswered: true, consented: true, autonomyDue: true }))).toBe("autonomy");
    expect(nextStep(path, "guide", facts("ready", { wordsAnswered: true, consented: true }))).toBe("done");
    for (const f of STATES) {
      const to = nextStep(path, "guide", f);
      if (f.autonomyDue) expect(to, key(f)).toBe("autonomy");
      else expect(to, key(f)).not.toBe("autonomy");
    }
    // its Continue ends onboarding
    expect(nextStep(path, "autonomy", facts("ready", { wordsAnswered: true, consented: true }))).toBe("done");
  });
});

describe("a held profile arriving", () => {
  const path = signedInPath(ALL);
  const held = facts("ready", { wordsAnswered: true, consented: true });

  it("moves someone on Make it yours on past it, and past the egg and the guide that aren't due where it wasn't made", () => {
    expect(heldMove(path, "/name", held)).toBe("/chat");
    // agreeing is the sign-in's line, so a held profile never waits on it
    expect(heldMove(path, "/name", { ...held, consented: false })).toBe("/chat");
  });

  it("moves nobody anywhere else: not from the recovery words, consent, the egg, the guide, its tasks or Chat", () => {
    for (const pathname of [
      "/recovery-words",
      "/join",
      "/new-device",
      "/sign-in",
      "/consent",
      "/egg",
      "/guide",
      "/guide-connect",
      "/guide-import",
      "/autonomy",
      "/look",
      "/chat",
      "/arrival",
    ]) {
      expect(heldMove(path, pathname, held)).toBeNull();
      expect(heldMove(path, pathname, { ...held, eggDue: true })).toBeNull();
      expect(heldMove(path, pathname, { ...held, guideDue: true })).toBeNull();
      expect(heldMove(path, pathname, { ...held, autonomyDue: true })).toBeNull();
    }
  });
});
