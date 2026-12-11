// What the Hub says after a press: a failure is heard at once (assertive), as it was before the line became a toast; everything else is polite.
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { push: () => undefined } }));
vi.mock("@/design", () => ({ haptic: () => undefined }));
vi.mock("@/apps/record", () => ({ useAppsRecord: () => ({}) }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("./use-soul-use", () => ({ useSoulUse: () => ({}) }));
vi.mock("./frame", () => ({ toChat: () => undefined }));

import { useHubNotice } from "./notice";
import { said, tell } from "./use-actions";
import { HUB_LINES } from "./words";

beforeEach(() => useHubNotice.getState().clear());

describe("the Hub's one line after a press", () => {
  test("a press that went through is a polite line", () => {
    said(true, "Meeting notes removed. Your Sylo won't use it any more.");
    expect(useHubNotice.getState()).toMatchObject({ message: "Meeting notes removed. Your Sylo won't use it any more.", assertive: false });
  });

  test("a press that did not go through is an assertive line", () => {
    said(false, "ignored");
    expect(useHubNotice.getState()).toMatchObject({ message: HUB_LINES.failed, assertive: true });
  });

  test("a polite line after a failure is not assertive, and clearing resets it", () => {
    tell(HUB_LINES.failed, true);
    tell("Link copied");
    expect(useHubNotice.getState().assertive).toBe(false);
    tell(HUB_LINES.failed, true);
    useHubNotice.getState().clear();
    expect(useHubNotice.getState()).toMatchObject({ message: null, assertive: false });
  });
});
