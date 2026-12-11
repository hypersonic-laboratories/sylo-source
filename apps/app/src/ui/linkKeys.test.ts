/**
 * Keyboard activation of words that act as a link (ui/linkKeys.ts, applied by ui/Text.tsx): Enter opens a link as a click does, Space too for a
 * button, nothing else does, and a key that bubbles from a link inside another is the inner link's. A web check (a focused link, Enter,
 * nothing) failed on main because react-native-web gives a Text with `onPress` the click and no key.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// the web build's Platform, and a Text that hands its props over instead of drawing; the theme and the native clamp are not what is read here
const drawn: { props: Record<string, unknown> | null } = { props: null };
vi.mock("react-native", () => ({
  Platform: { OS: "web", select: (options: { web?: string; default?: string }) => options.web ?? options.default },
  StyleSheet: { flatten: (style: unknown) => style },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
  Text: (props: Record<string, unknown>) => {
    drawn.props = props;
    return createElement("span");
  },
}));
vi.mock("../design/theme", async () => {
  const { colors } = await import("../design/tokens");
  return { useTheme: () => ({ colors: colors.light }) };
});
vi.mock("./ClampedText", () => ({ ClampedText: () => null }));

import { node } from "./headlessChrome.ts";
import { activates, activatingKeys, type KeyEvent, keepKeyFromEnclosing, withLinkKeys } from "./linkKeys.ts";
import { Text } from "./Text.tsx";

const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: URL, options: { recursive: boolean }): string[];
  readFileSync(path: URL, encoding: "utf8"): string;
};
const { readdirSync, readFileSync } = fs;

const press = (key: string, more: Partial<KeyEvent> = {}): KeyEvent & { prevented: boolean } => {
  const target = {};
  const event = { key, target, currentTarget: target, prevented: false, preventDefault: () => void (event.prevented = true), ...more };
  return event;
};

describe("which keys activate", () => {
  it("is Enter for a link, Enter and Space for a button, and nothing for words that are neither", () => {
    expect(activatingKeys("link")).toEqual(["Enter"]);
    expect(activatingKeys("button")).toEqual(["Enter", " "]);
    expect(activatingKeys(undefined)).toEqual([]);
    expect(activatingKeys("header")).toEqual([]);
  });

  it("ignores a held key, a shortcut, and a key that bubbled up from something inside", () => {
    expect(activates(press("Enter"), "link")).toBe(true);
    expect(activates(press("Enter", { repeat: true }), "link")).toBe(false);
    expect(activates(press("Enter", { metaKey: true }), "link")).toBe(false);
    expect(activates(press("Enter", { ctrlKey: true }), "link")).toBe(false);
    expect(activates(press("Enter", { target: {} }), "link")).toBe(false);
    expect(activates(press(" "), "link")).toBe(false);
    expect(activates(press("a"), "link")).toBe(false);
  });
});

describe("withLinkKeys", () => {
  it("opens a link on Enter with the key event, as a click does, and holds the key's own default back", () => {
    const onPress = vi.fn();
    const { onKeyDown } = withLinkKeys({ onPress, accessibilityRole: "link" }, true) as unknown as { onKeyDown: (e: KeyEvent) => void };
    const enter = press("Enter");
    onKeyDown(enter);
    expect(onPress).toHaveBeenCalledExactlyOnceWith(enter);
    expect(enter.prevented).toBe(true);
  });

  it("does not open a link on Space (a link is not a button), and leaves the key alone", () => {
    const onPress = vi.fn();
    const { onKeyDown } = withLinkKeys({ onPress, accessibilityRole: "link" }, true) as unknown as { onKeyDown: (e: KeyEvent) => void };
    const space = press(" ");
    onKeyDown(space);
    expect(onPress).not.toHaveBeenCalled();
    expect(space.prevented).toBe(false);
  });

  it("presses a button on Enter and on Space, and Space does not scroll the page", () => {
    const onPress = vi.fn();
    const { onKeyDown } = withLinkKeys({ onPress, role: "button" }, true) as unknown as { onKeyDown: (e: KeyEvent) => void };
    const space = press(" ");
    onKeyDown(press("Enter"));
    onKeyDown(space);
    expect(onPress).toHaveBeenCalledTimes(2);
    expect(space.prevented).toBe(true);
  });

  it("runs the Text's own key handler first, and changes nothing where there is no press, no role, or no web", () => {
    const order: string[] = [];
    const own = () => order.push("own");
    const { onKeyDown } = withLinkKeys({ onPress: () => order.push("press"), onKeyDown: own, accessibilityRole: "link" }, true) as unknown as {
      onKeyDown: (e: KeyEvent) => void;
    };
    onKeyDown(press("Enter"));
    expect(order).toEqual(["own", "press"]);
    const noPress = { accessibilityRole: "link" };
    const plain = { onPress: () => undefined };
    const native = { onPress: () => undefined, accessibilityRole: "link" };
    expect(withLinkKeys(noPress, true)).toBe(noPress);
    expect(withLinkKeys(plain, true)).toBe(plain);
    expect(withLinkKeys(native, false)).toBe(native);
  });
});

describe("Text, the one primitive every link is drawn with", () => {
  it("hands the platform a key handler for words that are a link, and none for words that are not", () => {
    const onPress = vi.fn();
    renderToStaticMarkup(createElement(Text, { accessibilityRole: "link", onPress }, "the docs"));
    const onKeyDown = drawn.props?.onKeyDown as ((e: KeyEvent) => void) | undefined;
    expect(typeof onKeyDown).toBe("function");
    onKeyDown?.(press("Enter"));
    expect(onPress).toHaveBeenCalledTimes(1);
    renderToStaticMarkup(createElement(Text, { onPress }, "just words with a press"));
    expect(drawn.props?.onKeyDown).toBeUndefined();
    renderToStaticMarkup(createElement(Text, {}, "words"));
    expect(drawn.props?.onKeyDown).toBeUndefined();
  });
});

describe("a link drawn with a Pressable", () => {
  it("opens on Enter through the Pressable's own press, and leaves a button to react-native-web (its own Enter and Space)", () => {
    const onPress = vi.fn();
    const asLink = withLinkKeys({ onPress, accessibilityRole: "link" }, true, ["link"]) as unknown as { onKeyDown: (e: KeyEvent) => void };
    asLink.onKeyDown(press("Enter"));
    expect(onPress).toHaveBeenCalledTimes(1);
    const asButton = { onPress, accessibilityRole: "button" };
    expect(withLinkKeys(asButton, true, ["link"])).toBe(asButton);
  });

  it("is PressableScale's doing, once, so every control drawn with it that is a link opens from the keyboard", () => {
    const source = readFileSync(new URL("./PressableScale.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/withLinkKeys\([\s\S]*?\["link"\]\s*,?\s*\)/);
    expect(source).toMatch(/onKeyDown/);
  });

  it("is never drawn with a raw Pressable (react-native-web gives it no Enter as a link), but for the dev build's own update gate", () => {
    const root = new URL("..", import.meta.url);
    const raw = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => /\.tsx$/.test(file) && !/\.test\./.test(file))
      .filter((file) => {
        const source = readFileSync(new URL(file, root), "utf8");
        return /<Pressable[\s>]/.test(source) && /accessibilityRole="link"/.test(source);
      });
    expect(raw).toEqual(["core/dev-build/update-gate.tsx"]);
  });
});

describe("a control inside another control keeps its Enter and Space from it", () => {
  // a web check found it: react-native-web draws a Pressable with role "button" as a native <button>, and a browser's button clicks itself for
  // an Enter or a Space that bubbles up from the link inside it. A Mepedia chip (a link) in a fact row (a button): Space opened the row's sheet, Enter both.
  const element = (tagName: string, role: string | null, parentElement: unknown = null) => ({
    tagName,
    parentElement,
    getAttribute: (n: string) => (n === "role" ? role : null),
  });
  const row = element("BUTTON", "button");
  const chip = element("DIV", "link", row);
  const lone = element("DIV", "link", element("DIV", null, element("BODY", null)));
  const keyOn = (key: string, el: unknown, more: Partial<KeyEvent> = {}) => press(key, { target: el, currentTarget: el, ...more });

  it("cancels the key's default for Enter and Space pressed on a control that sits inside another (so the row's button does not click)", () => {
    for (const key of ["Enter", " "]) {
      const e = keyOn(key, chip);
      keepKeyFromEnclosing(e);
      expect(e.prevented, key).toBe(true);
    }
    // a button inside a row too: its own press is the key's, never also the row's
    const inner = element("DIV", "button", row);
    const e = keyOn("Enter", inner);
    keepKeyFromEnclosing(e);
    expect(e.prevented).toBe(true);
  });

  it("leaves a lone link's Space alone (it scrolls the page), and every other key and every key that came up from deeper", () => {
    const space = keyOn(" ", lone);
    keepKeyFromEnclosing(space);
    expect(space.prevented).toBe(false);
    for (const key of ["a", "ArrowDown", "Tab", "Escape"]) {
      const e = keyOn(key, chip);
      keepKeyFromEnclosing(e);
      expect(e.prevented, key).toBe(false);
    }
    const deeper = press("Enter", { target: element("SPAN", null, chip), currentTarget: chip });
    keepKeyFromEnclosing(deeper);
    expect(deeper.prevented).toBe(false);
  });

  it("is done by withLinkKeys (every Text link) and by PressableScale for every role (every Pressable)", () => {
    const onPress = vi.fn();
    const { onKeyDown } = withLinkKeys({ onPress, accessibilityRole: "link" }, true) as unknown as { onKeyDown: (e: KeyEvent) => void };
    const space = keyOn(" ", chip);
    onKeyDown(space);
    expect(onPress).not.toHaveBeenCalled();
    expect(space.prevented, "Space on a Text link in a button row").toBe(true);
    const source = readFileSync(new URL("./PressableScale.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/keepKeyFromEnclosing\(e\)/);
  });
});
