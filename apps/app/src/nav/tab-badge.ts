/**
 * What a tab's badge says and how it is spoken. Two tabs badge: Chat (a count of decisions waiting on you, or "" for a dot: a reply arrived
 * while you were elsewhere) and Tasks (a count of tasks in flight, never a dot). Pure, so the rule is tested as it is.
 */
import { t } from "@lingui/core/macro";

import type { TabSpec } from "./tab-table";

export type TabBadges = { readonly chat: string | null; readonly tasks: string | null };

/** The badge a tab shows: its own store's value, or nothing for a tab that never badges. */
export function badgeFor(kind: TabSpec["badge"], badges: TabBadges): string | null {
  return kind === null ? null : badges[kind];
}

/** A tab's spoken name with its badge: Chat counts what waits on you, Tasks what is in progress. */
export function spokenTab(a11yLabel: string, kind: TabSpec["badge"], badge: string | null): string {
  if (badge === null || kind === null) return a11yLabel;
  if (badge === "") return t`${a11yLabel}, new reply`;
  return kind === "tasks" ? t`${a11yLabel}, ${badge} in progress` : t`${a11yLabel}, ${badge} waiting on you`;
}
