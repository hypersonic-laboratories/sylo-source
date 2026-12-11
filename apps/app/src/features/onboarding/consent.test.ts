// Signing in is the agreement: it is recorded once, with the terms version it read, when the code is verified. A second sign-in (another code,
// another device) keeps the first time and never queues the egg again. The egg is due only to someone whose Sylo isn't made yet, which the
// session says after the sign-in: queued until the page that moves on asks, dropped when the account turns out to have its Sylo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function load(mock = true) {
  vi.resetModules();
  // A step change makes the store ask for the name and look sync, which it imports on the spot (state/profile-sync.ts) and nobody awaits: it
  // would reach into the API client's whole graph and land in whichever test runs next, after that test's own modules were reset. These tests
  // are about the agreement and the egg, not the sync, so it is a stand-in that is already there.
  vi.doMock("../../state/profile-sync", () => ({ loadProfileSync: () => Promise.resolve({ syncProfile: () => {} }) }));
  vi.doMock("@/api/config", () => ({ MOCK: mock }));
  vi.doMock("@/release", () => import("../../release"));
  vi.doMock("@/session/session", () => import("../../session/session"));
  vi.doMock("@/state/onboarding", () => import("../../state/onboarding"));
  vi.doMock("@/features/onboarding/path", () => import("./path"));
  vi.doMock("../../state/storage", async () => {
    const { createJSONStorage } = await import("zustand/middleware");
    const values = new Map<string, string>();
    return {
      zustandStorage: createJSONStorage(() => ({
        getItem: (name: string) => values.get(name) ?? null,
        setItem: (name: string, value: string) => void values.set(name, value),
        removeItem: (name: string) => void values.delete(name),
      })),
    };
  });
  return import("../../state/onboarding");
}

let m: Awaited<ReturnType<typeof load>>;

beforeEach(async () => {
  // Only the clock: the tests set the time `recordConsent` reads, and nothing here waits on a timer, so no import or promise can be left
  // waiting on one that never fires.
  vi.useFakeTimers({ toFake: ["Date"] });
  m = await load();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("recordConsent", () => {
  it("records the first agreement and starts the egg", () => {
    vi.setSystemTime(1_000);
    m.recordConsent();
    expect(m.useOnboarding.getState().consentedAt).toBe(1_000);
    expect(m.useOnboarding.getState().egg).toBe("due");
  });

  it("keeps the first time, and does not bring the egg back once it has been left", () => {
    vi.setSystemTime(1_000);
    m.recordConsent();
    m.leftEgg();
    vi.setSystemTime(9_000);
    m.recordConsent();
    expect(m.useOnboarding.getState().consentedAt).toBe(1_000);
    expect(m.useOnboarding.getState().egg).toBeNull();
  });
});

describe("recordConsent with the terms version", () => {
  it("keeps the version of the terms the line pointed at", async () => {
    const { TERMS_VERSION } = await import("../privacy/terms");
    m.recordConsent();
    expect(m.useOnboarding.getState().termsVersion).toBe(TERMS_VERSION);
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("starts with none, so a record from before the version was kept reads as older", () => {
    expect(m.useOnboarding.getState()).toMatchObject({ consentedAt: null, termsVersion: null });
  });

  it("a person coming back through a returning sign-in is recorded without an egg", () => {
    m.recordConsent({ egg: false });
    expect(m.useOnboarding.getState()).toMatchObject({ egg: null, eggPending: false });
    expect(m.useOnboarding.getState().consentedAt).not.toBeNull();
  });
});

describe("the egg after a real sign-in", () => {
  const profile = { name: "Juno", character: "fox", isHeld: true } as const;
  const signedIn = { loaded: true, credential: { kind: "session", session: "s", user: "u" }, standing: "on" } as const;

  async function real() {
    const app = await load(false);
    const { useSession } = await import("../../session/session");
    useSession.setState({ loaded: true, credential: undefined, standing: "unknown" });
    return { app, useSession };
  }

  it("is queued at the code, and due once the page that moves on finds no Sylo", async () => {
    const { app, useSession } = await real();
    app.recordConsent();
    expect(app.useOnboarding.getState()).toMatchObject({ egg: null, eggPending: true });
    useSession.setState(signedIn);
    // "no Sylo yet" is also how a returning person starts: nothing decides until the page that moves on has waited and asks
    expect(app.useOnboarding.getState()).toMatchObject({ egg: null, eggPending: true });
    // the intro first (a new person: the egg is due now), then where your Sylo lives on the way to the egg
    expect(app.onwardRoute()).toBe("/arrival");
    expect(app.useOnboarding.getState()).toMatchObject({ egg: "due", eggPending: false });
    expect(app.STEP_ROUTE[app.leftIntro()]).toBe("/where");
  });

  it("is dropped when the account turns out to have its Sylo, even after a moment with none", async () => {
    const { app, useSession } = await real();
    app.recordConsent();
    useSession.setState(signedIn);
    useSession.setState({ profile });
    expect(app.useOnboarding.getState()).toMatchObject({ egg: null, eggPending: false });
    expect(app.onwardRoute()).toBe("/chat");
  });

  it("is dropped on a device that has to join the account: it has a Sylo already", async () => {
    const { app, useSession } = await real();
    app.recordConsent();
    useSession.setState({ ...signedIn, standing: "off" });
    expect(app.useOnboarding.getState()).toMatchObject({ egg: null, eggPending: false });
  });

  it("is never queued twice: a second sign-in keeps the first record", async () => {
    const { app, useSession } = await real();
    app.recordConsent();
    useSession.setState({ ...signedIn, profile });
    app.recordConsent();
    expect(app.useOnboarding.getState()).toMatchObject({ egg: null, eggPending: false });
  });
});
