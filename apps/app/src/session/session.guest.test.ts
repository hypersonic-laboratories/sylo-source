// A guest's session is ready with no profile: it is synced with none, so the walk must not hold it at "meet" (a Sylo not yet made the person's own).
import { describe, expect, it } from "vitest";
import { sessionPhase, useSession } from "./session";

describe("the phase of a browser's login", () => {
  const kept = (guest: boolean) => ({ ...useSession.getState(), loaded: true, companion: { state: "kept" } as never, profile: undefined, guest });

  it("is meet without a profile, and ready for a guest", () => {
    expect(sessionPhase(kept(false))).toBe("meet");
    expect(sessionPhase(kept(true))).toBe("ready");
  });
});
