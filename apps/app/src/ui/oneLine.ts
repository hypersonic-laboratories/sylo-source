/**
 * Props for a short word that must stay whole on one line: "A lot" in the matters card's header and in its third step, and in every Segmented control (the fact sheet's "A little | Some | A lot"). Android sizes a
 * Text that hugs its words by one measure and draws it by another, and on some system fonts (a variable one, a different scale) the
 * drawn width runs a hair past the measured one: the last word then wraps to a second line the Text has no height for, and "A lot"
 * reads "A". One line that clips (never wraps, and never an ellipsis in the middle of a three-word step) cannot lose a word.
 */
export const ONE_LINE = { numberOfLines: 1, ellipsizeMode: "clip" } as const;
