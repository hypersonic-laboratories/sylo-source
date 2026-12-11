// The hole: someone who quit at the recovery words offer, then the last step, reopened in Chat (the session ready, consent given), but the
// device never recorded that onboarding ended: the notifications prompt waits on that and never asked, and a tapped notification, which
// checks the same, opened nothing. Onboarding being over now follows from the walk that decides where the app opens, so the two can't
// disagree. The device's storage is stood in for; the route, the record and the walk are the app's own.
import { beforeEach, describe, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => ({ values: new Map<string, string>() }));

/** The app as a launch finds it: its modules new, its stores read from what the device kept. */
async function launch() {
  vi.resetModules();
  vi.doMock("@/api/config", () => ({ MOCK: false }));
  // the recovery words offer is a step of builds that turn it on (release.ts): this is about the hole there
  vi.doMock("@/release", async () => {
    const real = await import("../../release");
    return { ...real, RELEASE: { ...real.RELEASE, onboarding: { ...real.RELEASE.onboarding, recoveryWords: true } } };
  });
  vi.doMock("@/session/session", () => import("../../session/session"));
  vi.doMock("@/state/onboarding", () => import("../../state/onboarding"));
  vi.doMock("@/features/onboarding/path", () => import("./path"));
  vi.doMock("../../state/storage", async () => {
    const { createJSONStorage } = await import("zustand/middleware");
    return {
      zustandStorage: createJSONStorage(() => ({
        getItem: (name: string) => kept.values.get(name) ?? null,
        setItem: (name: string, value: string) => void kept.values.set(name, value),
        removeItem: (name: string) => void kept.values.delete(name),
      })),
    };
  });
  const { useSession } = await import("../../session/session");
  const onboarding = await import("../../state/onboarding");
  useSession.setState({
    loaded: true,
    credential: { kind: "session", session: "s", user: "u" },
    standing: "on",
    profile: { name: "Juno", character: "fox", isHeld: true },
  });
  return { useSession, ...onboarding };
}

beforeEach(() => {
  kept.values.clear();
});

describe("quitting at the recovery words offer", () => {
  it("reopens at the offer, not in Chat, and once it is answered Chat opens with onboarding over", async () => {
    // what the app before this change kept for someone who named their Sylo, picked its look, agreed, and quit at the offer
    kept.values.set("sylo.onboarding", JSON.stringify({ state: { step: "recovery", onboarded: false, consentedAt: 1, agentName: "Juno" }, version: 2 }));
    const app = await launch();
    const s = app.useOnboarding.getState();
    expect(app.entryRoute(s)).toBe("/recovery-words");
    expect(app.onboardingOver()).toBe(false);

    // the account had words, or Not now: the walk goes past the name, look and consent it has, to Chat
    expect(app.STEP_ROUTE[app.answerRecovery()]).toBe("/chat");
    expect(app.onboardingOver()).toBe(true);
    expect(app.useOnboarding.getState().onboarded).toBe(true);
    await vi.dynamicImportSettled();

    const again = await launch();
    expect(again.entryRoute(again.useOnboarding.getState())).toBe("/chat");
    expect(again.onboardingOver()).toBe(true);
  });
});
