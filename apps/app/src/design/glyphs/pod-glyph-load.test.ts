// The glyphs while the pod glyph pack is downloading, as the web fetches it (./pod-pack-load.web.ts): the default and Music's note draw as the pack draws them,
// any other glyph draws nothing (never the default or another app's) until the pack is in, and then its own.
import { describe, expect, it, vi } from "vitest";

import { POD_PACK } from "./pod-pack";

const download = vi.hoisted(() => ({ resolve: undefined as ((pack: unknown) => void) | undefined, asked: 0 }));

vi.mock("./pod-pack-load", () => ({
  loadPack: () => {
    download.asked += 1;
    return new Promise((resolve) => {
      download.resolve = resolve;
    });
  },
}));

const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]);

describe("a pod glyph while the pack downloads", () => {
  it("draws the first glyphs as the pack does, nothing for another, and its own once the pack is in", async () => {
    const { loadPodPack, podPackGlyphs } = await import("./pod-glyph");
    expect(paths(podPackGlyphs(undefined).idle)).toEqual([POD_PACK["squares-four"]?.[1]]);
    expect(paths(podPackGlyphs("music-note").selected)).toEqual([POD_PACK["music-note"]?.[2]]);
    expect(paths(podPackGlyphs("check-circle").idle)).toEqual([]);
    expect(paths(podPackGlyphs("check-circle").selected)).toEqual([]);
    expect(download.asked).toBe(1);
    const arrived = loadPodPack();
    download.resolve?.(POD_PACK);
    await arrived;
    expect(paths(podPackGlyphs("check-circle").idle)).toEqual([POD_PACK["check-circle"]?.[1]]);
    // an id the pack lacks draws the default, now that the pack can say so
    expect(paths(podPackGlyphs("no-such-glyph").idle)).toEqual([POD_PACK["squares-four"]?.[1]]);
  });

  // breaks when the choice of a glyph reads the drawings: before the pack is in, a manifest's own glyph counts as unknown and is swapped for a guess from its title
  it("knows the pack's ids before the drawings are in", async () => {
    vi.resetModules();
    const { hasPodGlyph } = await import("./pod-glyph");
    expect([hasPodGlyph("check-circle"), hasPodGlyph("timer"), hasPodGlyph("no-such-glyph")]).toEqual([true, true, false]);
  });

  // breaks when drawing the default or Music's note asks for the pack: a page with no pod apps downloads 60 KB it never draws
  it("asks for the pack only when a glyph beyond the first two is drawn", async () => {
    vi.resetModules();
    download.asked = 0;
    const { podPackGlyphs } = await import("./pod-glyph");
    podPackGlyphs(undefined);
    podPackGlyphs("music-note");
    expect(download.asked).toBe(0);
    podPackGlyphs("check-circle");
    expect(download.asked).toBe(1);
  });
});
