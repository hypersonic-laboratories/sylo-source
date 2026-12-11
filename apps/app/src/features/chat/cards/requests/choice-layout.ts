/**
 * How a choice chip's words lay out, as plain style objects (no React Native, so the render guard draws these very objects in a browser:
 * ./choice-layout.render.test.ts). One rule, from a measured failure on the web at 390 pt: a chip's words take no more room than the chip has, and wrap there.
 *
 * A flex child stays as wide as its words unless it may shrink, and the web (react-native-web) gives every View `flex-shrink: 0`, where Android's layout
 * hands a Text only the room its box has. So a label as long as a line, in a chip that centres its words, was one line wider than the chip, centred and cut at both
 * edges, unreadable, while Android wrapped it. Every box between the chip and its Text may shrink (`words`), and so may the Text (`label`).
 */
import { labelWidth, type OptionLayout, optionLayout } from "../../../../ui/optionLayout";

/** A chip's padding either side of its words, and above and below them. One set for every state: waiting, tapped, answered, seeded. */
export const CHIP_PAD = 16;
export const CHIP_PAD_Y = 10;
/** A multi chip's check ring sits nearer the start edge. */
export const CHIP_PAD_MULTI = 12;
/** The least a chip is tall (a press target). */
export const CHIP_MIN_HEIGHT = 44;
/** The check or ring in front of a chosen chip's words, and the space after it. */
export const CHIP_CHECK = 12;
export const CHIP_CHECK_GAP = 6;
/**
 * The room a single choice reserves for its check, in EVERY state: a chip's geometry never depends on whether it was chosen. The check's slot is part of the
 * chip's words (`chipSlots`), and of its width wherever that is worked out (`chipChrome`), so the chip measures, wraps and is as wide before a tap as after it.
 * The slot is always in front of the words, holding the check once chosen and the same check, unseen, while waiting, so the words never move when it arrives.
 * (A chip whose words are centred has the same slot behind them, so they stay centred in the chip.)
 */
export const CHIP_CHECK_SLOT = CHIP_CHECK + CHIP_CHECK_GAP;
/** A multi choice's check ring (its own box in every state) and the space after it. */
export const CHIP_TICK = 18;
export const CHIP_TICK_GAP = 2;

/** The check's size and the room around it grow with the text size (never below 1), so at a large text size it stays beside the words and never meets them. */
export function checkSize(fontScale = 1): number {
  return Math.round(CHIP_CHECK * Math.max(1, fontScale));
}
/**
 * The box a check or a ring sits in: one line of the label tall, the mark centred in it, so the mark is beside the label's first line (`choiceLayout.lead`). `line` is the
 * label's line height at the text size 1; a text size above 1 grows it with the text (React Native scales lineHeight with the font), below 1 the label is not shrunk.
 */
export function markBox(line: number, fontScale = 1) {
  return { height: line * Math.max(1, fontScale), justifyContent: "center", alignItems: "flex-start" } as const;
}
/** The slot for a single choice's check: the check and the space after it, at this text size. */
export function checkSlot(fontScale = 1): number {
  return Math.round(CHIP_CHECK_SLOT * Math.max(1, fontScale));
}

/**
 * The least width of the slots on either side of a single choice's words, the same in every state. The lead slot is always in front of the words and holds the
 * check: drawn once chosen, unseen (but laid out, so as wide as the check really is at this text size) before, so the words are in the same place waiting and chosen
 * and a check never meets the first letter. Words that start at the start edge have no slot behind them; centred words have one the same width, so they stay centred.
 */
export function chipSlots(align: ChoiceAlign, fontScale = 1): { lead: number; trail: number } {
  const slot = checkSlot(fontScale);
  return { lead: slot, trail: align === "start" ? 0 : slot };
}

/** What a chip's padding and marks take beside its words, whatever its state: the padding both sides, and a multi's ring or a single's check slots (the widest case: centred words have one behind them too). */
export function chipChrome(multi: boolean, fontScale = 1): number {
  return CHIP_PAD * 2 + (multi ? CHIP_TICK + CHIP_CHECK_GAP + CHIP_TICK_GAP : checkSlot(fontScale) * 2);
}

/**
 * Each option's own width, from its label and its detail, with the chip's chrome for its state-free kind (`chipChrome`): the same numbers before and after a tap,
 * so the group's shape (a line, a grid, a scroll) and every chip's wrap are too.
 */
export function chipWidths(
  options: readonly { readonly label: string; readonly detail?: string }[],
  multi: boolean,
  fontScale: number,
  sizes: { readonly label: number; readonly detail: number },
): number[] {
  const chrome = chipChrome(multi, fontScale);
  return options.map((o) =>
    Math.max(
      labelWidth(o.label, { size: sizes.label, scale: fontScale, chrome }),
      labelWidth(o.detail ?? "", { size: sizes.detail, scale: fontScale, chrome }),
    ),
  );
}

/** Where a chip's words sit in a chip wider than they are: centred, or from the start when any label in the question wraps. */
export type ChoiceAlign = "center" | "start";

/**
 * Where the words of every chip in a question sit. In a cell wider than a label's words they are centred, until any label in the question wraps in its
 * cell: then all of them start at the start edge, so a short one beside a long one is not centred while the long one is not. `widths` are each option's own
 * width (labelWidth), `cell` the width of a chip's cell, `fill` whether the chips fill their cells at all (a line of chips as wide as their words has nothing to
 * align). A guess of the width, so it leans to "wraps": starting a label that did not wrap is harmless, centring one beside a wrapped one is the bug.
 */
export function choiceAlign(widths: readonly number[], cell: number, fill: boolean): ChoiceAlign {
  return fill && widths.some((w) => w > cell * 0.85) ? "start" : "center";
}

/**
 * How a chip's words align among themselves: the lines of a label and of its detail, and the check's row, from the start edge with a start-aligned chip and
 * centred with a centred one. Only the Text and the check's row are aligned, never the box between them with `alignItems`: a box that does not stretch is as
 * wide as its longest unbreakable run, and a word with no space to break at then runs past the chip instead of wrapping by letter.
 */
export function rowAlign(align: ChoiceAlign) {
  return { justifyContent: align === "start" ? "flex-start" : "center" } as const;
}
export function textAlign(align: ChoiceAlign) {
  return { textAlign: align === "start" ? "left" : "center" } as const;
}

/**
 * The chip's corner radius. A full pill clips a label from about four lines, since its corner curve keeps growing with the chip's height, so the
 * radius is one fixed size, which makes a pill of a one-line chip (44 pt is 22 pt of radius) and a rounded rectangle of a tall one. It grows with the
 * text size so a large one-line chip stays a pill, and never past 36: a corner of that radius leaves the padding's corner point (12, 10) inside the curve,
 * so no glyph meets it at any height. (A point (p, q) in from the corner lies inside a corner of radius r while (r-p)² + (r-q)² <= r².)
 */
export function chipRadius(fontScale = 1): number {
  return Math.min(36, Math.max(22, Math.round(22 * fontScale)));
}

/**
 * The chip's box, the same in every state (nothing here knows whether the chip was tapped, answered or seeded answered): its padding, the room for the
 * words, and where they sit. A chosen chip adds a check in front of its words and takes the room it needs from the chip's width, never from its padding.
 */
export function chipBox(multi: boolean, align: ChoiceAlign) {
  return {
    minHeight: CHIP_MIN_HEIGHT,
    paddingTop: CHIP_PAD_Y,
    paddingBottom: CHIP_PAD_Y,
    paddingStart: multi ? CHIP_PAD_MULTI : CHIP_PAD,
    paddingEnd: CHIP_PAD,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: align === "start" ? "flex-start" : "center",
    gap: CHIP_CHECK_GAP,
  } as const;
}

/**
 * How a question's chips sit in the room (ui/optionLayout.ts), and the one thing a chip must never be: wider than its column. A guess of a label's width is only a
 * guess (the text size and the face decide the real one), so nothing here may depend on it being right: where the guess is wrong, a chip is clamped to its row
 * (`chipFit`) and its words wrap inside it, and a row that is fuller than guessed wraps onto another row (`choiceLine`).
 * A question never scrolls sideways, since an option past the edge cannot be picked by someone who does not know it is there: where no line and no even rows fit,
 * it is one chip to a row (overflow "stack").
 */
export const CHOICE_OVERFLOW = "stack";
export function choiceShape(widths: readonly number[], room: number, gap: number): OptionLayout {
  return optionLayout({ widths, room, gap, overflow: CHOICE_OVERFLOW });
}
/** Every box between a row and a chip's words: never wider than the row, and free to be narrower than its words (they wrap). */
export const chipFit = { maxWidth: "100%", minWidth: 0 } as const;

export const choiceLayout = {
  /** The chip's inner row: a check or a ring beside the words, centred in the chip. */
  row: { flexDirection: "row", alignItems: "center" },
  /**
   * The row of a label that may wrap, with its check or ring: the mark sits at the row's start edge, in a box one line of the label tall (`markBox`), so it is beside
   * the FIRST line of a label that wraps to three or more, never centred on the whole block. A one-line label is exactly one such line, so it is drawn where it was.
   */
  lead: { flexDirection: "row", alignItems: "flex-start" },
  /** A box that holds a chip's words, between the chip and its Text: it gives way to the chip's width. */
  words: { flexShrink: 1, minWidth: 0 },
  /**
   * The label or the detail itself: it wraps at the room its box has. A Text beside a check in a row is a flex child that stays as wide as its longest
   * unbreakable run unless it may shrink below that, so it takes `minWidth: 0` too: a word with no space to break at (a URL, a long compound) then wraps by letter
   * inside an answered chip as it does in a waiting one.
   */
  label: { flexShrink: 1, minWidth: 0 },
} as const;
