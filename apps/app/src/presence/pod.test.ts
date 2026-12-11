import { beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ count: 0 }));
vi.stubGlobal("__DEV__", false);

vi.mock("expo-local-authentication", () => ({
  getEnrolledLevelAsync: async () => 2,
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_STRONG: 2 },
  authenticateAsync: async () => {
    asked.count += 1;
    return { success: false, error: "user_cancel" };
  },
}));
// A phone with Face ID set up: the check, were it asked for, would show.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../design/haptics", () => ({ haptic: () => undefined }));
vi.mock("../design/useReducedMotion", () => ({ announce: () => undefined }));

const { unlockPod } = await import("./pod");
const { usePresence } = await import("./store");

describe("unlocking the pod", () => {
  beforeEach(() => {
    asked.count = 0;
    usePresence.getState().setSnapshot({ podState: "sealed" });
  });

  it("opens a sealed pod at once and asks the person for no face, finger or passcode", async () => {
    expect(await unlockPod()).toBe("unlocked");
    expect(asked.count).toBe(0);
    expect(usePresence.getState().snapshot.podState).toBe("awake");
  });

  it("has nothing to unlock when the pod is not sealed", async () => {
    usePresence.getState().setSnapshot({ podState: "awake" });
    expect(await unlockPod()).toBe("cancelled");
  });
});
