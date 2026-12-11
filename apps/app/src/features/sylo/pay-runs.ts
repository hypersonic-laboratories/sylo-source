/**
 * The runs that were in a payment request on this device. The last page of such a run can show what was typed into it (a card's number and code), so no
 * picture of its page is kept in memory once it is known to be one: not the closed view's still (taskStills.ts), not a tile's thumb (taskThumbs.ts). The
 * request's card (features/chat/browser/live/pays.ts) marks the run when it is first heard; nothing here is stored, and it is gone with the chat (`reset`).
 */
const payRuns = new Set<string>();

/** Whether the run was in a payment request. */
export function isPayRun(runId: string): boolean {
  return payRuns.has(runId);
}

/** Says the run is in a payment request; true the first time, when whatever picture is held of it is to go. */
export function markPayRun(runId: string): boolean {
  if (payRuns.has(runId)) return false;
  payRuns.add(runId);
  return true;
}

export function resetPayRuns(): void {
  payRuns.clear();
}
