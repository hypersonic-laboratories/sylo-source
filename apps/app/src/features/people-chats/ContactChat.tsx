/** What a contact's page has of the chat with them: Message, or that they can't get messages yet, and Mute once there is a chat. */
import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { useState } from "react";

import type { Chats } from "@/core/chats/face";
import { useReach } from "@/core/chats/use-chats";
import { ErrorLine, Group, ToggleRow } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Text } from "@/ui";
import { chatActs } from "./chat-acts";
import { chatHref } from "./chat-address";
import { chatPeople, type PersonFace } from "./chat-people";
import { notYetWords, startsElsewhereWords } from "./chat-words";
import { useListedState } from "./listed-state";

export function ContactMessage({ chats, contact }: { chats: Chats; contact: PersonFace }) {
  useLanguageUpdates();
  const reach = useReach(chats, contact.account);
  const listed = useListedState(chats, contact.account);
  // a browser begins no chat (the chats spec, rule 55.4): Message only where there is one, and otherwise where one is begun, as its search does
  if (chats.isBrowser === true && !listed.isListed) {
    return (
      <Text variant="subheadline" color="secondary" align="center" testID="starts-elsewhere">
        {startsElsewhereWords()}
      </Text>
    );
  }
  // not known is not "can't", as in a new message: the chat says itself what becomes of what is written
  if (reach === "not_yet") {
    return (
      <Text variant="subheadline" color="secondary" align="center" testID="not-yet">
        {notYetWords(contact.name)}
      </Text>
    );
  }
  // the chat takes the place of Settings, or is come back to when Settings was opened from it
  return (
    <Button
      label={t({ message: "Message", context: "write to this contact" })}
      onPress={() => router.dismissTo(chatHref(chats, contact.account, chatPeople([contact], true)))}
      testID="contact-message"
    />
  );
}

export function ContactMute({ chats, contact }: { chats: Chats; contact: PersonFace }) {
  useLanguageUpdates();
  const listed = useListedState(chats, contact.account);
  const [error, setError] = useState<string | undefined>(undefined);
  if (!listed.isListed) return null;
  return (
    <>
      <Group>
        <ToggleRow
          title={t`Mute`}
          line={t`No alerts for this chat`}
          value={listed.muted}
          onChange={(on) => {
            setError(undefined);
            chatActs(chats, contact.account, setError).mute(on);
          }}
        />
      </Group>
      {error === undefined ? null : <ErrorLine text={error} />}
    </>
  );
}
