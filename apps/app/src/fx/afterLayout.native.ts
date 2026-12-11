/**
 * A read of the layout, native: layout is synchronous on the New Architecture, so a commit's read is made in the commit itself, as it always was.
 * The web waits for the browser's own layout (./afterLayout.web.ts).
 */
export function afterLayout(_node: unknown, read: () => void): () => void {
  read();
  return () => undefined;
}
