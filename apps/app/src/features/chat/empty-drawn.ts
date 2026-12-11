/**
 * Whether the empty chat ("What can I take off your plate?") was what was on screen when rows arrive. Transcript keeps whatever the screen
 * passes as `empty` over the list for the moments the list lays out (./emptyLeaving.tsx), so a chat that was still loading its history, with a
 * long one arriving in one draw, must not turn into the empty chat for that hold.
 */
export function emptyDrawnAfter(was: boolean, rows: number, side: boolean, synced: boolean): boolean {
  return rows === 0 && !side ? synced : was;
}
