import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";

/** The rows of a side chat's ⋯ menu, top to bottom. Search leads, only in the chat's own header (its search circle moved in here). */
export type ThreadMenuKey = "search" | "rename" | "pin" | "archive" | "unarchive" | "delete";

export function threadMenuKeys({ archived, search }: { archived: boolean; search: boolean }): ThreadMenuKey[] {
  return [...(search ? (["search"] as const) : []), "rename", "pin", archived ? "unarchive" : "archive", "delete"];
}

/** The rows of a held row of another list (Remote's session): only the acts it was given, Archive or, in the archive, Unarchive. */
export function actMenuKeys({ archived, acts }: { archived: boolean; acts: { archive?: unknown; unarchive?: unknown; pin?: unknown } }): ThreadMenuKey[] {
  const key: ThreadMenuKey = archived ? "unarchive" : "archive";
  // Pin (or Unpin) first where the list pins its rows (Code's sidebar), never in the archive
  const pin: ThreadMenuKey[] = acts.pin !== undefined && !archived ? ["pin"] : [];
  return [...pin, ...(acts[key as "archive" | "unarchive"] === undefined ? [] : [key])];
}

/** "Oct 8, 2026 at 3:57 AM" */
export function startedAt(ms: number): string {
  const d = new Date(ms);
  const day = i18n.date(d, { month: "short", day: "numeric", year: "numeric" });
  const time = i18n.date(d, { hour: "numeric", minute: "2-digit" });
  return t`${day} at ${time}`;
}

/** The menu's first line, when the chat began, or none while that isn't known (a chat with no messages read yet holds 0, which is no time). */
export function startedLine(createdAt: number): string | null {
  return createdAt > 0 ? startedAt(createdAt) : null;
}
