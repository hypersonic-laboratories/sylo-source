// The bar over the thread that says the phone can't reach its Sylo. Pure, so the words and the timing are tested (connection-bar.test.ts).
// It reads the one link state (core/chat/link-state.ts): it is there while the state is away, and gone the moment the state is online.
import { t } from "@lingui/core/macro";
import type { LinkState } from "../../core/chat/link-state.ts";

/** How long the link must stay away before the bar shows: a blip the connection mends by itself says nothing. It clears at once. */
export const BAR_AFTER_MS = 1_200;

export interface BarWords {
  readonly line: string;
  /** Which glyph stands before it: the radio is gone (`offline`), or only your Sylo is (`unreachable`). */
  readonly glyph: "offline" | "unreachable";
}

/** What the bar says for a link state, or null when it has nothing to say. */
export function barWordsFor(state: LinkState): BarWords | null {
  switch (state) {
    case "offline":
      return { line: t`Offline. Messages send when you’re back.`, glyph: "offline" };
    case "unreachable":
      return { line: t`Can’t reach your Sylo. Trying again.`, glyph: "unreachable" };
    default:
      return null;
  }
}
