// What closing out a link does, in the order that matters: the stored link is removed before any tab is closed, so a tab that is slow to go (a page holding
// it behind a dialog) cannot keep a link the person ended.
export async function closeOut(forget: boolean, store: { remove(keys: string[]): Promise<void> }, tabs: { endAll(): Promise<void> }): Promise<void> {
  if (forget) {
    await store.remove(["link", "linkSeen"]);
  }
  await tabs.endAll();
}
