/**
 * The clay pictures at the heads of the request cards, as every redesigned card carries one (the asks, the confirms, the phone cards): a sign-in the
 * keys, an authenticator code the shield, a code a site texted you the speech bubble, a sign-in link the inbox, a login to keep the padlock, and Sylo
 * waiting on you in its browser the browser. Kept apart from the cards so the tests that read their words in node never load an image.
 */
import type { ImageSource } from "expo-image";

export const REQUEST_ART = {
  login: require("@/assets/clay/keys.webp"),
  code: require("@/assets/clay/shield.webp"),
  texted: require("@/assets/clay/text.webp"),
  link: require("@/assets/clay/brief/inbox.webp"),
  keep: require("@/assets/clay/sealed.webp"),
  browser: require("@/assets/clay/browser.webp"),
} as const satisfies Record<string, ImageSource>;
