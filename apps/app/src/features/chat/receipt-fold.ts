// The word under your message (./message-words.ts) goes when Sylo answers. Its line is ~19 pt of the thread's end, so removing it in one commit cut the whole thread down
// by that much in one frame as the reply arrived (the end fell and the offset clamped). It folds away over `duration.quick` instead (./ReceiptLine.tsx): this is its state, pure.

export type ReceiptFold = {
  /** The last word that stood there: what the line shows while it folds. */
  readonly word: string | undefined;
  /** The word is gone and its line is folding (or folded). */
  readonly folding: boolean;
};

export const receiptStart = (word: string | undefined): ReceiptFold => ({ word, folding: false });

/** The next state for the word the row now says: a word shows (and unfolds), none folds the line that held one, none with nothing held stays empty. */
export function receiptStep(prev: ReceiptFold, word: string | undefined): ReceiptFold {
  if (word !== undefined) return prev.word === word && !prev.folding ? prev : { word, folding: false };
  if (prev.word === undefined) return prev;
  return prev.folding ? prev : { word: prev.word, folding: true };
}

/** Whether the line is drawn at all: while it holds a word, folding or not. */
export const receiptShown = (s: ReceiptFold): boolean => s.word !== undefined;
