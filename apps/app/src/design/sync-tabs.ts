/**
 * The web's other tabs and windows of the app share the device's storage, and a choice made in one (Mode, the background, the highlight, the panels)
 * reaches the others as it is made (./sync-tabs.web.ts). A phone has one app: nothing to follow.
 */
export function followOtherTabs(): () => void {
  return () => undefined;
}
