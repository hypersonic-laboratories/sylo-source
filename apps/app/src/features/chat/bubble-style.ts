/**
 * The chat bubble's numbers, written once. The chat rows (./Messages) and every other place that shows words said (./PlainBubble, the task's thread)
 * draw their bubbles from these, so a padding, a corner, a colour or a cap changes for all of them together. Nothing here is a copy: a bubble that
 * wants a different number does not belong to the chat's family.
 */
import type { DimensionValue, ViewStyle } from "react-native";
import { type Colors, radius } from "@/design/tokens";
import { typeScale } from "@/design/typography";

export type BubbleSide = "me" | "them";

/** How wide a side's bubble may grow, of its column: yours 84%, Sylo's 88%. */
export const BUBBLE_CAP = { me: "84%", them: "88%" } as const;

/** The face both sides share: 14 pt across, a one-line bubble 40 pt tall, 20 pt corners drawn continuously. */
const face = {
  paddingHorizontal: 14,
  paddingVertical: (40 - typeScale.body.lineHeight) / 2,
  borderRadius: radius.bubble,
  borderCurve: "continuous",
} as const satisfies ViewStyle;

/** How far a bubble's words sit in from its top and bottom edges (pt). */
export const BUBBLE_PAD_V = face.paddingVertical;

/**
 * The web's ⋯ button (pt), and where it stands: beside the bubble on its outer side (yours on the left, Sylo's on the right), level with the first line,
 * MORE_GAP clear of it. It is never over the bubble or the next one, however close together they stand.
 */
export const MORE_SIZE = 30;
export const MORE_GAP = 4;
export const MORE_TOP = (40 - MORE_SIZE) / 2;
/** Room the ⋯ takes beside a bubble: its box and the gap to the bubble. */
export const MORE_ROOM = MORE_SIZE + MORE_GAP;

/** How far a bubble's words sit in from its side edges (pt): what's drawn inside it (a reply's code, its table) takes corners concentric with it from this. */
export const BUBBLE_PAD = face.paddingHorizontal;

/** A bubble, its 6 pt tail corner pointing back at whoever said it: yours at the bottom right, Sylo's at the bottom left. */
export const bubbleFace = {
  me: { ...face, borderBottomEndRadius: radius.tag },
  them: { ...face, borderBottomStartRadius: radius.tag },
} as const satisfies Record<BubbleSide, ViewStyle>;

/** A bubble with another of its speaker's right under it: the run's tail corner is the last bubble's alone. */
export const bubbleRound = {
  me: { borderBottomEndRadius: radius.bubble },
  them: { borderBottomStartRadius: radius.bubble },
} as const satisfies Record<BubbleSide, ViewStyle>;

/** The holder that keeps a side's bubble to its cap of the column. */
export const bubbleCap = {
  me: { maxWidth: BUBBLE_CAP.me },
  them: { maxWidth: BUBBLE_CAP.them },
} as const satisfies Record<BubbleSide, ViewStyle>;

/** Room (px) kept free beside a bubble on a computer for its row of actions on hover (./HoverActions.tsx: three buttons, clear of a reaction's chip). */
export const HOVER_ROOM = 96 + MORE_ROOM;

/**
 * The holder's cap where a row of actions shows beside the bubble on hover (the web with a mouse): the side's cap, but never so wide that they have no
 * room on the outer side, which is what a narrow window (the sidebar open beside the chat) did to a bubble at its cap. Elsewhere it is `bubbleCap` as is.
 */
export function bubbleCapFor(side: BubbleSide, actionsBeside: boolean): ViewStyle {
  return actionsBeside ? { maxWidth: `min(${BUBBLE_CAP[side]}, calc(100% - ${HOVER_ROOM}px))` as unknown as DimensionValue } : bubbleCap[side];
}

/** A bubble's fill: yours blue, Sylo's faint grey. */
export function bubbleFill(colors: Colors, side: BubbleSide): string {
  return side === "me" ? colors.bubble.meBg : colors.bubble.themBg;
}

/** The ink on your blue; Sylo's words keep the body's own. */
export function bubbleInk(colors: Colors): string {
  return colors.bubble.meText;
}
