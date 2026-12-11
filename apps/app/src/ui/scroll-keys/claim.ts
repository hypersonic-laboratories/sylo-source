/**
 * Which lists take PageUp, PageDown and the D-pad's up and down on Android (modules/sylo-scroll-keys). A screen's list is named to the native side while that screen is in front and
 * released when it goes, so a list on another tab or under another screen never scrolls for a key. Lists are named in order, not one at a time: a task detail opens over the Remote
 * thread and both are "in front", so the detail's list takes the keys while it is there and the thread's takes them again when it closes. Pure so the rule is tested without a phone.
 */

/** The native module's one call; null on the web and iOS, and in a binary built before the module existed. */
export type ScrollKeysNative = { setTargets(tags: number[]): void } | null | undefined;

/** The lists named now, the one put in front first claimed last. Shared by every screen: one list of the app's lists, in the order they came in front. */
const claimed: number[] = [];

function publish(native: NonNullable<ScrollKeysNative>) {
  native.setTargets([...claimed].reverse());
}

/**
 * Names `tag` as a list that takes the scroll keys while `active`, in front of the ones named before it, and returns what releases it (undefined when nothing was claimed). Releasing
 * removes just this one: the list named before it takes the keys again, and what a screen that came in front since named stays.
 */
export function claimScrollKeys(native: ScrollKeysNative, tag: number | null, active: boolean): (() => void) | undefined {
  if (!native || tag == null || !active) return undefined;
  const was = claimed.indexOf(tag);
  if (was >= 0) claimed.splice(was, 1);
  claimed.push(tag);
  publish(native);
  return () => {
    const at = claimed.lastIndexOf(tag);
    if (at < 0) return;
    claimed.splice(at, 1);
    publish(native);
  };
}
