/**
 * A video's tile wears its length bottom right ("1:23") and a list's small thumbnail does not (its facts line says it); a picture's tile wears none. Drawn by
 * react-native-web, the web build's renderer (change drive_media).
 */
import type { FileRef } from "@sylo/protocol/client/files";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("expo-image", async () => {
  const { createElement: h } = await import("react");
  return { Image: ({ source }: { source: { uri: string } }) => h("img", { src: source.uri, alt: "" }) };
});
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("react-native-svg", () => ({ default: () => null, Path: () => null }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  const typography = await import("@/design/typography");
  return {
    radius: tokens.radius,
    typeScale: typography.typeScale,
    colors: tokens.colors,
    p: () => 0,
    mixOklab: () => "#000000",
    withAlpha: () => "#000000",
    useTheme: () => ({ scheme: "light", colors: tokens.colors.light, elevation: { thumb: "none" } }),
  };
});
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    Text: ({ children }: { children?: unknown }) => h(web.Text, null, children as never),
    KindDisc: () => null,
    LetterDisc: () => null,
    PictureRim: () => null,
    siteFill: () => "#000000",
  };
});
vi.mock("@/features/chat/cards/artifacts/page/PageArt", () => ({ PageArt: () => null }));
vi.mock("./photo", () => ({ usePhotoImage: () => ({ image: undefined }) }));
vi.mock("./thumb/thumbs", () => ({
  useThumbFace: () => ({ thumb: { t: "image", uri: "data:image/jpeg;base64,/9j/4AAQ" }, face: "thumb" }),
}));

import { Face } from "./Face";
import { itemFromFile } from "./stored";

const file = (name: string, media: string, ms?: number): FileRef =>
  ({
    id: "fAAAAAAAAAAAAAAAAAAAAA",
    name,
    media,
    size: 8_000_000,
    sha256: "A".repeat(43),
    source: { kind: "device" },
    at: "2026-11-02T10:00:00.000Z",
    waiting: false,
    words: false,
    thumb: { of: "A".repeat(43), r: 4, kind: "image", size: 900, ...(ms === undefined ? {} : { ms }) },
  }) as FileRef;

const draw = (item: ReturnType<typeof itemFromFile>, size: number) => renderToStaticMarkup(createElement(Face, { item, size, now: Date.now() }));

describe("a video's tile", () => {
  it("wears its length at tile size, with the thumbnail behind it", () => {
    const out = draw(itemFromFile(file("clip.mp4", "video/mp4", 83_000)), 180);
    expect(out).toContain("1:23");
    expect(out).toContain("data:image/jpeg;base64,/9j/4AAQ");
  });

  it("wears none at a list's thumbnail size, and none for a picture or a video with no length yet", () => {
    expect(draw(itemFromFile(file("clip.mp4", "video/mp4", 83_000)), 56)).not.toContain("1:23");
    expect(draw(itemFromFile(file("a.png", "image/png", 83_000)), 180)).not.toContain("1:23");
    expect(draw(itemFromFile(file("clip.mp4", "video/mp4")), 180)).not.toMatch(/\d:\d\d/);
  });
});
