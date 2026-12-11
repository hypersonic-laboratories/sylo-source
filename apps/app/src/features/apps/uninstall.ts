/** A pod app's removal is done once the registry took it (`bundle_remove`); its record entry goes too only when it has one, so an app never placed is not a failure. */
export function podRemoved(gone: boolean, hasEntry: boolean, removeEntry: () => boolean): boolean {
  return gone && (!hasEntry || removeEntry());
}
