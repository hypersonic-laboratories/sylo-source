/**
 * The backdrop on the platforms. A view's `onClick` is a web prop that React Native never delivers (an Android emulator saw no call, so a rename window's tap
 * away did nothing), so a phone's backdrop is a touch (a Pressable, out of a screen reader's tree) and the web's stays a plain view with a click, never a control.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../fx/test-hook-root";

type Props = Record<string, unknown>;

const seen = vi.hoisted(() => ({ os: "android", drawn: [] as { kind: string; props: Record<string, unknown> }[] }));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  return {
    Platform: {
      get OS() {
        return seen.os;
      },
    },
    StyleSheet: { absoluteFill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } },
    View: (props: Props) => (seen.drawn.push({ kind: "View", props }), h("view", null)),
    Pressable: (props: Props) => (seen.drawn.push({ kind: "Pressable", props }), h("pressable", null)),
  };
});

const { Backdrop } = await import("./Backdrop");

function draw(os: string, onPress?: () => void) {
  seen.os = os;
  seen.drawn = [];
  const root = hookRoot();
  root.render(createElement(Backdrop, { color: "transparent", onPress }));
  root.unmount();
  expect(seen.drawn).toHaveLength(1);
  return seen.drawn[0] as { kind: string; props: Record<string, unknown> };
}

beforeEach(() => {
  seen.drawn = [];
});

describe("Backdrop", () => {
  it.each(["android", "ios"])("on %s a press reaches onPress: it is a touch, not a click prop", (os) => {
    const onPress = vi.fn();
    const { kind, props } = draw(os, onPress);
    expect(kind).toBe("Pressable");
    (props.onPress as () => void)();
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(props.onClick).toBeUndefined();
    // no control: out of a screen reader's tree
    expect(props.accessible).toBe(false);
    expect(props.importantForAccessibility).toBe("no");
  });

  it("on the web is a plain view with a click: never a Pressable (the Tab order, where focus lands first)", () => {
    const onPress = vi.fn();
    const { kind, props } = draw("web", onPress);
    expect(kind).toBe("View");
    (props.onClick as () => void)();
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(props.onPress).toBeUndefined();
    expect(props.tabIndex).toBeUndefined();
  });

  it.each(["android", "web"])("on %s without onPress it is a view that takes no press", (os) => {
    const { kind, props } = draw(os);
    expect(kind).toBe("View");
    expect(props.onClick).toBeUndefined();
    expect(props.onPress).toBeUndefined();
  });
});
