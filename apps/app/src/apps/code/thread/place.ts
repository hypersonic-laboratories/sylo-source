/**
 * Where each session was left, so coming back to it finds the row the reader was looking at. Only a reader who is up the thread has a place (the list says so,
 * `onPlace`); one at the foot has none, and the session opens at its end. Kept in memory for as long as the app runs, per session, and bounded.
 */
const KEEP_PLACES = 40;
const places = new Map<string, string>();

/** The row at the top of the view when `session` was last left up the thread, or undefined. */
export const placeOf = (session: string): string | undefined => places.get(session);

/** `row` is the row at the top of the view; null is the foot of the thread (no place). */
export function keepPlace(session: string, row: string | null): void {
  if (row === null) {
    places.delete(session);
    return;
  }
  places.delete(session);
  places.set(session, row);
  for (const old of [...places.keys()]) {
    if (places.size <= KEEP_PLACES) break;
    places.delete(old);
  }
}

/** The row to open the list at: the kept one, once the list holds it (a row not read yet is waited for, never guessed). */
export function openAt(session: string, rows: readonly { readonly id: string }[]): string | undefined {
  const row = places.get(session);
  return row !== undefined && rows.some((r) => r.id === row) ? row : undefined;
}

export function forgetPlaces(): void {
  places.clear();
}
