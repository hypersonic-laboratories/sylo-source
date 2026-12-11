/** The acts on an idea, one list for every surface that offers them. Pure, no React. */
import { t } from "@lingui/core/macro";

/**
 * The acts on an idea, in the one order every surface offers them (the row's actions for a screen reader, the press-and-hold menu): Let's do it, then the
 * thumb up (More like this) before the thumb down (Not interested, which takes the idea off the list for good).
 */
export const IDEA_ACTS = [
  {
    name: "letsdo",
    get label() {
      return t`Let's do it`;
    },
  },
  {
    name: "like",
    get label() {
      return t`More like this`;
    },
  },
  {
    name: "dismiss",
    get label() {
      return t`Not interested`;
    },
  },
] as const;
export type IdeaAct = (typeof IDEA_ACTS)[number]["name"];
