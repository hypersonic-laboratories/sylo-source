/** What a row of a chat with a person can do, and what a bubble needs of the screen it is in. One value per chat, so a new message draws no row through it. */
import { createContext, use } from "react";

import type { WordsRow } from "@/core/chats/face";

export interface PersonThread {
  /** The person's name, as their contact has it. */
  readonly name: string | undefined;
  readonly mayWrite: boolean;
  answer(row: WordsRow): void;
  retry(key: string): void;
  /** Goes to the message another one answers. */
  goTo(key: string): void;
}

export const PersonThreadScope = createContext<PersonThread | undefined>(undefined);

export function usePersonThread(): PersonThread {
  const thread = use(PersonThreadScope);
  if (thread === undefined) throw new Error("A chat's row was drawn outside its chat");
  return thread;
}
