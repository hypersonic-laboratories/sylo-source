// A block or an unblock told to the person's Sylo in the same step as the backend's write (client protocol, rule 1113; the people spec,
// rules 1 and 45): once the backend stored it, this device sends `contacts_set` on `blocked`, so the block holds in the Sylo from that
// second and the Sylo drops what it holds from that account unopened (rule 40). The backend's list is the person's list: the act's answer is
// the backend's, and the frame is never awaited by it. Where the Sylo can't be told now (no connection that speaks `contacts`, a computer
// asleep, an answer that didn't come) nothing is retried here: the Sylo reads the whole blocked list from the backend at each activation,
// and again once 60 s have passed since its last read (rule 45), so the backend's word reaches it all the same, only later. The account's own
// object is nudged as well (`nudge`, the chats spec, rule 25), so a relay whose computer is away asks the backend again within about 10 s.
import { appLog } from "../diagnostics/app-log.ts";
import type { PeopleBackend } from "./backend.ts";
import type { ContactsClient } from "./contacts-client.ts";

/**
 * `people`, whose block and unblock tell the Sylo through `client` once the backend took them, and then `nudge` the account's own object, which names nobody;
 * every other call as it was.
 */
export function blocksTellSylo(people: PeopleBackend, client: () => Pick<ContactsClient, "set"> | undefined, nudge?: () => void): PeopleBackend {
  const tell = (op: "add" | "remove", account: string): void => {
    nudge?.();
    const told = client()?.set({ list: "blocked", op, account });
    if (told === undefined) {
      appLog.record("people.pins", { outcome: "not_told", step: op === "add" ? "block" : "unblock", code: "no_chat" });
      return;
    }
    void told.then((result) => {
      if (!result.ok) {
        appLog.record("people.pins", { outcome: "not_told", step: op === "add" ? "block" : "unblock", code: result.code });
      }
    });
  };
  return {
    ...people,
    block: async (account) => {
      const answer = await people.block(account);
      if (answer.ok) {
        tell("add", account);
      }
      return answer;
    },
    unblock: async (account) => {
      const answer = await people.unblock(account);
      if (answer.ok) {
        tell("remove", account);
      }
      return answer;
    },
  };
}
