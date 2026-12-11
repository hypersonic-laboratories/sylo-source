import { describe, expect, test, vi } from "vitest";

vi.mock("@/features/onboarding/StepFade", () => ({ cameFromWalk: () => false }));
vi.mock("@/state/onboarding", () => ({ greetingDue: () => false }));

const { GREETING_HOLD_MS, holdsForGreeting } = await import("./greeting-hold");

describe("holding the first-run page for the greeting", () => {
  test("holds only where the greeting is due, and only for the first moments", () => {
    expect(holdsForGreeting(true, 0)).toBe(true);
    expect(holdsForGreeting(true, GREETING_HOLD_MS - 1)).toBe(true);
    expect(holdsForGreeting(true, GREETING_HOLD_MS)).toBe(false);
    expect(holdsForGreeting(false, 0)).toBe(false);
  });
});
