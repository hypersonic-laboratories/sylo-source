/** A contact to write to, and whether they can get messages: asked for each row as it is drawn. One who can't says so, dimmed, and takes no press. */
import type { Chats } from "@/core/chats/face";
import { useReach } from "@/core/chats/use-chats";
import { useLanguageUpdates } from "@/i18n/updates";
import type { PersonFace } from "./chat-people";
import { notYetWords } from "./chat-words";
import { ContactRow } from "./ListRows";

export function ReachedRow({
  chats,
  person,
  onOpen,
  isInSheet = false,
}: {
  chats: Chats;
  person: PersonFace;
  onOpen: (account: string) => void;
  isInSheet?: boolean;
}) {
  useLanguageUpdates();
  const isNotYet = useReach(chats, person.account) === "not_yet";
  return <ContactRow person={person} line={isNotYet ? notYetWords(person.name) : undefined} onOpen={isNotYet ? undefined : onOpen} isInSheet={isInSheet} />;
}
