/**
 * Where the hero's slot is, as the hero glides to it. The slot follows a spacer that takes the room the words and the button leave
 * (flex 1), so on a short window the spacer is short and the slot moves up. A web view reports a box's size when it changes and
 * never its position, so the slot's own layout event is not heard when only the window's height changes: the spacer's is, since
 * its height is what changed. The slot's centre is the spacer's bottom edge plus half the hero.
 */
export function slotCentre(spacer: { readonly y: number; readonly height: number }, hero: number): number {
  return spacer.y + spacer.height + hero / 2;
}
