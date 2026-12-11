import { describe, expect, it } from "vitest";

import { atFrom, contentFrom, NOT_READ, roomFrom } from "./card-row-read";

/** An event the way React Native hands it out and takes it back: its `nativeEvent` is gone once the handler has returned. */
function released<T>(nativeEvent: T) {
  const event = { nativeEvent: nativeEvent as T | null };
  return { event, release: () => (event.nativeEvent = null) };
}

describe("a card row reads its events while they are live", () => {
  it("keeps the scroll offset after the event is released", () => {
    const { event, release } = released({ contentOffset: { x: 211.4 } });
    const update = atFrom(event as never);
    release();
    expect(update(NOT_READ)).toEqual({ room: 0, content: 0, at: 211 });
  });

  it("keeps the row's width after the event is released", () => {
    const { event, release } = released({ layout: { width: 389.6 } });
    const update = roomFrom(event as never);
    release();
    expect(update(NOT_READ)).toEqual({ room: 390, content: 0, at: 0 });
  });

  it("changes only what moved, and returns the same state when nothing did", () => {
    const was = { room: 390, content: 1200, at: 40 };
    expect(atFrom({ nativeEvent: { contentOffset: { x: 40 } } })(was)).toBe(was);
    expect(roomFrom({ nativeEvent: { layout: { width: 390 } } })(was)).toBe(was);
    expect(contentFrom(1200.2)(was)).toBe(was);
    expect(contentFrom(1500)(was)).toEqual({ room: 390, content: 1500, at: 40 });
  });
});
