/** Offered words in the composer: after a draft you were already writing, on a new line, never in its place. */
export function offeredDraft(current: string, offered: string): string {
  const mine = current.trim();
  return mine && mine !== offered.trim() ? `${mine}\n${offered}` : offered;
}
