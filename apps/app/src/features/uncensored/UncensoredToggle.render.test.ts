/**
 * The side chat's Uncensored toggle, drawn by react-native-web to markup: in a new chat it is a switch a press changes; once the chat has started it is
 * locked, which it shows (a dimmed glyph, a switch the web reads as unchangeable) and says (its hint, and the note a press shows).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry } from "react-native-web";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

vi.mock("@lingui/core/macro", () => ({ t: (s: TemplateStringsArray) => s.join("") }));
vi.mock("react-native", async () => import("react-native-web"));
vi.mock("expo-symbols", async () => ({ SymbolView: (await import("react-native-web")).View }));

/** What the toggle hands its press target, read back so a press can be made without a DOM. */
const pressed: { props: Record<string, unknown> | null } = { props: null };
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    Glass: web.View,
    PressableScale: (props: Record<string, unknown>) => {
      pressed.props = props;
      const { onPress: _press, haptic: _haptic, containerStyle: _container, accessibilityState, ...rest } = props;
      const state = accessibilityState as { checked?: boolean; disabled?: boolean };
      return h(web.View, { ...rest, role: "switch", "aria-checked": state.checked });
    },
  };
});
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return { layout: { hit: 44 }, radius: { full: 999 }, useTheme: () => ({ colors: colors.light, isDark: false }) };
});

import { LOCKED_OPACITY, lockedLine, UncensoredToggle } from "./UncensoredToggle.tsx";

function draw(props: Parameters<typeof UncensoredToggle>[0]): string {
  AppRegistry.registerComponent("uncensored-toggle", () => () => createElement(UncensoredToggle, props));
  const { element } = AppRegistry.getApplication("uncensored-toggle", {});
  return renderToStaticMarkup(element);
}

beforeEach(() => {
  pressed.props = null;
});

describe("the side chat's Uncensored toggle", () => {
  it("in a new chat is a switch a press changes, drawn at full strength", () => {
    const onPress = vi.fn();
    const html = draw({ on: false, locked: false, onPress });
    expect(html).not.toContain("aria-readonly");
    expect(html).not.toContain(`opacity:${LOCKED_OPACITY}`);
    expect(pressed.props?.accessibilityState).toEqual({ checked: false, disabled: false });
    expect(pressed.props?.accessibilityHint).toBe("Makes this new chat an Uncensored chat. It can only be chosen before the first message.");
    (pressed.props?.onPress as (() => void) | undefined)?.();
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("once the chat has started is locked: dimmed, read as a switch that can't change, and a press says the choice is set for this chat", () => {
    for (const on of [true, false]) {
      const onLocked = vi.fn();
      const html = draw({ on, locked: true, onPress: undefined, onLocked });
      expect(html).toContain('aria-readonly="true"');
      expect(html).toContain(`opacity:${LOCKED_OPACITY}`);
      expect(pressed.props?.accessibilityState).toEqual({ checked: on, disabled: true });
      expect(html).toContain(`aria-checked="${on}"`);
      expect(pressed.props?.accessibilityHint).toBe(lockedLine(on));
      expect(pressed.props?.haptic).toBeUndefined();
      (pressed.props?.onPress as (() => void) | undefined)?.();
      expect(onLocked).toHaveBeenCalledWith(lockedLine(on));
    }
    expect(lockedLine(true)).toBe("Set for this chat: it stays Uncensored.");
    expect(lockedLine(false)).toBe("Set for this chat. A new side chat can be Uncensored.");
  });
});

describe("the chat screen shows the locked toggle's line", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  test("as a note over the composer, with the lock glyph", () => {
    const screen = fs.readFileSync(filePathOf(new URL("../../app/(app)/chat/index.tsx", import.meta.url)), "utf8");
    expect(screen).toMatch(/<UncensoredToggle [^>]*onLocked=\{setLockedNote\}/);
    expect(screen).toMatch(/<Toast message=\{lockedNote\} symbol=\{LOCK_SYMBOL\}/);
    expect(screen).toContain("{lockedToast}");
  });
});
