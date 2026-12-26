import type { ChatRow } from "@/core/chats/face";

/**
 * The newest message of theirs on the screen, or undefined when that is no news since `said`: a list scrolled back up never says less was read. The
 * person's own rows aren't told: reading is of what others wrote.
 */
export function newestSeen(rows: readonly ChatRow[], visible: readonly string[], said: string | undefined): string | undefined {
  const onScreen = new Set(visible);
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at] as ChatRow;
    if (row.key === said) return undefined;
    if (!row.mine && row.is !== "missing" && row.is !== "differs" && onScreen.has(row.key)) return row.key;
  }
  return undefined;
}
