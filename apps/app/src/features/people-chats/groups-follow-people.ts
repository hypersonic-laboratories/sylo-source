/**
 * The person blocked or unblocked someone: their groups read whom they blocked again, so an invite from them goes and their messages fold at once, with no
 * restart (the chats spec, rules 41 and 51). Nothing where there are no groups.
 */
import type { Chats } from "@/core/chats/face";
import { useSession } from "@/session/session";

/** `chats`: the session's, where the caller holds them; read from the session otherwise. */
export function groupsFollowPeople(chats?: Pick<Chats, "groups">): void {
  const groups = (chats ?? useSession.getState().chats)?.groups;
  void groups?.refreshPeople().catch(() => undefined);
}
