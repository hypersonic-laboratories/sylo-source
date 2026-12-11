// How a toast reaches a screen reader: a failure is an assertive live region spoken at high priority, anything else stays polite.
import { beforeEach, describe, expect, test, vi } from "vitest";

const polite = vi.fn();
const loud = vi.fn();
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: (w: string) => polite(w) } }));
vi.mock("../core/platform/announce", () => ({ announce: (w: string, o: unknown) => loud(w, o) }));

import { toastVoice } from "./toast-voice";

beforeEach(() => {
  polite.mockClear();
  loud.mockClear();
});

describe("a toast's voice", () => {
  test("is a polite live region by default, said the polite way", () => {
    const voice = toastVoice(false);
    expect(voice.liveRegion).toBe("polite");
    voice.speak("Link copied");
    expect(polite).toHaveBeenCalledWith("Link copied");
    expect(loud).not.toHaveBeenCalled();
  });

  test("is an assertive live region for a failure, said at high priority", () => {
    const voice = toastVoice(true);
    expect(voice.liveRegion).toBe("assertive");
    voice.speak("That didn't go through");
    expect(loud).toHaveBeenCalledWith("That didn't go through", { assertive: true, shownIn: "live-region" });
    expect(polite).not.toHaveBeenCalled();
  });
});
