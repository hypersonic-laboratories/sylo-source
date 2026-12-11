/**
 * ClampedText on iOS and Android: what each layer is given (react-native is a stand-in that records what it is asked to draw, and the native view is a stand-in too).
 * The cut itself is made by the native view; what it makes is held to clamp-vectors.json on a device (the dev screen /clamp-vectors).
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../fx/test-hook-root";

type Props = Record<string, unknown> & { children?: unknown };

const seen = vi.hoisted(() => ({
  wrapper: null as unknown,
  text: null as unknown,
  shield: null as unknown,
  native: null as unknown,
  os: "android",
  hasNative: true,
  rtl: false,
}));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style)
      ? Object.assign({}, ...style.map(flatten))
      : style === null || style === undefined || style === false
        ? {}
        : (style as Record<string, unknown>);
  return {
    Platform: {
      get OS() {
        return seen.os;
      },
    },
    I18nManager: {
      get isRTL() {
        return seen.rtl;
      },
    },
    StyleSheet: { flatten },
    processColor: (c: unknown) => (c === "black" ? 0xff000000 : c === "transparent" ? 0 : typeof c === "string" && c.startsWith("#") ? 0xff111111 : null),
    View: (props: Props) => {
      // the shield around the native view is the one out of the touches
      if (props.pointerEvents === "none") seen.shield = props;
      else seen.wrapper = props;
      return h("view", null, props.children as never);
    },
    Text: (props: Props) => {
      seen.text = props;
      return h("text", null, props.children as never);
    },
  };
});

vi.mock("../../modules/sylo-clamp", async () => {
  const { createElement: h } = await import("react");
  const Native = (props: Props) => {
    seen.native = props;
    return h("native", null);
  };
  return {
    // null: a binary without the module, and the web
    get SyloClampText() {
      return seen.hasNative ? Native : null;
    },
  };
});

const { ClampedText } = await import("./ClampedText");

/** The platform and the module the next render meets. */
function load(os: string, hasNative = true, rtl = false) {
  seen.os = os;
  seen.hasNative = hasNative;
  seen.rtl = rtl;
}
beforeEach(() => load("android"));

const TITLE = "A cozy hedgehog curled up on a knitted blanket beside a frosted window with soft amber light";
const style = { fontSize: 15, lineHeight: 20, fontFamily: "Inter-Regular", fontWeight: "600", color: "black", margin: 4, paddingHorizontal: 6, paddingTop: 2 };

function mount(rest: Record<string, unknown>, cap?: number, textStyle: Record<string, unknown> = style, limit = 2) {
  seen.wrapper = seen.text = seen.shield = seen.native = null;
  const root = hookRoot();
  root.render(createElement(ClampedText as never, { text: TITLE, limit, textStyle, cap, rest } as never));
  return root;
}
const props = (x: unknown) => x as Props;
const flat = (x: unknown) => (Array.isArray(x) ? Object.assign({}, ...x) : x) as Record<string, unknown>;

describe("ClampedText on a device: what each layer is given", () => {
  it("draws the whole text in the native view, with the type and the line limit, and keeps the platform's text for the room", () => {
    const root = mount({ allowFontScaling: false, textBreakStrategy: "simple" }, 1.2);
    const native = props(seen.native);
    expect(native.text).toBe(TITLE);
    expect(native.limit).toBe(2);
    expect(native.fontSize).toBe(15);
    expect(native.lineHeight).toBe(20);
    expect(native.fontFamily).toBe("Inter-Regular");
    expect(native.fontWeight).toBe("600");
    expect(native.color).toBe(0xff000000);
    expect(native.allowFontScaling).toBe(false);
    expect(native.textBreakStrategy).toBe("simple");
    expect(native.maxFontSizeMultiplier).toBe(1.2);
    // the platform's text lays out the same room: the same line limit, the same cap, the same type, drawn in no colour
    const text = props(seen.text);
    expect(text.numberOfLines).toBe(2);
    expect(text.maxFontSizeMultiplier).toBe(1.2);
    expect(text.allowFontScaling).toBe(false);
    // Android hides it at one part in a hundred: not at alpha 0 (a screen reader leaves a view at alpha 0 out, and the caller's label, role and actions live here), and not
    // in a colour (High contrast text draws any glyph whose paint has some alpha again, in opaque black with a white outline)
    expect(flat(text.style).opacity).toBe(0.01);
    expect(flat(text.style).color).toBe("black");
    expect(flat(text.style).fontSize).toBe(15);
    root.unmount();
  });

  it("keeps the platform's own clamp on iOS until its native half has run on a simulator", () => {
    load("ios");
    const root = mount({});
    // iOS keeps the platform's clamp: its native half has been typechecked and run against a column model, never on a simulator
    expect(seen.native).toBeNull();
    const text = props(seen.text);
    expect(text.numberOfLines).toBe(2);
    expect(flat(text.style).opacity).toBeUndefined();
    expect(flat(text.style).color).toBe("black");
    root.unmount();
  });

  it("draws the platform's text, plainly, where the binary has no native module (a dev client, a hand-staged update) and on the web: never a text nobody sees", () => {
    load("android", false);
    const root = mount({});
    expect(seen.native).toBeNull();
    const text = props(seen.text);
    expect(text.numberOfLines).toBe(2);
    expect(flat(text.style).opacity).toBeUndefined();
    expect(flat(text.style).color).toBe("black");
    root.unmount();
  });

  it("tells the native view which way the paragraph runs, as Yoga resolves it for the text", () => {
    let root = mount({});
    expect(props(seen.native).paragraphRtl).toBe(false);
    root.unmount();
    root = mount({}, undefined, { ...style, direction: "rtl" });
    expect(props(seen.native).paragraphRtl).toBe(true);
    root.unmount();
    load("android", true, true);
    root = mount({});
    expect(props(seen.native).paragraphRtl).toBe(true);
    root.unmount();
    root = mount({}, undefined, { ...style, direction: "ltr" });
    expect(props(seen.native).paragraphRtl).toBe(false);
    root.unmount();
  });

  it("puts the layout styles on the wrapper and the padding around the native view, out of the touches and the accessibility tree", () => {
    const root = mount({});
    expect(flat(props(seen.wrapper).style)).toEqual({ margin: 4 });
    const shield = props(seen.shield);
    expect(shield.pointerEvents).toBe("none");
    expect(shield.accessibilityElementsHidden).toBe(true);
    expect(shield.importantForAccessibility).toBe("no-hide-descendants");
    expect(flat(shield.style)).toEqual(expect.objectContaining({ position: "absolute", paddingStart: 6, paddingEnd: 6, paddingTop: 2, paddingBottom: 0 }));
    root.unmount();
  });

  it("leaves the platform's text as the one a screen reader meets, with the caller's props", () => {
    const onPress = () => undefined;
    const root = mount({ accessibilityRole: "header", accessibilityLabel: "Hedgehog, 3 of 9", onPress });
    const text = props(seen.text);
    expect(text.accessibilityRole).toBe("header");
    expect(text.accessibilityLabel).toBe("Hedgehog, 3 of 9");
    expect(text.onPress).toBe(onPress);
    expect(text.accessibilityElementsHidden).toBeUndefined();
    expect(props(seen.native).accessibilityLabel).toBeUndefined();
    root.unmount();
  });

  it("applies a text transform to the words the native view draws, as the platform applies it to its own", () => {
    const root = mount({}, undefined, { ...style, textTransform: "uppercase" });
    expect(props(seen.native).text).toBe(TITLE.toLocaleUpperCase());
    root.unmount();
  });

  it("keeps the platform's own clamp for a text the native view cannot draw as the platform would", () => {
    for (const bad of [
      { textShadowColor: "#000", textShadowRadius: 2 },
      { textDecorationStyle: "dotted" },
      { fontVariant: ["small-caps"] },
      { color: { semantic: "label" } },
    ]) {
      const root = mount({}, undefined, { ...style, ...bad });
      expect(seen.native, JSON.stringify(bad)).toBeNull();
      const text = props(seen.text);
      expect(text.numberOfLines).toBe(2);
      expect(flat(text.style).opacity).toBeUndefined();
      root.unmount();
    }
    const root = mount({ dynamicTypeRamp: "body" });
    expect(seen.native).toBeNull();
    root.unmount();
  });
});
