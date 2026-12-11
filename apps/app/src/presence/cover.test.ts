import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coverState } from "./cover";
import { COVER_GRACE_MS, usePresence } from "./store";

describe("coverState", () => {
  it("covers every awake state while a private field is in use", () => {
    expect(coverState("idle", "idle", true)).toBe("covering");
    expect(coverState("working", "working", true)).toBe("covering");
    expect(coverState("guard", "guard", true)).toBe("covering");
    expect(coverState("wave", "idle", true)).toBe("covering");
  });

  it("leaves the state alone when nothing is private, and asleep or away keeps its own pose", () => {
    expect(coverState("thinking", "working", false)).toBe("thinking");
    expect(coverState("sleeping", "sealed", true)).toBe("sleeping");
    expect(coverState("offline", "offline", true)).toBe("offline");
  });
});

describe("the cover in the store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    usePresence.getState().reset();
  });
  afterEach(() => vi.useRealTimers());

  it("counts every holder, and uncovers only after the last lets go and the grace has passed", () => {
    const a = usePresence.getState().coverEyes();
    const b = usePresence.getState().coverEyes();
    expect(usePresence.getState().covering).toBe(2);
    a();
    vi.advanceTimersByTime(COVER_GRACE_MS);
    expect(usePresence.getState().covering).toBe(1);
    b();
    expect(usePresence.getState().covering).toBe(1);
    vi.advanceTimersByTime(COVER_GRACE_MS);
    expect(usePresence.getState().covering).toBe(0);
  });

  it("lets go once, however often the release is called", () => {
    const a = usePresence.getState().coverEyes();
    usePresence.getState().coverEyes();
    a();
    a();
    vi.advanceTimersByTime(COVER_GRACE_MS * 2);
    expect(usePresence.getState().covering).toBe(1);
  });

  it("keeps the paws up when focus hops straight to the next private field", () => {
    const first = usePresence.getState().coverEyes();
    first();
    usePresence.getState().coverEyes();
    vi.advanceTimersByTime(COVER_GRACE_MS);
    expect(usePresence.getState().covering).toBe(1);
  });
});
