/**
 * What VoiceOver and TalkBack may reach under the drawer (./SideDrawer.tsx): the sidebar while it is open, the app while it is put away, and
 * neither while the search is open over both. iOS keeps VoiceOver inside the search by its `accessibilityViewIsModal`; Android has nothing like
 * it, so TalkBack swiped on out of the search into the chat and the sidebar under it unless they are hidden.
 */
export function readerHides(drawerOpen: boolean, searching: boolean): { readonly sidebar: boolean; readonly app: boolean } {
  return { sidebar: searching || !drawerOpen, app: searching || drawerOpen };
}
