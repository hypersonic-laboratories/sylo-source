import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RoutineCardShown } from "@/core/routines/use-routines";
import { routineWords } from "@/core/routines/words";
import type { RoutineCardsSource } from "./live";
import type { RoutineCardFace } from "./model";

const state = vi.hoisted(() => ({ canAnswer: false }));
const box = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
const card: RoutineCardShown = {
  cardId: "test-routine",
  title: "Daily heads-up",
  words: routineWords({ tz: "UTC", at: [480] }, ["core"], "UTC"),
  answer: { kind: "none" },
  isChange: true,
  isFirst: false,
  isChanged: false,
  isSigning: false,
  expires: Date.now() + 3_600_000,
};

vi.mock("react-native", () => ({
  Keyboard: {},
  Platform: { OS: "web" },
  ScrollView: box,
  StyleSheet: { create: (style: unknown) => style },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  View: box,
}));
vi.mock("react-native-reanimated", () => ({ default: { View: box } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("expo-router", () => ({ router: {} }));
vi.mock("@/design", () => ({ announce: vi.fn(), distance: { micro: 4 }, duration: { quick: 150 }, ms: (n: number) => n, useReducedMotion: () => true }));
vi.mock("@/design/useReducedMotion", () => ({ isScreenReaderOn: () => false }));
vi.mock("@/features/chat/approval/source", () => ({ useReach: () => ({ shown: null }) }));
vi.mock("@/release", () => ({ RELEASE: { yourSylo: { routines: true } } }));
vi.mock("@/ui", () => ({ Text: box }));
vi.mock("@/ui/swap", () => ({ swapExit: () => undefined }));
vi.mock("./show-card", () => ({ useWantedCard: () => null }));
vi.mock("./source", () => ({
  useRoutineCardsSource: (): RoutineCardsSource => ({ cards: [card], receipts: [], canAnswer: state.canAnswer, sign: vi.fn(), decline: vi.fn() }),
}));
vi.mock("./RoutineCard", () => ({
  RoutineCard: ({ face }: { face: RoutineCardFace }) => createElement("section", { "data-can-sign": face.canSign }, face.title),
}));

const { RoutineDock } = await import("./RoutineDock.tsx");
const draw = (canAnswer: boolean) => {
  state.canAnswer = canAnswer;
  return renderToStaticMarkup(createElement(RoutineDock, { name: "Sylo" }));
};

describe("the routine dock at sign-in", () => {
  it("does not reserve space or surface a read-only pending request in Chat", () => {
    expect(draw(false)).toBe("");
  });

  it("still surfaces the same actionable request on a signing device", () => {
    expect(draw(true)).toContain('data-can-sign="true"');
    expect(draw(true)).toContain("Daily heads-up");
  });
});
