/**
 * The web's catalogs (./catalogs.ts is the phones'): English comes with the app, the language every screen can fall back to; Korean and Spanish are each a
 * chunk of their own, fetched when first shown (the page hints the one a person last chose: src/boot/language.ts), so English readers never download them.
 */
import type { Messages } from "@lingui/core";

import { messages as en } from "./catalog-en";
import type { Locale } from "./locales";

/** The messages a chunk brought; a chunk without them (a gone chunk answered with the page's HTML by a newer deploy) is a failed download. */
function messagesOf(chunk: { messages?: Messages } | undefined): Messages {
  const messages = chunk?.messages;
  if (messages === undefined || messages === null || typeof messages !== "object" || Object.keys(messages).length === 0) {
    throw new Error("i18n: the language's catalog chunk came without its messages");
  }
  return messages;
}

/** `locale`'s catalog: English at once, Korean and Spanish once their chunk is in. */
export function catalogOf(locale: Locale): Messages | Promise<Messages> {
  if (locale === "ko") {
    return import("./catalog-ko").then(messagesOf);
  }
  if (locale === "es") {
    return import("./catalog-es").then(messagesOf);
  }
  return en;
}
