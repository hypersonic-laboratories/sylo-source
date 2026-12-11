// A name and look send made once typing stops (600 ms) runs from a timer, where a throw is nobody's to catch: it is told to the caller that asked for it,
// which makes it again (state/onboarding.ts), and never left to end the app or the test run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api/config", () => ({ MOCK: false }));
vi.mock("@/session/session", () => ({ useSession: { getState: () => ({ profile: { name: "Pip", character: "hedgehog" }, credential: {} }) } }));
vi.mock("@/state/onboarding", () => ({ ONBOARDING_STEPS: [], useOnboarding: undefined }));
vi.mock("../presence/looks", () => ({ characterOf: () => "hedgehog" }));
const reported = vi.hoisted(() => [] as unknown[]);
vi.mock("@/state/profile-failure", () => ({ reportSendFailure: (error: unknown) => void reported.push(error) }));

import { forgetServerProfile, syncProfile } from "./profile";

beforeEach(() => {
  vi.useFakeTimers();
  reported.length = 0;
});
afterEach(() => {
  forgetServerProfile();
  vi.useRealTimers();
});

describe("a name and look send made once typing stops", () => {
  it("tells the caller when it could not be made, instead of throwing from the timer", () => {
    const failed = vi.fn();
    syncProfile(failed);
    vi.advanceTimersByTime(599);
    expect(failed).not.toHaveBeenCalled();
    expect(() => vi.advanceTimersByTime(1)).not.toThrow();
    expect(failed).toHaveBeenCalledTimes(1);
    // and the error tracker hears of what it was
    expect(reported).toHaveLength(1);
    expect(reported[0]).toBeInstanceOf(TypeError);
  });
});
