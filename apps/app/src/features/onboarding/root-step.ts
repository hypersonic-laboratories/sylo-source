// Pure, no imports: node tests load it by relative path, with a stand-in router.
/**
 * Signing in is behind the person once it is confirmed: the step it goes on to (the intro for someone new, wherever the walk lands for
 * anyone else) becomes the walk's root, with nothing under it. Back there is the app's root: Android puts the app in the background, and
 * the web's history doesn't step back into the number, the address or its code. A sign-out still lands on signing in (signedOutRoute).
 *
 *   goOnAsRoot("/arrival", router);
 */
export interface StackRouter {
  canDismiss(): boolean;
  dismissAll(): void;
  replace(href: string): void;
}

export function goOnAsRoot(to: string, nav: StackRouter): void {
  // the steps pushed before it (the sample-data number under its code) go first, then the one left takes the next step's place
  if (nav.canDismiss()) nav.dismissAll();
  nav.replace(to);
}
