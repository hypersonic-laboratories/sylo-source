/** What a row of a group can do, and what a bubble needs of the screen it is in. One value per group, so a new message draws no row through it. */
import { createContext, use } from "react";

import type { MemberFace } from "./group-people";
import type { GroupWordsRow } from "./group-rows";

export interface GroupThread {
  readonly mayWrite: boolean;
  /** The person's own account, for "you" in what happened; empty before the group was read. */
  readonly me: string;
  /** Who wrote a message, as this group's screens show them. */
  faceOf(account: string): MemberFace;
  /** What the members a message mentions may be called after "@", for the highlight. */
  mentionNames(accounts: readonly string[]): readonly string[];
  answer(row: GroupWordsRow): void;
  /** Sends one of the person's own that didn't go again. */
  retry(key: string): void;
  /** Goes to the message another one answers. */
  goTo(key: string): void;
}

export const GroupThreadScope = createContext<GroupThread | undefined>(undefined);

export function useGroupThread(): GroupThread {
  const thread = use(GroupThreadScope);
  if (thread === undefined) throw new Error("A group's row was drawn outside its group");
  return thread;
}
