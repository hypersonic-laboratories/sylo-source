/**
 * The one place that draws the page on a stage (StagePage.tsx), in a headless React root with the phone's `Image` and the still's `StillImage` stood in for by
 * functions that record what is mounted: a layer of the page leaves the stage only once the layer replacing it has said it loaded.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PictureSlot } from "../../../../core/browser/picture-slot";
import type { Picture } from "../../../../core/browser/sealed";
import type { ViewState } from "../../../../core/browser/views";
import { type HookRoot, hookRoot } from "../../../../fx/test-hook-root";

const seen = vi.hoisted(() => ({
  /** the sealed pictures' `Image`s now mounted, by address, with the props they were last given */
  pictures: new Map<string, { onLoad: () => void }>(),
  /** the still's `StillImage`s now mounted, by address */
  stills: new Map<string, { onLoad: (() => void) | undefined }>(),
  marks: [] as string[],
  front: true,
}));

vi.mock("react-native", async () => {
  const { useEffect } = await import("react");
  return {
    View: ({ children }: { children?: unknown }) => children ?? null,
    StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
    Image: (props: { source: { uri: string }; onLoad: () => void }) => {
      const uri = props.source.uri;
      seen.pictures.set(uri, { onLoad: props.onLoad });
      useEffect(
        () => () => {
          seen.pictures.delete(uri);
        },
        [uri],
      );
      return null;
    },
  };
});
vi.mock("react-native-reanimated", () => ({ default: { View: ({ children }: { children?: unknown }) => children ?? null } }));
vi.mock("@/design", () => ({ cssEase: { out: "ease-out" }, duration: { fast: 150 }, ms: (n: number) => n, useReducedMotion: () => false }));
vi.mock("@/features/sylo/StillImage", async () => {
  const { useEffect } = await import("react");
  return {
    StillImage: (props: { uri: string; onLoad?: () => void }) => {
      const uri = props.uri;
      seen.stills.set(uri, { onLoad: props.onLoad });
      useEffect(
        () => () => {
          seen.stills.delete(uri);
        },
        [uri],
      );
      return null;
    },
  };
});
vi.mock("@/core/browser/live-trace", () => ({
  liveTrace: (mark: string) => {
    seen.marks.push(mark);
  },
}));
vi.mock("./use-live", () => ({ useAppInFront: () => seen.front }));

const { StagePage } = await import("./StagePage");
const { dataUri, SETTLE_MS } = await import("./SealedPicture");

const picture = (n: number): Picture => ({ jpeg: Uint8Array.from([0xff, 0xd8, n & 0xff, n >> 8]), width: 1280, height: 800, seq: n, doc: "d", at: n });
const uriOf = (n: number): string => dataUri(picture(n).jpeg);
const KEPT_A = "data:image/jpeg;base64,kept-a";
const KEPT_B = "data:image/jpeg;base64,kept-b";
const kept = (uri: string) => ({ uri, at: Date.now() });

const slot = new PictureSlot();
/** A pictures view that is live and has drawn pictures (a task in a box newer than minor 36, or in the person's Chrome). */
const liveState = (n: number): ViewState =>
  ({
    phase: "live",
    stream: undefined,
    firstFrame: true,
    screen: { width: 1280, height: 800 },
    holdsControl: false,
    wantsControl: false,
    focused: false,
    focusSeq: 0,
    picture: picture(n),
    pictures: slot,
  }) as ViewState;
/** The same view lost: `#streamEnded` clears the picture and marks it reconnecting. */
const lostState = (phase: ViewState["phase"] = "ended"): ViewState => ({ ...liveState(1), phase, picture: undefined, firstFrame: false, reconnecting: true });

let root: HookRoot;
function settle(): void {
  root.flush();
  vi.advanceTimersByTime(1);
  root.flush();
}
function draw(state: ViewState, over: { kept?: { uri: string; at: number }; still?: string } = {}) {
  root.render(createElement(StagePage, { state, kept: over.kept, still: over.still, width: 300, height: 200, playing: false }));
  settle();
}
/** The phone saying the sealed picture `n` is decoded. */
function decoded(n: number): void {
  const mine = seen.pictures.get(uriOf(n));
  expect(mine).toBeDefined();
  mine?.onLoad();
  settle();
}
/** The phone saying a still is decoded. */
function stillDecoded(uri: string): void {
  const mine = seen.stills.get(uri);
  expect(mine).toBeDefined();
  mine?.onLoad?.();
  settle();
}
const pictureUris = (): string[] => [...seen.pictures.keys()];
const stillUris = (): string[] => [...seen.stills.keys()];
const stageMarks = (): string[] => seen.marks.filter((mark) => mark.startsWith("stage:"));

beforeEach(() => {
  seen.pictures.clear();
  seen.stills.clear();
  seen.marks.length = 0;
  seen.front = true;
  slot.clear();
  root = hookRoot();
  vi.useFakeTimers();
});

afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("a stage that was drawing the page when its view is lost", () => {
  it("keeps the live picture until the kept frame has loaded, and only then lets it go", () => {
    slot.put(picture(1));
    draw(liveState(1));
    decoded(1);
    expect(pictureUris()).toEqual([uriOf(1)]);
    // the view is lost: the picture is cleared and the phone's kept frame is there in the same commit
    slot.clear();
    draw(lostState(), { kept: kept(KEPT_A) });
    // (the kept frame is mounted but has not decoded: the stage still shows the page, never black with only its words)
    expect(pictureUris()).toEqual([uriOf(1)]);
    expect(stillUris()).toEqual([KEPT_A]);
    stillDecoded(KEPT_A);
    expect(pictureUris()).toEqual([]);
    expect(stillUris()).toEqual([KEPT_A]);
  });

  it("lets the live picture go in the same commit when there is no kept frame to freeze toward (a pay run)", () => {
    slot.put(picture(1));
    draw(liveState(1));
    decoded(1);
    slot.clear();
    draw(lostState());
    expect(pictureUris()).toEqual([]);
    expect(stillUris()).toEqual([]);
  });

  it("lets the live picture go when only a still can stand in, not a kept frame", () => {
    slot.put(picture(1));
    draw(liveState(1));
    decoded(1);
    slot.clear();
    draw(lostState(), { still: "data:image/jpeg;base64,still" });
    expect(pictureUris()).toEqual([]);
  });

  it("lets it go after SETTLE_MS when the kept frame never says it loaded", () => {
    slot.put(picture(1));
    draw(liveState(1));
    decoded(1);
    slot.clear();
    draw(lostState(), { kept: kept(KEPT_A) });
    vi.advanceTimersByTime(SETTLE_MS - 100);
    root.flush();
    expect(pictureUris()).toEqual([uriOf(1)]);
    vi.advanceTimersByTime(200);
    root.flush();
    expect(pictureUris()).toEqual([]);
  });

  it("freezes nothing that never drew", () => {
    slot.put(picture(1));
    draw(liveState(1));
    // (the picture has not said it loaded)
    slot.clear();
    draw(lostState(), { kept: kept(KEPT_A) });
    expect(pictureUris()).toEqual([]);
  });
});

describe("the still under the page", () => {
  it("keeps the old kept frame mounted until a newer one has loaded, and the old one goes on the new one's load", () => {
    draw(lostState(), { kept: kept(KEPT_A) });
    stillDecoded(KEPT_A);
    draw(lostState(), { kept: kept(KEPT_B) });
    expect(stillUris().sort()).toEqual([KEPT_A, KEPT_B].sort());
    stillDecoded(KEPT_B);
    expect(stillUris()).toEqual([KEPT_B]);
  });

  it("is gone with the kept frame that was forgotten (a page that ended for good leaves none)", () => {
    draw(lostState(), { kept: kept(KEPT_A) });
    stillDecoded(KEPT_A);
    draw(lostState());
    expect(stillUris()).toEqual([]);
  });

  it("stays under the live picture on the way back until that picture has said it is shown, and after it (covered)", () => {
    draw(lostState(), { kept: kept(KEPT_B) });
    stillDecoded(KEPT_B);
    slot.put(picture(2));
    draw(liveState(2), { kept: kept(KEPT_B) });
    // the live picture is mounted and has not decoded: the kept frame is what is drawn
    expect(pictureUris()).toEqual([uriOf(2)]);
    expect(stillUris()).toEqual([KEPT_B]);
    decoded(2);
    expect(stillUris()).toEqual([KEPT_B]);
  });
});

describe("the mark of what is drawn", () => {
  it("names the live picture, the frozen one and the kept frame in turn, and nothing before the first of them", () => {
    slot.put(picture(1));
    draw(liveState(1));
    decoded(1);
    slot.clear();
    draw(lostState(), { kept: kept(KEPT_A) });
    stillDecoded(KEPT_A);
    const marks = stageMarks();
    expect(marks).toContain("stage:live");
    expect(marks.indexOf("stage:frozen")).toBeGreaterThan(marks.indexOf("stage:live"));
    expect(marks.at(-1)).toBe("stage:kept");
    expect(marks.indexOf("stage:kept")).toBeGreaterThan(marks.indexOf("stage:frozen"));
    expect(marks.slice(marks.indexOf("stage:frozen"))).not.toContain("stage:none");
  });

  it("is told again when the phase changes with what is drawn unchanged", () => {
    draw(lostState("ended"), { kept: kept(KEPT_A) });
    stillDecoded(KEPT_A);
    const before = stageMarks().length;
    draw(lostState("opening"), { kept: kept(KEPT_A) });
    expect(stageMarks().length).toBe(before + 1);
    expect(stageMarks().at(-1)).toBe("stage:kept");
  });

  it("is told again when the view stops or starts reconnecting with what is drawn unchanged", () => {
    draw(lostState("ended"), { kept: kept(KEPT_A) });
    stillDecoded(KEPT_A);
    const before = stageMarks().length;
    draw({ ...lostState("ended"), reconnecting: undefined }, { kept: kept(KEPT_A) });
    expect(stageMarks().length).toBe(before + 1);
  });

  it("is told again when the app comes to the front with what is drawn unchanged", () => {
    draw(lostState(), { kept: kept(KEPT_A) });
    stillDecoded(KEPT_A);
    seen.front = false;
    draw(lostState(), { kept: kept(KEPT_A) });
    const before = stageMarks().length;
    seen.front = true;
    draw(lostState(), { kept: kept(KEPT_A) });
    expect(stageMarks().length).toBe(before + 1);
    expect(stageMarks().at(-1)).toBe("stage:kept");
  });

  it("does not repeat while nothing it depends on changes", () => {
    draw(lostState(), { kept: kept(KEPT_A) });
    stillDecoded(KEPT_A);
    const before = stageMarks().length;
    draw(lostState(), { kept: kept(KEPT_A) });
    draw(lostState(), { kept: kept(KEPT_A) });
    expect(stageMarks().length).toBe(before);
  });
});
