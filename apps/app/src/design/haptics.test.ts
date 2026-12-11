// Which haptic each token plays: Android's system constants by platform level (the ones its level has), iOS's own feedback generators.
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ android: [] as string[], impact: [] as string[], notification: [] as string[], selection: 0 }));
const platform = vi.hoisted(() => ({ OS: "android", Version: 34 as number | string }));

vi.mock("react-native", () => ({ Platform: platform }));

vi.mock("expo-haptics", () => ({
  AndroidHaptics: {
    Confirm: "confirm",
    Reject: "reject",
    Context_Click: "context-click",
    Long_Press: "long-press",
    Segment_Tick: "segment-tick",
    Virtual_Key: "virtual-key",
  },
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Rigid: "rigid" },
  NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
  performAndroidHapticsAsync: async (t: string) => {
    calls.android.push(t);
  },
  impactAsync: async (style: string) => {
    calls.impact.push(style);
  },
  notificationAsync: async (type: string) => {
    calls.notification.push(type);
  },
  selectionAsync: async () => {
    calls.selection += 1;
  },
}));

/** The table as a device of this platform and level loads it (the level is read once, when the module loads). */
async function load(os: "android" | "ios", version: number | string) {
  platform.OS = os;
  platform.Version = version;
  vi.resetModules();
  return (await import("./haptics.ts")).haptic;
}

beforeEach(() => {
  calls.android.length = 0;
  calls.impact.length = 0;
  calls.notification.length = 0;
  calls.selection = 0;
});

describe("haptics on Android", () => {
  it("ticks select with SEGMENT_TICK from API 34", async () => {
    (await load("android", 34))("select");
    expect(calls.android).toEqual(["segment-tick"]);
  });

  it("ticks select with CONTEXT_CLICK below API 34, where SEGMENT_TICK doesn't exist", async () => {
    (await load("android", 33))("select");
    expect(calls.android).toEqual(["context-click"]);
  });

  it("confirms success with CONFIRM from API 30, and with the classic click below it", async () => {
    (await load("android", 30))("success");
    (await load("android", 29))("success");
    expect(calls.android).toEqual(["confirm", "virtual-key"]);
  });

  it("refuses with REJECT from API 30, and with the long press below it", async () => {
    (await load("android", 30))("error");
    (await load("android", 29))("warning");
    expect(calls.android).toEqual(["reject", "long-press"]);
  });

  it("plays commit and heavy as system clicks, never the Vibrator", async () => {
    const haptic = await load("android", 29);
    haptic("commit");
    haptic("heavy");
    expect(calls.android).toEqual(["virtual-key", "long-press"]);
    expect(calls.impact).toEqual([]);
    expect(calls.notification).toEqual([]);
  });
});

describe("haptics on iOS", () => {
  it("keeps the feedback generators", async () => {
    const haptic = await load("ios", "26.0");
    haptic("select");
    haptic("commit");
    haptic("heavy");
    haptic("success");
    expect(calls.selection).toBe(1);
    expect(calls.impact).toEqual(["light", "medium"]);
    expect(calls.notification).toEqual(["success"]);
    expect(calls.android).toEqual([]);
  });
});
