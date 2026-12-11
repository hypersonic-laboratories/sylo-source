/**
 * Where a locked sticker's button goes, as data so it is tested without a screen (./go.test.ts): a page in the app, or Chat with some words
 * in the composer (never sent: the person finishes them). The sheet closes first, then follows this.
 */
import type { Href } from "expo-router";

import { emailStarter, type GoId, routineStarter } from "../../core/stickers/words";

export type GoTarget =
  /** A page that is a tab's own, or a stack of its own: the sheet's panel lets go first (features/sylo/parts `leaveTo`). */
  | { readonly kind: "leave"; readonly href: Href }
  /** A page pushed over the app. */
  | { readonly kind: "push"; readonly href: Href }
  /** Chat, with these words in the composer. */
  | { readonly kind: "chat"; readonly text: string };

/** The target of each button. */
export const GO_TARGETS: Readonly<Record<GoId, GoTarget>> = Object.freeze({
  connect: { kind: "push", href: "/settings/connectors" as Href },
  import: { kind: "leave", href: "/mepedia/import" as Href },
  keeping: { kind: "leave", href: "/mepedia/memory" as Href },
  words: { kind: "push", href: "/settings/recovery-words" as Href },
  mac: { kind: "push", href: "/settings/computer" as Href },
  feed: { kind: "leave", href: "/feed" as Href },
  // Getters: the words are read when the button is pressed, in the language then chosen.
  routine: {
    kind: "chat",
    get text() {
      return routineStarter();
    },
  },
  email: {
    kind: "chat",
    get text() {
      return emailStarter();
    },
  },
});
