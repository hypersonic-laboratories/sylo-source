/**
 * A resting face stays quiet: Chat's header face was a texture, and each of its video frames recomposited the window, so an idle Chat drew 12 to 24 frames
 * a second on a phone while its face played. It plays one loop in six now, and on a surface of its own (clipped round) so a frame it does play draws
 * nothing in the app. These hold that rhythm and that the header asks for both.
 */
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../fx/test-hook-root";
import { BREATH_MS, idleShare, REST_MS, RestingIdleProvider, useRestingIdle } from "./surface";

// the platform the hooks read, set by each test (the hooks read it as they run)
const platform = vi.hoisted(() => ({ OS: "android" }));
vi.mock("react-native", () => ({ Platform: platform }));

// the app's tests have no Node types: the few calls this makes, typed here (as nav/tab-switch-cost.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const src = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

describe("a resting face's idle", () => {
  it("plays under a fifth of the time, one loop at a time", () => {
    expect(idleShare()).toBeLessThanOrEqual(0.2);
    expect(REST_MS).toBeGreaterThanOrEqual(5 * BREATH_MS);
  });

  it("is what the layer's timer follows: play for BREATH_MS, hold for REST_MS, nothing else", () => {
    const layer = src("./FilmedCreature.tsx");
    expect(layer).toContain("t = setTimeout(flip, resting ? REST_MS : BREATH_MS);");
    expect(layer).toContain("player.pause();");
    expect(layer).not.toMatch(/setTimeout\(flip, \d/);
  });

  it("is asked for by Chat's header face, on a surface of its own that stays round", () => {
    expect(src("../../features/chat/ChatHeader.tsx")).toMatch(/<RoundSurfaceVideoProvider value>\s*<RestingIdleProvider value>\s*<Bust/);
  });

  it("is played on a surface (not a texture) wherever a provider asks for one, round or masked", () => {
    const layer = src("./FilmedCreature.tsx");
    expect(layer).toContain("const onSurface = squareSurface || roundSurface;");
    expect(layer).toContain('surfaceType={onSurface ? "surfaceView" : "textureView"}');
    // only the masked kind is drawn square: a round surface keeps the creature's own round clip; a clear clip (Skia, never a surface) never is
    expect(layer).toContain("const surface = useSurfaceVideo();");
    expect(layer).toContain('const squared = surface && look !== "clear";');
  });
});

describe("a resting face, on every platform", () => {
  /** What `useRestingIdle` says for a face drawn on `os`, inside the header's provider or not. */
  function rests(os: string, asked: boolean): boolean | null {
    platform.OS = os;
    let said: boolean | null = null;
    const Probe = () => {
      said = useRestingIdle();
      return null;
    };
    const root = hookRoot();
    root.render(asked ? createElement(RestingIdleProvider, { value: true }, createElement(Probe)) : createElement(Probe));
    root.unmount();
    return said;
  }

  // the break: a provider honoured on Android alone left the header's face playing its idle all day on an iPhone, the web and the desktop app
  for (const os of ["ios", "web", "android"]) {
    it(`rests where the header asks it to, and plays on where nothing does (${os})`, () => {
      expect(rests(os, true)).toBe(true);
      expect(rests(os, false)).toBe(false);
    });
  }
});
