import { describe, expect, it, vi } from "vitest";

import { guestMayVisit, isGuest, isGuestSession, newSessionId, setGuest } from "./guest.ts";

describe("the guest view", () => {
  it("is on only while the edge says the connection is a guest's", () => {
    expect(isGuest()).toBe(false);
    setGuest(true);
    expect(isGuest()).toBe(true);
    setGuest(false);
    expect(isGuest()).toBe(false);
  });
  it("lets the guest reach Code and sign-in only", () => {
    expect(guestMayVisit("code")).toBe(true);
    expect(guestMayVisit("web-login")).toBe(true);
    for (const first of [undefined, "chat", "settings", "notes", "mepedia", "sylo"]) {
      expect(guestMayVisit(first)).toBe(false);
    }
  });
  it("keeps a guest out of every onboarding step but signing in", () => {
    for (const second of ["name", "egg", "arrival", "where", "autonomy", "recovery-words", undefined]) {
      expect(guestMayVisit("(onboarding)", second)).toBe(false);
    }
    for (const second of ["sign-in", "verify", "phone", "phone-code", "country", "join", "new-device"]) {
      expect(guestMayVisit("(onboarding)", second)).toBe(true);
    }
    expect(guestMayVisit("(onboarding)")).toBe(false);
  });
  it("makes a guest's session ids carry its mark and an owner's never", () => {
    expect(isGuestSession(newSessionId())).toBe(false);
    setGuest(true);
    const id = newSessionId();
    setGuest(false);
    expect(isGuestSession(id)).toBe(true);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isGuestSession(undefined)).toBe(false);
  });
});

describe("a refreshed guest page", () => {
  it("draws the guest view from its first frame, before the connection says so again, and forgets it when told otherwise", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    });
    vi.resetModules();
    const first = await import("./guest.ts");
    expect(first.isGuest()).toBe(false);
    first.setGuest(true);
    vi.resetModules();
    const refreshed = await import("./guest.ts");
    expect(refreshed.isGuest()).toBe(true);
    refreshed.setGuest(false);
    vi.resetModules();
    expect((await import("./guest.ts")).isGuest()).toBe(false);
    vi.unstubAllGlobals();
  });
});
