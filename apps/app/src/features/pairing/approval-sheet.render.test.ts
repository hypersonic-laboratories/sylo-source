// Approve and Not now at the foot of the approval sheet: pinned over the system's own bar when the words fit above them, and clear of it when they follow the words.
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

interface Laid {
  readonly children?: unknown;
  readonly style?: unknown;
  readonly contentContainerStyle?: unknown;
  readonly onLayout?: (event: { nativeEvent: { layout: { height: number } } }) => void;
}

const seen = vi.hoisted(() => ({ scroll: undefined as unknown, page: undefined as Laid["onLayout"], views: [] as unknown[] }));
const passthrough = (props: Laid) => props.children ?? null;

vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  ScrollView: (props: Laid) => {
    seen.scroll = props.contentContainerStyle;
    return props.children ?? null;
  },
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  useWindowDimensions: () => ({ width: 390, height: 800 }),
  View: (props: Laid) => {
    if (props.onLayout !== undefined) seen.page = props.onLayout;
    seen.views.push(props.style);
    return props.children ?? null;
  },
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAvoidingView: passthrough }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 48, left: 0, right: 0 }) }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design", () => ({
  layout: { gutter: { compact: 16 }, onboardingColumn: 440 },
  radius: { card: 16, tile: 14 },
  typeScale: { footnote: { lineHeight: 18 }, subheadline: { lineHeight: 20 } },
  useTheme: () => ({ colors: new Proxy({}, { get: () => new Proxy({}, { get: () => "#000" }) }) }),
  withAlpha: (colour: string) => colour,
}));
vi.mock("@/features/onboarding/wide", () => ({ useWideStep: () => false }));
vi.mock("@/ui", () => ({ Button: () => null, Field: () => null, PressableScale: passthrough, Text: passthrough, useFirstLine: () => 0 }));
vi.mock("./PairShell", () => ({ PairActions: passthrough, PairShell: passthrough }));
vi.mock("./parts", () => ({ DoneMark: () => null }));

const { ApprovalSheet } = await import("./ApprovalSheet");

/** One style from what a component was given: the last to name `key` wins. */
const styleOf = (style: unknown, key: string): unknown =>
  [style].flat(3).reduce<unknown>((found, each) => (each as Record<string, unknown> | undefined)?.[key] ?? found, undefined);

let root: ReturnType<typeof hookRoot>;

function drawn(bodyHeight: number): void {
  const words = {
    title: "Log in to this browser?",
    what: "A browser is asking to log in.",
    claim: "It says it's",
    name: "Chrome on Mac",
    says: "It says it's Chrome on Mac",
    where: "Our servers saw it near Lisbon",
    warning: "Approve only a browser in front of you.",
    lengths: { mine: "My computer: 30 days", shared: "Shared: 1 hour" },
    ending: "Any of your devices can end it.",
  };
  root.render(
    createElement(ApprovalSheet, {
      view: { step: "asking", length: "mine", words } as never,
      onChoose: () => undefined,
      onApprove: () => undefined,
      onDecline: () => undefined,
      onDone: () => undefined,
    }),
  );
  seen.views.length = 0;
  seen.page?.({ nativeEvent: { layout: { height: bodyHeight } } });
  root.flush();
}

beforeEach(() => {
  Object.assign(seen, { scroll: undefined, page: undefined, views: [] });
  root = hookRoot();
});
afterEach(() => root.unmount());

describe("Approve and Not now over the system's bar", () => {
  it("end above it when the words are too long to pin them", () => {
    drawn(900);
    expect(styleOf(seen.scroll, "paddingBottom")).toBe(48 + 24);
  });

  it("are pinned above it when the words fit, with no second gap in the page", () => {
    drawn(400);
    expect(styleOf(seen.scroll, "paddingBottom")).toBe(24);
    expect(seen.views.some((style) => styleOf(style, "paddingBottom") === 48)).toBe(true);
  });
});
