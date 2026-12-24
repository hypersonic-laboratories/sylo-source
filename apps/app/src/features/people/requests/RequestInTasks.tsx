/**
 * A contact's request where the person's own list shows it: on the row and the page of the to-do or the reminder made from its card (client protocol, rule 1173). The
 * list holds only the card's id; whose request it is and what they wrote are read from the card as it is drawn, and are gone from here when it is.
 */
import { StyleSheet } from "react-native";
import { useStore } from "zustand";
import { unbroken } from "@/features/chat/cards/parts";
import type { Thing } from "@/features/things/types";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Text } from "@/ui";
import { NO_DECK } from "./request-deck";
import { openRequest } from "./request-open";
import { openRequestWord, quoted, requestOf } from "./request-words";

export interface RequestDrawn {
  /** Whose request it is, in place of the fixed words; none where the person gave the to-do a name of their own, or the contact's isn't known. */
  readonly title: string | undefined;
  readonly words: string | undefined;
}

/** What `thing` draws of the card it was made from; undefined for a thing made from none, and while the card isn't held. */
export function useRequestDrawn(thing: Pick<Thing, "request" | "todo">): RequestDrawn | undefined {
  useLanguageUpdates();
  const state = useSession((s) => (thing.request === undefined ? undefined : s.requests?.state)) ?? NO_DECK;
  const card = useStore(state, (s) => (thing.request === undefined ? undefined : s.cards.get(thing.request)));
  const name = useStore(state, (s) => (card === undefined ? undefined : s.contacts.get(card.account)?.name));
  if (card === undefined) return undefined;
  return {
    title: name === undefined || thing.todo?.renamed === true ? undefined : requestOf(name),
    words: card.text === undefined ? undefined : quoted(card.text),
  };
}

/** The page's own part: what they wrote, whole, and the way to the card. */
export function RequestOnPage({ thing, leave }: { thing: Thing; leave: ((then: () => void) => void) | undefined }) {
  const drawn = useRequestDrawn(thing);
  const has = useSession((s) => s.requests !== undefined);
  const { request } = thing;
  if (request === undefined || !has) return null;
  const open = () => openRequest(request);
  return (
    <>
      {drawn?.words === undefined ? null : (
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out" style={styles.words}>
          {unbroken(drawn.words, true)}
        </Text>
      )}
      <Button label={openRequestWord()} variant="secondary" block haptic="select" onPress={() => (leave ? leave(open) : open())} />
    </>
  );
}

const styles = StyleSheet.create({ words: { marginTop: 12, marginBottom: 24 } });
