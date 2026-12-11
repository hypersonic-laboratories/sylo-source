import { describe, expect, it } from "vitest";

import { apart, nativeType, padsOf, transformed } from "./clampStyle.ts";

describe("where a clamped text's style goes (the wrapper is where the text was)", () => {
  const chipName = { fontSize: 15, lineHeight: 20, color: "#111", fontWeight: "600" as const, flexShrink: 1, maxWidth: "100%" as const, marginLeft: 4 };

  it("gives the wrapper the keys that place the text among its siblings, and the text its type", () => {
    const { outer, inner } = apart(chipName);
    // what makes a chip's name shrink with its row and hug its words is the wrapper's now
    expect(outer).toEqual({ flexShrink: 1, maxWidth: "100%", marginLeft: 4 });
    expect(inner).toEqual({ fontSize: 15, lineHeight: 20, color: "#111", fontWeight: "600" });
  });

  it("gives the wrapper the background, border and shadow too, so the full text kept under the cut draws none of them twice", () => {
    const { outer, inner } = apart({
      backgroundColor: "#eee",
      borderRadius: 8,
      borderWidth: 1,
      borderColor: "#ccc",
      opacity: 0.5,
      transform: [{ scale: 1 }],
      paddingHorizontal: 6,
      textAlign: "center",
    });
    expect(Object.keys(outer).sort()).toEqual(["backgroundColor", "borderColor", "borderRadius", "borderWidth", "opacity", "transform"]);
    // the padding stays with the text: the full text and the cut are laid out in the same box
    expect(inner).toEqual({ paddingHorizontal: 6, textAlign: "center" });
  });

  it("takes no style as none", () => {
    expect(apart(undefined)).toEqual({ outer: {}, inner: {} });
  });
});

describe("what the native clamp view draws", () => {
  const color = (c: unknown) => (c === "black" ? 0xff000000 : null);

  it("reads the type from the style and the props", () => {
    expect(
      nativeType(
        { fontSize: 17, lineHeight: 24, fontWeight: "400", color: "black", textAlign: "center", textDecorationLine: "underline" },
        { allowFontScaling: false },
        color,
      ),
    ).toEqual({
      fontSize: 17,
      lineHeight: 24,
      fontWeight: "400",
      color: 0xff000000,
      textAlign: "center",
      underline: true,
      strikethrough: false,
      tabularNumbers: false,
      allowFontScaling: false,
    });
    expect(nativeType({ color: "black", fontVariant: ["tabular-nums"], textTransform: "uppercase" }, {}, color)).toEqual(
      expect.objectContaining({ tabularNumbers: true, transform: "uppercase", fontSize: 14 }),
    );
  });

  it("gives up on what it cannot draw as the platform would", () => {
    expect(nativeType({ color: "black", textShadowRadius: 2 }, {}, color)).toBeNull();
    expect(nativeType({ color: "black", fontVariant: ["small-caps"] }, {}, color)).toBeNull();
    expect(nativeType({ color: "black" }, { dynamicTypeRamp: "body" }, color)).toBeNull();
    expect(nativeType({ color: "nope" }, {}, color)).toBeNull();
  });

  it("insets the view by the text's padding, side by side", () => {
    expect(padsOf({ padding: 4, paddingLeft: 8, paddingVertical: 2 })).toEqual({ paddingTop: 2, paddingBottom: 2, paddingStart: 8, paddingEnd: 4 });
    expect(padsOf({})).toEqual({ paddingTop: 0, paddingBottom: 0, paddingStart: 0, paddingEnd: 0 });
    expect(padsOf({ padding: "10%" })).toBeUndefined();
  });

  it("applies a text transform", () => {
    expect(transformed("a tiny title", "uppercase")).toBe("A TINY TITLE");
    expect(transformed("a tiny title", "capitalize")).toBe("A Tiny Title");
    expect(transformed("A Tiny", undefined)).toBe("A Tiny");
  });
});
