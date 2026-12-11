/**
 * What a card row learns from the platform's layout and scroll events, as state updaters. The numbers are read from the event now, when the handler
 * runs, and never inside the updater: React may run an updater later, after the platform has released the event and its `nativeEvent` is null
 * (on Android that replaced the whole screen with "Something went wrong" on the first swipe). Reading first is the only safe order.
 */

/** What the row has seen of itself: how wide it is, how wide its cards are all together, how far it has scrolled. */
export type Read = { room: number; content: number; at: number };

export const NOT_READ: Read = { room: 0, content: 0, at: 0 };

/** The row's own width, from its layout event. */
export function roomFrom(e: { nativeEvent: { layout: { width: number } } }): (was: Read) => Read {
  const room = Math.round(e.nativeEvent.layout.width);
  return (was) => (was.room === room ? was : { ...was, room });
}

/** How far the row has scrolled, from its scroll event. */
export function atFrom(e: { nativeEvent: { contentOffset: { x: number } } }): (was: Read) => Read {
  const at = Math.round(e.nativeEvent.contentOffset.x);
  return (was) => (was.at === at ? was : { ...was, at });
}

/** How wide the cards are all together, from the content size the scroll view reports (a plain number, not an event). */
export function contentFrom(width: number): (was: Read) => Read {
  const content = Math.round(width);
  return (was) => (was.content === content ? was : { ...was, content });
}
