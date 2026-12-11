/**
 * The stage that draws a task's pictures (SealedPicture.tsx), in a headless React root with the phone's `Image` stood in for by a function that keeps what it
 * was given: a page that sends a picture many times a second makes the stage draw once for each one the phone has decoded, never once for each that came.
 */
import { createElement, Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PictureSlot } from "../../../../core/browser/picture-slot";
import type { Picture } from "../../../../core/browser/sealed";
import { type HookRoot, hookRoot } from "../../../../fx/test-hook-root";

interface Shown {
  readonly source: { readonly uri: string };
  readonly onLoad: () => void;
  readonly onError?: () => void;
  readonly fadeDuration?: number;
}
const images: Shown[] = [];

vi.mock("react-native", () => ({
  View: ({ children }: { children?: unknown }) => children ?? null,
  Image: (props: Shown) => {
    images.push(props);
    return null;
  },
}));

const { dataUri, SealedPicture, SETTLE_MS, STALL_MS } = await import("./SealedPicture");

const picture = (n: number): Picture => ({ jpeg: Uint8Array.from([0xff, 0xd8, n & 0xff, n >> 8]), width: 1280, height: 800, seq: n, doc: "d", at: n });
/** What the stage gives `Image` as the address of picture `n`. */
const uriOf = (n: number): string => dataUri(picture(n).jpeg);

let root: HookRoot;
let commits = 0;
let shown: boolean[] = [];

/** Commits what React has scheduled, passive effects included (its scheduler runs on timers, which the test holds). */
function settle(): void {
  root.flush();
  vi.advanceTimersByTime(1);
  root.flush();
}

/** The `Image` for picture `n` that was last drawn, and the phone saying it decoded it. */
function decoded(n: number): void {
  const mine = images.filter((each) => each.source.uri === uriOf(n));
  expect(mine.length).toBeGreaterThan(0);
  (mine[mine.length - 1] as Shown).onLoad();
  settle();
}
/** The phone saying it could not decode picture `n`. */
function broken(n: number): void {
  const mine = images.filter((each) => each.source.uri === uriOf(n));
  expect(mine.length).toBeGreaterThan(0);
  (mine[mine.length - 1] as Shown).onError?.();
  settle();
}
/** The pictures `Image` has been given since the start, in the order they were first given. */
const given = (): string[] => [...new Set(images.map((each) => each.source.uri))];

function mount(slot: PictureSlot | undefined, first: Picture) {
  root.render(
    createElement(
      Profiler,
      {
        id: "stage",
        onRender: () => {
          commits += 1;
        },
      },
      createElement(SealedPicture, { picture: first, ...(slot ? { slot } : {}), width: 300, height: 200, onShown: (on: boolean) => shown.push(on) }),
    ),
  );
  settle();
}

beforeEach(() => {
  images.length = 0;
  commits = 0;
  shown = [];
  root = hookRoot();
  vi.useFakeTimers();
});

afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("a stage fed from the view's newest picture", () => {
  it("decodes the first picture alone while a flood comes, and draws nothing for the ones nobody had time to show", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    const before = commits;
    for (let n = 2; n <= 300; n++) {
      slot.put(picture(n));
    }
    settle();
    // 299 pictures came while the first decoded: not one was drawn or laid out for, and not one more `Image` was made
    expect(commits).toBe(before);
    expect(given()).toEqual([uriOf(1)]);
  });

  it("takes the newest picture, not the next, once the one decoding is drawn, and so on at the phone's pace", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    for (let n = 2; n <= 50; n++) {
      slot.put(picture(n));
    }
    decoded(1);
    expect(shown.at(-1)).toBe(true);
    expect(given()).toEqual([uriOf(1), uriOf(50)]);
    for (let n = 51; n <= 90; n++) {
      slot.put(picture(n));
    }
    decoded(50);
    expect(given()).toEqual([uriOf(1), uriOf(50), uriOf(90)]);
    // a few draws for each one drawn, however many pictures came
    expect(commits).toBeLessThan(12);
  });

  it("draws a picture that comes on an idle stage at once, and one render for it", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    decoded(1);
    const before = commits;
    slot.put(picture(2));
    settle();
    expect(given()).toEqual([uriOf(1), uriOf(2)]);
    expect(commits - before).toBeLessThanOrEqual(2);
  });

  it("moves on when the phone never says a picture decoded", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    slot.put(picture(2));
    vi.advanceTimersByTime(SETTLE_MS + 10);
    settle();
    expect(shown.at(-1)).toBe(true);
    expect(given()).toEqual([uriOf(1), uriOf(2)]);
  });
});

describe("a stage given each picture as it changes (no slot)", () => {
  it("keeps one decoding and the newest behind it, however many are given", () => {
    mount(undefined, picture(1));
    for (let n = 2; n <= 40; n++) {
      mount(undefined, picture(n));
    }
    expect(given()).toEqual([uriOf(1)]);
    decoded(1);
    expect(given()).toEqual([uriOf(1), uriOf(40)]);
  });
});

describe("a stage that heals itself", () => {
  it("draws each picture whole the moment it loads: no fade, which on a changing page left only a dark stage", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    slot.put(picture(2));
    decoded(1);
    expect(images.length).toBeGreaterThan(0);
    expect(images.every((each) => each.fadeDuration === 0)).toBe(true);
  });

  it("goes on drawing newer pictures when the phone never says one loaded (a lost word)", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    // not one load is ever told, and pictures keep coming: each is waited for at most SETTLE_MS, and the stage reaches the newest
    for (let n = 2; n <= 6; n++) {
      slot.put(picture(n));
      vi.advanceTimersByTime(SETTLE_MS + 10);
      settle();
    }
    expect(shown.at(-1)).toBe(true);
    expect(given().at(-1)).toBe(uriOf(6));
  });

  it("keeps what is on screen when the phone could not decode a picture, and moves on to the next", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    decoded(1);
    slot.put(picture(2));
    settle();
    slot.put(picture(3));
    const since = shown.length;
    broken(2);
    // 2 is gone and 3 decodes over 1, which never left the screen
    expect(images.at(-1)?.source.uri).toBe(uriOf(3));
    expect(shown.slice(since).includes(false)).toBe(false);
    decoded(3);
    expect(given()).toEqual([uriOf(1), uriOf(2), uriOf(3)]);
    expect(shown.at(-1)).toBe(true);
  });

  it("drops the last view's pictures when a new view begins mid-decode, and draws the new view's", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    decoded(1);
    slot.put(picture(2));
    settle();
    // picture 2 is still decoding when the view ends and the next view's first picture comes
    const before = images.length;
    slot.clear();
    slot.put(picture(500));
    settle();
    decoded(500);
    // only the new view's picture is on the stage now: nothing of the old view is drawn under or over it
    const after = images.slice(before).map((each) => each.source.uri);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((uri) => uri === uriOf(500))).toBe(true);
    expect(shown.at(-1)).toBe(true);
  });

  it("does not draw again a picture that is the same as the one on screen (an address that may never say it loaded again)", () => {
    const slot = new PictureSlot();
    slot.put(picture(1));
    mount(slot, picture(1));
    decoded(1);
    // the page sent the same bytes again, as a new picture
    slot.put({ ...picture(1), seq: 2, at: 2 });
    settle();
    expect(given()).toEqual([uriOf(1)]);
    // and the stage is not left waiting on it: the next real change is drawn at once
    slot.put(picture(3));
    settle();
    expect(given()).toEqual([uriOf(1), uriOf(3)]);
  });

  it("begins again from the newest picture when nothing has been drawn for a while though newer ones are there", () => {
    // a slot whose word of a new picture never reaches the stage: whatever leaves a stage waiting, it heals
    class Deaf extends PictureSlot {
      override subscribe(): () => void {
        return () => undefined;
      }
    }
    const slot = new Deaf();
    slot.put(picture(1));
    mount(slot, picture(1));
    decoded(1);
    slot.put(picture(2));
    slot.put(picture(3));
    settle();
    expect(given()).toEqual([uriOf(1)]);
    vi.advanceTimersByTime(STALL_MS + 10);
    settle();
    expect(given()).toEqual([uriOf(1), uriOf(3)]);
    decoded(3);
    expect(shown.at(-1)).toBe(true);
  });
});
