import { layout } from "../../design/tokens";

/** The side margin every block of a Hub page keeps: the mockups' 44 in the wide frame, the app's shared page gutter (16, the same as Tasks and Feed) on a phone. One place, so no block picks its own. */
export const gutterFor = (wide: boolean): number => (wide ? 44 : layout.gutter.compact);
