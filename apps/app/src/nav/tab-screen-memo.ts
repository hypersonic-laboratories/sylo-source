/**
 * When a tab's screen is left alone (nav/TabScreens.tsx). A tab draws again when the screen its navigator built for it is a new element
 * (the route, the nested navigator's state or its options moved: a page pushed in the tab is exactly that), when its focus changes, and, while
 * it is in front, when its insets move. A hidden tab ignores new insets until it comes to the front.
 */
export type TabScreenInputs = {
  readonly screen: unknown;
  readonly name: string;
  readonly focused: boolean;
  readonly ready: boolean;
  readonly detach: boolean;
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
};

/** React.memo's `areEqual`: true when nothing the tab shows has changed. */
export function tabScreenUnchanged(a: TabScreenInputs, b: TabScreenInputs): boolean {
  return (
    a.screen === b.screen &&
    a.name === b.name &&
    a.focused === b.focused &&
    a.ready === b.ready &&
    a.detach === b.detach &&
    (!b.focused || (a.top === b.top && a.left === b.left && a.right === b.right && a.bottom === b.bottom))
  );
}
