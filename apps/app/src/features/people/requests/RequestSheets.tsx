/** The one sheet a card can have up in the chat: its ⋯ menu, or the updated Terms a reply was refused for. Mounted once, by the chat's screen. */
import { type Href, router } from "expo-router";
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { announce } from "@/design";
import { useSession } from "@/session/session";
import { PEOPLE_WORDS } from "../people-words";
import { agreeToTerms, TermsSheet } from "../TermsSheet";
import { RequestMenu } from "./RequestMenu";
import type { RequestDeck } from "./request-deck";
import { canBlock, closeRequestSheet, createRequestMenu, useRequestSheet } from "./request-menu";
import { pressAct } from "./request-say";

export function RequestSheets() {
  const sheet = useRequestSheet((s) => s.sheet);
  const deck = useSession((s) => s.requests);
  // the session or the chat's screen went: no sheet waits for the next one
  useEffect(() => closeRequestSheet, [deck]);
  if (sheet === undefined || deck === undefined) return null;
  if (sheet.kind === "terms") return <TermsSheet onContinue={() => void sendAgreed(deck, sheet.id)} onLater={closeRequestSheet} />;
  return <LiveMenu key={sheet.id} deck={deck} id={sheet.id} />;
}

/** The agreement recorded, then the reply that was refused for it sent, as an invite is. The words stay in the field where either doesn't go through. */
export async function sendAgreed(deck: Pick<RequestDeck, "acts" | "state">, id: string, agree: () => Promise<boolean> = agreeToTerms): Promise<void> {
  closeRequestSheet();
  const text = deck.acts.getState().doing.get(id)?.draft.trim();
  if (text !== undefined && text !== "" && (await agree().catch(() => false))) {
    await pressAct(deck, id, { act: "reply", text });
  }
}

function LiveMenu({ deck, id }: { deck: RequestDeck; id: string }) {
  const account = useStore(deck.state, (s) => s.cards.get(id)?.account);
  const contact = useStore(deck.state, (s) => (account === undefined ? undefined : s.contacts.get(account)));
  const people = useSession((s) => s.links);
  const backend = useSession((s) => s.people);
  const contactId = contact?.id;
  const menu = useMemo(
    () => createRequestMenu({ account: account ?? "", contact: contactId, syloLists: deck.syloLists, people, backend }),
    [account, contactId, deck, people, backend],
  );
  useEffect(() => menu.getState().start(), [menu]);
  const { muted, confirming, busy, error, ask, mute, block } = useStore(menu);
  // the card went while its menu was up
  useEffect(() => {
    if (account === undefined) closeRequestSheet();
  }, [account]);
  if (account === undefined) return null;
  const name = contact?.name;
  return (
    <RequestMenu
      state={{ name, contact: contact !== undefined, muted, canBlock: canBlock({ contact: contactId, people, backend }), confirming, busy, error }}
      onMute={(on) => void mute(on)}
      onReport={() => {
        closeRequestSheet();
        // the card's own random id: the sheet finds the account and the items itself, so no address holds either
        router.push(`/report-person?card=${encodeURIComponent(id)}` as Href);
      }}
      onAskBlock={ask}
      onBlock={() =>
        void block().then((blocked) => {
          if (!blocked) return;
          closeRequestSheet();
          announce(PEOPLE_WORDS.blocked(name ?? PEOPLE_WORDS.someone()), { shownIn: "live-region" });
        })
      }
      onClose={closeRequestSheet}
    />
  );
}
