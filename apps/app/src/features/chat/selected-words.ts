// The words selected in the message Select is on, for the Reply beside Done (./SelectingDone.tsx), and the page's own selection inside one bubble, for the
// Reply beside it on a computer (./HoverActions.tsx). The selection is the system's; whoever draws the words says how to read it.

let read: (() => string) | null = null;

/** Says how to read the words now selected; returns the way to take that back. */
export function offerSelected(words: () => string): () => void {
  read = words;
  return () => {
    if (read === words) read = null;
  };
}

/** The words selected in the message Select is on, or "" when none are. */
export const selectedWords = (): string => read?.() ?? "";

/**
 * The page's selection when it lies inside `node` (the web), else "". A triple click runs on to the start of whatever comes after the words, so what
 * reaches past the node is allowed when there are no words in it.
 */
export function selectionIn(node: unknown): string {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !(node instanceof Node)) return "";
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(node)) return "";
  const before = range.cloneRange();
  before.setEndBefore(node);
  const after = range.cloneRange();
  after.setStartAfter(node);
  return `${before}${after}`.trim() === "" ? String(selection).trim() : "";
}
