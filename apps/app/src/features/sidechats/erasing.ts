// Deleting a live side chat erases it from your Sylo (client protocol, rules 61 to 65). This device keeps the chats it asked to erase until
// the erasure comes, so the list leaves them out meanwhile, and asks again after the app restarts. Apart from the store so it's tested
// without a screen.

/** What the conversation says about erasing: what this connection asked for and is waiting on, and what was erased on any device. */
export type Erasing = { readonly erasing: readonly string[]; readonly erased: readonly string[] };

/**
 * Given the chats this device kept asking to erase (`pending`), what's done: those still waiting (`left`), the ones to ask again because this
 * connection isn't asking yet (`reask`), and every chat the list leaves out (`hidden`).
 */
export function settleErasing(pending: readonly string[], now: Erasing) {
  const erased = new Set(now.erased);
  const left = pending.filter((id) => !erased.has(id));
  const reask = left.filter((id) => !now.erasing.includes(id));
  const hidden = new Set([...left, ...now.erasing, ...now.erased]);
  return { left, reask, hidden };
}
