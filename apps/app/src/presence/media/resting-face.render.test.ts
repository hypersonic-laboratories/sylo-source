/**
 * The header's face breathes and then holds still, on every platform. Its idle loop plays, and then nothing plays for REST_MS: on the web and the
 * desktop app no <video> decodes and no frame is copied, and on an iPhone no Skia video runs its frame callback (that callback asks for a frame every
 * display frame for as long as the clip is mounted, paused or not), so a resting face holds its still with its clip unmounted. Android rests its own
 * player by pausing it (./surface.ts), which draws and decodes nothing there.
 *
 * FilmedCreature runs here as it does in the app, with its clip players stood in by recorders: a clip mounts, draws its first frame at once and, played
 * once, ends CLIP_MS later; a looping one never ends.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../fx/test-hook-root";

const rec = vi.hoisted(() => ({
  os: "ios",
  /** Clips mounted now, and every mount so far. */
  mounted: 0,
  mounts: 0,
  /** The Android player's pauses and plays. */
  paused: 0,
}));
/** How long the stand-in clip plays when played once (the idle loops run 4.6 to 6 s). */
const CLIP_MS = 5000;

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  return {
    Platform: {
      get OS() {
        return rec.os;
      },
    },
    StyleSheet: { absoluteFill: {}, create: <T>(s: T) => s },
    View: (p: { children?: ReactNode }) => h("view", null, p.children),
  };
});
vi.mock("react-native-reanimated", async () => {
  const { createElement: h } = await import("react");
  return { default: { View: (p: { children?: ReactNode }) => h("view", null, p.children) } };
});
vi.mock("expo-device", () => ({ isDevice: true }));
vi.mock("expo-image", () => ({ Image: () => null }));

/** A clip as the players draw one: its first frame at once, and its end CLIP_MS later when it plays once. */
const fakeClip = vi.hoisted(() => async () => {
  const { useEffect } = await import("react");
  return function Clip(p: { loop: boolean; onReady?: () => void; onEnd?: () => void }) {
    useEffect(() => {
      rec.mounted += 1;
      rec.mounts += 1;
      p.onReady?.();
      const end = p.loop ? null : setTimeout(() => p.onEnd?.(), CLIP_MS);
      return () => {
        rec.mounted -= 1;
        if (end) clearTimeout(end);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
  };
});
vi.mock("./WebClip", async () => ({ WebClip: await fakeClip() }));
vi.mock("./ClearClip", async () => ({ ClearClip: await fakeClip() }));
vi.mock("expo-video", async () => {
  const { useEffect } = await import("react");
  return {
    VideoView: (p: { onFirstFrameRender?: () => void }) => {
      useEffect(() => {
        rec.mounted += 1;
        rec.mounts += 1;
        p.onFirstFrameRender?.();
        return () => {
          rec.mounted -= 1;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    },
  };
});
vi.mock("./players", () => ({
  acquireCreaturePlayer: () => ({
    playing: true,
    currentTime: 0,
    play: () => undefined,
    pause: () => {
      rec.paused += 1;
    },
    addListener: () => ({ remove: () => undefined }),
  }),
  releaseCreaturePlayer: () => undefined,
}));
vi.mock("./media", () => ({ hasVideo: () => true, stillOf: () => 1, videoOf: () => 2 }));
vi.mock("./art", async () => {
  const { mediaOn } = await import("./plan");
  // the release's media: clear, which Android draws as the pill
  return { creatureMedia: () => mediaOn(rec.os, "clear"), useCreatureMedia: () => mediaOn(rec.os, "clear") };
});
vi.mock("../clips", () => ({ VIDEO_FILL: {} }));
vi.mock("../../design/motion", () => ({ cssEase: { swap: "ease" }, duration: { crossfade: 200, micro: 80 } }));
vi.mock("../../design/theme", () => ({ useTheme: () => ({ isDark: false }) }));
vi.mock("../../design/tokens", () => ({ colors: { light: { creature: { pill: "#eee" } }, dark: { creature: { pill: "#222" } } } }));
vi.mock("../../design/useReducedMotion", () => ({ useLivingMotion: (live = true) => live }));

const { FilmedCreature } = await import("./FilmedCreature");
const { BREATH_MS, REST_MS, RestingIdleProvider } = await import("./surface");

/** A face in its idle, in the header's provider or not, watched for `ms`: the share of the time a clip was mounted, and the clips mounted each 100 ms. */
function watch(asked: boolean, ms: number): { share: number; at: (t: number) => number } {
  const root = hookRoot();
  const face = createElement(FilmedCreature, { species: "fox", state: "idle", size: 56, direct: true });
  root.render(asked ? createElement(RestingIdleProvider, { value: true }, face) : face);
  const seen: number[] = [];
  let on = 0;
  for (let t = 0; t < ms; t += 100) {
    vi.advanceTimersByTime(100);
    root.flush();
    seen.push(rec.mounted);
    if (rec.mounted > 0) on += 100;
  }
  root.unmount();
  return { share: on / ms, at: (t: number) => seen[Math.floor(t / 100) - 1] ?? -1 };
}

beforeEach(() => {
  vi.useFakeTimers();
  rec.mounted = 0;
  rec.mounts = 0;
  rec.paused = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

const CYCLE = BREATH_MS + REST_MS;

// the break: a face that never rests (a provider honoured on Android only, a breath that pauses the clip but keeps it mounted) has a clip mounted all the time
describe("the header's face at rest", () => {
  for (const os of ["ios", "web"]) {
    it(`unmounts its clip between breaths, so nothing decodes or asks for frames while it holds still (${os})`, () => {
      rec.os = os;
      const { share, at } = watch(true, 3 * CYCLE);
      // one loop, then still: well under a fifth of the time with a clip mounted
      expect(share).toBeLessThanOrEqual(0.2);
      // nothing mounted in the middle of a rest
      expect(at(BREATH_MS + REST_MS / 2)).toBe(0);
      // and it breathes again, each cycle
      expect(rec.mounts).toBeGreaterThanOrEqual(3);
    });
  }

  it("keeps its clip mounted on Android, where its own player pauses instead (a paused player decodes nothing)", () => {
    rec.os = "android";
    const { share } = watch(true, 3 * CYCLE);
    expect(share).toBe(1);
    expect(rec.paused).toBeGreaterThanOrEqual(3);
  });

  it("plays on where nothing asks it to rest (Your Sylo's page, the picker)", () => {
    rec.os = "web";
    const { share } = watch(false, CYCLE);
    expect(share).toBe(1);
    expect(rec.mounts).toBe(1);
  });
});
