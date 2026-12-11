import { describe, expect, it } from "vitest";
import { type OnboardingFacts, resumeRoute, signedInPath } from "../features/onboarding/path.ts";
import { holdsForCache, type SessionState, sessionPhase, signedOutRoute, useSession, WEB_LOGIN_ROUTE } from "./session.ts";

const loaded: SessionState = { ...useSession.getState(), loaded: true, gate: "none", standing: "unknown" };
const path = signedInPath({ keys: true, autonomy: true, recoveryWords: true });
const at = (phase: ReturnType<typeof sessionPhase>, facts: Partial<OnboardingFacts> = {}) =>
  resumeRoute(path, {
    phase,
    keysDue: false,
    wordsAnswered: false,
    consented: false,
    eggDue: false,
    guideDue: false,
    autonomyDue: false,
    introSeen: false,
    ...facts,
  });

const PROFILE = { name: "Pip", character: "hedgehog", isHeld: true } as const;
const KEPT = { state: "kept", exp: Date.UTC(2026, 9, 16), user: "user-1", id: "grant-1" } as const;

describe("a browser that logs in through a phone", () => {
  it("waits while what it kept is read, then opens on its sign-in page with nothing before it", () => {
    expect(sessionPhase({ ...loaded, companion: { state: "loading" } })).toBe("loading");
    expect(sessionPhase({ ...loaded, loaded: false, companion: { state: "none" } })).toBe("loading");
    expect(sessionPhase({ ...loaded, companion: { state: "none" } })).toBe("web-login");
    expect(at("web-login")).toBe(WEB_LOGIN_ROUTE);
  });

  it("takes no credential, phone check or standing of its own: its login alone signs it in", () => {
    const leftover = { ...loaded, credential: { kind: "session", session: "s", user: "u" }, gate: "step", standing: "off" } as const;
    expect(sessionPhase({ ...leftover, companion: { state: "none" } })).toBe("web-login");
    expect(sessionPhase({ ...leftover, companion: KEPT })).toBe("meet");
    expect(sessionPhase({ ...leftover, companion: KEPT, profile: PROFILE })).toBe("ready");
  });

  it("logged in, goes past the recovery words a phone keeps, to Chat: agreeing was the sign-in's line, on the phone", () => {
    const phase = sessionPhase({ ...loaded, companion: KEPT, profile: PROFILE });
    expect(at(phase, { wordsAnswered: true })).toBe("/chat");
    expect(at(phase, { wordsAnswered: true, consented: true })).toBe("/chat");
  });

  it("goes back to its sign-in page once logged out, where a phone or the desktop window goes to signing in, the start", () => {
    expect(signedOutRoute({ companion: { state: "none", ended: { reason: "ended" } } })).toBe(WEB_LOGIN_ROUTE);
    expect(signedOutRoute({ companion: KEPT })).toBe(WEB_LOGIN_ROUTE);
    expect(signedOutRoute({ companion: undefined })).toBe("/sign-in");
  });

  it("before the switch, signs in as it always has", () => {
    expect(sessionPhase({ ...loaded, companion: undefined, credential: undefined })).toBe("signed-out");
    expect(at("signed-out")).toBe("/sign-in");
  });
});

describe("a phone the app sent back to sign in", () => {
  it("opens on sign-in, as a first launch does, and goes on as any sign-in does once signed in", () => {
    expect(sessionPhase({ ...loaded, credential: undefined })).toBe("signed-out");
    expect(at("signed-out")).toBe("/sign-in");
    expect(sessionPhase({ ...loaded, credential: undefined, signInAgain: true })).toBe("sign-in-again");
    expect(at("sign-in-again")).toBe("/sign-in");
    expect(sessionPhase({ ...loaded, credential: { kind: "session", session: "s", user: "u" }, signInAgain: true })).toBe("meet");
  });
});

describe("the routes' wait for a web login's cache", () => {
  const kept = { state: "kept", exp: 1, user: "u", id: "g" } as const;
  it("holds the first frame of a kept web login until its cache was tried, so the shell draws with the chat's kept rows", () => {
    expect(holdsForCache({ companion: kept, cacheSettled: false }, "web")).toBe(true);
    expect(holdsForCache({ companion: kept, cacheSettled: true }, "web")).toBe(false);
  });
  it("holds nothing else: no login yet, a phone, a device's page, or the default state", () => {
    expect(holdsForCache({ companion: { state: "none" }, cacheSettled: false }, "web")).toBe(false);
    expect(holdsForCache({ companion: kept, cacheSettled: false }, "ios")).toBe(false);
    expect(holdsForCache({ companion: undefined, cacheSettled: false }, "web")).toBe(false);
    expect(holdsForCache(useSession.getState(), "web")).toBe(false);
  });
});
