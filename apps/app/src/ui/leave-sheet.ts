import type { Href } from "expo-router";

/** A screen's own navigation, as React Navigation gives it to the screen (`useNavigation`). */
export type OwnNavigation = { canGoBack(): boolean; goBack(): void };

/**
 * The way back for a sheet that is a route: its own screen's navigation, not the router's. The router goes back on whichever navigator is in front: once the
 * sheet led to another tab (Answer in Chat), that was Chat's, and the sheet's route stayed up, faded to nothing, over the whole app, taking every touch
 * (staging build 11: "nothing works"). A screen's own `goBack` goes back on the sheet's own stack (or, when the sheet is first there, the stack above it), in front or not;
 * nothing is ever pushed over a sheet in its own stack, so that is the sheet's route.
 */
export function ownWay(navigation: OwnNavigation, replace: (href: Href) => void): { canGoBack(): boolean; back(): void; replace(href: Href): void } {
  return { canGoBack: () => navigation.canGoBack(), back: () => navigation.goBack(), replace };
}

/** The route's way out once the fade is done: back when there is a page to go back to, else `fallback`, else nowhere (the sheet would stay up, faded to nothing). */
export function leaveSheet(nav: { canGoBack(): boolean; back(): void; replace(href: Href): void }, fallback?: Href): "back" | "fallback" | "stayed" {
  if (nav.canGoBack()) {
    nav.back();
    return "back";
  }
  if (fallback) {
    nav.replace(fallback);
    return "fallback";
  }
  return "stayed";
}
