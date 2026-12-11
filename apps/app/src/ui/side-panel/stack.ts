/**
 * Which panel is on show, as pure functions the store and the tests share. Panels register as they mount (a route's detail, the live browser, the
 * reader), the newest in front.
 *
 * Opening one over another swaps it, except over the live browser: that waits behind the new one, still live, and is back when the new one closes.
 * What is swapped out is `dropped`: it stays mounted under the newest (a route cannot be taken out from under another), draws nothing, and closes
 * itself the moment it is the newest again.
 */

export type PanelKind = "browser" | "detail";

/**
 * `away`: the panel is mounted but its screen is not on show (a tab left behind stays mounted, only invisible). It counts for nothing while away:
 * no room, no front place, no Escape, and a panel that opens meanwhile does not drop it. It comes back to the front when its screen does.
 */
export type PanelEntry = {
  readonly id: string;
  readonly kind: PanelKind;
  readonly dropped: boolean;
  readonly expanded: boolean;
  readonly away?: boolean;
};

/** The panels that count: those on a screen that is on show. */
function counted(stack: readonly PanelEntry[]): PanelEntry[] {
  return stack.filter((e) => e.away !== true);
}

/**
 * `quiet`: a panel that only shows what is left of something (a browser that has closed) and takes the front from nothing: with a panel open it
 * goes in under it, already dropped, and is gone when that one closes. With none open it shows as any panel does.
 */
export function registerPanel(
  stack: readonly PanelEntry[],
  entry: Pick<PanelEntry, "id" | "kind"> & { expanded?: boolean; away?: boolean; quiet?: boolean },
): PanelEntry[] {
  const rest = stack.filter((e) => e.id !== entry.id);
  if (entry.quiet === true && entry.away !== true && counted(rest).length > 0) {
    return [{ id: entry.id, kind: entry.kind, dropped: true, expanded: false }, ...rest];
  }
  // one that mounts on a screen not on show swaps nothing out
  const last = entry.away === true ? undefined : counted(rest).at(-1);
  const covered = rest.map((e) => (e === last && e.kind !== "browser" ? { ...e, dropped: true } : e));
  return [...covered, { id: entry.id, kind: entry.kind, dropped: false, expanded: entry.expanded ?? false, ...(entry.away === true && { away: true }) }];
}

/** Its screen left the front (away) or came back: back, the panel is opened again in front, as if it had just opened. */
export function setAway(stack: readonly PanelEntry[], id: string, away: boolean): PanelEntry[] {
  const entry = stack.find((e) => e.id === id);
  if (entry === undefined || (entry.away === true) === away) return [...stack];
  if (away) return stack.map((e) => (e.id === id ? { ...e, away: true } : e));
  return registerPanel(stack, { id, kind: entry.kind, expanded: entry.expanded });
}

export function unregisterPanel(stack: readonly PanelEntry[], id: string): PanelEntry[] {
  return stack.filter((e) => e.id !== id);
}

export function setExpanded(stack: readonly PanelEntry[], id: string, expanded: boolean): PanelEntry[] {
  return stack.map((e) => (e.id === id ? { ...e, expanded } : e));
}

/** The panel in front, or undefined when none is open. */
export function frontPanel(stack: readonly PanelEntry[]): PanelEntry | undefined {
  return counted(stack).at(-1);
}

/** What `id` does now: show itself, wait hidden behind the front one, or (dropped, and in front again) close. */
export function panelStanding(stack: readonly PanelEntry[], id: string): "show" | "wait" | "close" {
  const front = frontPanel(stack);
  if (front?.id !== id) return "wait";
  return front.dropped ? "close" : "show";
}

/** The width the page gives up to the panel: its own while one shows beside the page, nothing while it is expanded over the page or none shows. */
export function roomFor(stack: readonly PanelEntry[], width: number): number {
  const front = frontPanel(stack);
  return front === undefined || front.dropped || front.expanded ? 0 : width;
}
