// The egg on the signed-in path: live, right after Consent and before Make it yours, and only where it is due (they agreed on this device
// while their Sylo had no profile, and haven't gone on from it yet). The walk lands on it exactly then, and a signed-in build shows its screen.
import { describe, expect, it } from "vitest";

import { liveSteps, type OnboardingFacts, resumeRoute, screensNotLive, signedInPath } from "../path";

const PHASES = ["broken", "signed-out", "sign-in-again", "verify", "join", "meet", "ready"] as const;
const FACTS: OnboardingFacts[] = PHASES.flatMap((phase) =>
  [false, true].flatMap((eggDue) =>
    [false, true].flatMap((wordsAnswered) =>
      [false, true].flatMap((consented) =>
        [false, true].map((guideDue) => ({ phase, keysDue: false, eggDue, wordsAnswered, consented, guideDue, autonomyDue: false, introSeen: true })),
      ),
    ),
  ),
);

describe("the egg on the signed-in path", () => {
  for (const flags of [
    { keys: true, autonomy: true, recoveryWords: true },
    { keys: false, autonomy: false, recoveryWords: false },
  ]) {
    const path = signedInPath(flags);
    const words = flags.recoveryWords;

    it(`is live before Make it yours, after the recovery words (the build's words offer ${words ? "on" : "off"})`, () => {
      const steps = path.map((s) => s.step);
      expect(steps.indexOf("egg")).toBe(steps.indexOf("name") - 1);
      expect(steps.indexOf("egg")).toBeGreaterThan(steps.indexOf("recovery"));
      expect(liveSteps(path)).toContain("egg");
      expect(screensNotLive(path)).not.toContain("egg");
    });

    it(`the walk lands on it only where it is due, on the account past the words (the build's words offer ${words ? "on" : "off"}); agreeing is not a step`, () => {
      for (const facts of FACTS) {
        const there = (facts.phase === "ready" || facts.phase === "meet") && (facts.wordsAnswered || !words);
        expect(resumeRoute(path, facts) === "/egg", JSON.stringify(facts)).toBe(there && facts.eggDue);
      }
    });
  }
});
