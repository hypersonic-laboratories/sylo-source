/**
 * The name the person gives themselves in a group (the chats spec, rule 48), before they change it: their contact card's name, which their contacts already
 * know, or nothing before it is read. Read once for each screen that asks.
 */
import { useEffect, useState } from "react";

import { useSession } from "@/session/session";

/** The person's own name and photo as their card has them, for their own row among a group's people; none before it is read. */
export function useOwnFace(): { readonly account: string | undefined; readonly name: string | undefined; readonly photo: string | undefined } {
  const links = useSession((s) => s.links);
  const [face, setFace] = useState<{ account: string | undefined; name: string | undefined; photo: string | undefined }>({
    account: undefined,
    name: undefined,
    photo: undefined,
  });
  useEffect(() => {
    if (links === undefined) return;
    let on = true;
    void links.myCard().then(
      (mine) => {
        if (on) setFace({ account: mine?.account, name: mine?.name, photo: mine?.photo });
      },
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [links]);
  return face;
}

export function useOwnName(): string {
  const links = useSession((s) => s.links);
  const [card, setCard] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (links === undefined) return;
    let on = true;
    void links.myCard().then(
      (mine) => {
        if (on) setCard(mine?.name);
      },
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [links]);
  return card?.trim() ?? "";
}
