// The chats panel is itself a modal dialog (`aria-modal`), so "is a modal open?" is true for the panel as soon as it is up. Its Escape handler asked that and
// stood down for it: the panel never closed on Escape. What stands Escape down is a modal OVER the panel (a side chat's menu, a
// dialog), never the panel itself.

/** Whether Escape closes the panel: no modal is open but the panel's own. `modals` is every modal now in the page, `own` the panel's. */
export function escapeClosesPanel(modals: Iterable<unknown>, own: unknown): boolean {
  for (const modal of modals) if (modal !== own) return false;
  return true;
}
