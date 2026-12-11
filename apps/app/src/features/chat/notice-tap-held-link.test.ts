// The router's hand-off for a link (src/app/+native-intent.ts) over a fake activity record: a cold start whose tap Android delivered as a new
// intent (the router routes the root) still opens the card's chat and holds its target, once.
import { beforeEach, describe, expect, test, vi } from "vitest";

const fake = vi.hoisted(() => ({ held: null as string | null }));

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({
    getLinkingURL: () => fake.held,
    clearInitialURL: () => {
      fake.held = null;
    },
    addListener: () => ({ remove() {} }),
  }),
}));

import { redirectSystemPath } from "@/app/+native-intent";
import { useOpenMessage } from "@/features/chat/open-message-store";

const CARD = "sylo-dev://notice?k=card&t=side-x&c=ask-1";

beforeEach(() => {
  fake.held = null;
  useOpenMessage.getState().take();
});

describe("a notification tap that Android delivered as a new intent", () => {
  test("opens its chat and holds its card although the router was handed the root", () => {
    fake.held = CARD;
    expect(redirectSystemPath({ path: "sylo-dev:///", initial: true })).toBe("/chat");
    expect(useOpenMessage.getState().take()).toEqual({ seq: 0, thread: "side-x", card: { id: "ask-1" } });
  });

  test("opens it once: the same launch read again, or the next one, holds nothing", () => {
    fake.held = CARD;
    redirectSystemPath({ path: "sylo-dev:///", initial: true });
    useOpenMessage.getState().take();
    redirectSystemPath({ path: "sylo-dev:///", initial: true });
    expect(useOpenMessage.getState().take()).toBeNull();
  });

  test("a plain launch holds nothing", () => {
    expect(redirectSystemPath({ path: "sylo-dev:///", initial: true })).not.toBe("/chat");
    expect(useOpenMessage.getState().take()).toBeNull();
  });

  test("the link the router read itself still opens its target, record or not", () => {
    fake.held = CARD;
    expect(redirectSystemPath({ path: CARD, initial: true })).toBe("/chat");
    expect(useOpenMessage.getState().take()).toEqual({ seq: 0, thread: "side-x", card: { id: "ask-1" } });
  });
});
