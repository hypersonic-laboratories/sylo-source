/**
 * How a task reads in the list and on its page: two voices, kept apart. The title is the bigger, heavier one; what is under it (a
 * description, a line of what Sylo found) is clearly the quieter: smaller, regular weight and the dimmer of the two greys.
 * The sizes are the type scale's own (design/typography.ts), the title's weight a step up so the pair stays a pair.
 */
import type { TextStyle } from "react-native";

import { typeScale } from "@/design";

type Voice = Pick<TextStyle, "fontSize" | "lineHeight" | "fontWeight">;
const voice = (t: { fontSize: number; lineHeight: number }, fontWeight: TextStyle["fontWeight"]): Voice => ({
  fontSize: t.fontSize,
  lineHeight: t.lineHeight,
  fontWeight,
});

/** A task's title in the list. */
export const TASK_TITLE: Voice = voice(typeScale.headline, "600");

/** What is under a task's title in the list: its description or Sylo's line. */
export const TASK_LINE: Voice = voice(typeScale.subheadline, "400");

/** The description on a task's own page: a step up from the list's line, still under the title's voice. */
export const TASK_DESCRIPTION: Voice = voice(typeScale.body, "400");
