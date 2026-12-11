/** The web's Back to a step that isn't under this one (./back-to.ts): its stack draws no transitions, so a plain replace, with no mark in the address. */
import { type Href, router } from "expo-router";

export { BACK_MARK, openedByBack } from "./back-mark";

export function backTo(href: string): void {
  router.replace(href as Href);
}
