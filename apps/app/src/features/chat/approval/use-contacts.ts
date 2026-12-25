/** The person's contacts for the approval dock, read only while a card asks to send something. */
import { useEffect, useState } from "react";
import { create } from "zustand";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import type { ContactFace } from "./contact";

const NONE: readonly ContactFace[] = [];

/** Dev: the contacts of a dev state's pretend chat (../dev/asks.ts). A signed-in session's own always win. */
export const useStandInContacts = create<{ contacts: readonly ContactFace[] }>()(() => ({ contacts: NONE }));

export function useSendContacts(asksToSend: boolean): readonly ContactFace[] {
  const people = useSession((s) => s.links);
  const standIn = useStandInContacts((s) => s.contacts);
  const [read, setRead] = useState<readonly ContactFace[]>(NONE);
  const live = RELEASE.people && asksToSend ? people : undefined;
  useEffect(() => {
    if (live === undefined) return;
    let on = true;
    let at = -1;
    const load = async () => {
      const stamp = live.contactsStamp();
      if (stamp === at) return;
      at = stamp;
      const next = await live.contacts().catch(() => undefined);
      // a read that failed keeps what is shown: the card's own words name the contact meanwhile
      if (on && next?.state === "ready") setRead(next.contacts);
    };
    void load();
    const stop = live.subscribe(() => void load());
    return () => {
      on = false;
      stop();
    };
  }, [live]);
  return people === undefined ? standIn : read;
}
