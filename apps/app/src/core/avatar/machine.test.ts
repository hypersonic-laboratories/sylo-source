import { presenceStates } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { type AvatarModel, clipEnded, clipFor, FADE_MS, initialAvatar, MIN_DWELL_MS, nextChangeAt, setTarget, settle, wave } from "./machine.ts";

const T0 = 1_000_000;

describe("clipFor", () => {
  it("gives every presence state a clip, and shows offline as sleeping", () => {
    expect(Object.fromEntries(presenceStates.map((state) => [state, clipFor(state)]))).toEqual({
      "needs-you": "needs-you",
      thinking: "working",
      making: "making",
      working: "working",
      sleeping: "sleeping",
      idle: "idle",
    });
    expect(clipFor("offline")).toBe("sleeping");
  });
});

describe("the avatar", () => {
  it("cross-fades to a new clip once the shown one has had its moment, then drops the old layer", () => {
    let model: AvatarModel = initialAvatar("idle", T0);
    model = setTarget(model, "working", T0 + MIN_DWELL_MS);
    expect(model).toMatchObject({ shown: "working", previous: "idle", since: T0 + MIN_DWELL_MS, fadeUntil: T0 + MIN_DWELL_MS + FADE_MS });
    expect(nextChangeAt(model)).toBe(T0 + MIN_DWELL_MS + FADE_MS);
    model = settle(model, T0 + MIN_DWELL_MS + FADE_MS);
    expect(model.previous).toBeUndefined();
    expect(nextChangeAt(model)).toBeUndefined();
  });

  it("holds a clip through a quick change, and doesn't switch at all if the mood comes back", () => {
    let model = initialAvatar("idle", T0);
    model = setTarget(model, "working", T0 + 100);
    expect(model.shown).toBe("idle");
    expect(nextChangeAt(model)).toBe(T0 + MIN_DWELL_MS);
    model = setTarget(model, "idle", T0 + 200);
    expect(settle(model, T0 + MIN_DWELL_MS)).toMatchObject({ shown: "idle", previous: undefined });
  });

  it("uncurls through the waking clip when it leaves sleep, then goes where the mood is by then", () => {
    let model = initialAvatar("sleeping", T0);
    model = setTarget(model, "idle", T0 + MIN_DWELL_MS);
    expect(model).toMatchObject({ shown: "waking", previous: "sleeping", target: "idle" });
    model = setTarget(model, "working", T0 + MIN_DWELL_MS * 3);
    expect(model.shown).toBe("waking");
    expect(nextChangeAt(settle(model, T0 + MIN_DWELL_MS * 3))).toBeUndefined();
    model = clipEnded(model, "waking", T0 + MIN_DWELL_MS * 4);
    expect(model).toMatchObject({ shown: "working", previous: "waking" });
  });

  it("curls back up if the mood goes back to sleep while it wakes", () => {
    let model = setTarget(initialAvatar("sleeping", T0), "idle", T0 + MIN_DWELL_MS);
    model = setTarget(model, "sleeping", T0 + MIN_DWELL_MS + 10);
    expect(clipEnded(model, "waking", T0 + MIN_DWELL_MS * 2).shown).toBe("sleeping");
  });

  it("waves once over whatever it shows", () => {
    let model = wave(initialAvatar("idle", T0));
    expect(model.overlay).toBe("wave");
    model = setTarget(model, "working", T0 + MIN_DWELL_MS);
    expect(model).toMatchObject({ shown: "working", overlay: "wave" });
    model = clipEnded(model, "wave", T0 + MIN_DWELL_MS + 1);
    expect(model.overlay).toBeUndefined();
    expect(model.shown).toBe("working");
  });

  it("ignores the end of a clip it no longer shows", () => {
    const model = initialAvatar("idle", T0);
    expect(clipEnded(model, "waking", T0 + 1)).toBe(model);
  });
});
