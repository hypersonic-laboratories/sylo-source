import { t } from "@lingui/core/macro";
/** What a session's menu offers (SessionMenu.tsx), apart from the screen so it is tested without one. */

export type SessionMenuKey = "rename" | "settings" | "tasks" | "move" | "archive" | "unarchive" | "delete";

/**
 * Rename always; Archive and Delete not while the session waits on the person: a question that is holding a program up is never put away or deleted from here
 * (./marks.ts `partition` keeps it in the list whatever was marked).
 */
export function sessionMenuKeys(input: {
  readonly needsYou: boolean;
  readonly archived?: boolean;
  /** The session has model choice to make, and Background tasks: the header's two circles were these before the name held its options. */
  readonly settings?: boolean;
  readonly tasks?: boolean;
  /** A session of the person's own that another program still runs, which can be moved here. */
  readonly move?: boolean;
}): readonly SessionMenuKey[] {
  const own: SessionMenuKey[] = [
    ...(input.settings ? (["settings"] as const) : []),
    ...(input.tasks ? (["tasks"] as const) : []),
    ...(input.move ? (["move"] as const) : []),
  ];
  if (input.needsYou) return ["rename", ...own];
  // a session that is put away offers the way back where Archive was
  return input.archived ? ["rename", ...own, "unarchive", "delete"] : ["rename", ...own, "archive", "delete"];
}

/** The words of the delete confirmation: one place, so the card says what the screen reader says. */
export function deleteWords(program: string, computer: string): { readonly title: string; readonly line: string } {
  return { title: t`Delete this session?`, line: `It leaves Code on all your devices. ${program} on ${computer} keeps its own copy.` };
}

/** The letter that picks a row while the menu is open on a fine pointer (the web, the desktop window); a row with none has no letter. */
export const SESSION_MENU_LETTER: Readonly<Partial<Record<SessionMenuKey, string>>> = { rename: "R", archive: "A", unarchive: "A", delete: "D" };

/** The row a key press picks, if any: the letter alone, never with a modifier (⌘R stays the window's). */
export function rowForKey(
  keys: readonly SessionMenuKey[],
  e: { readonly key: string; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean },
): SessionMenuKey | undefined {
  if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return undefined;
  const letter = e.key.toUpperCase();
  return keys.find((k) => SESSION_MENU_LETTER[k] === letter);
}
