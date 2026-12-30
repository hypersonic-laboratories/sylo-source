/**
 * A new message: the person's contacts, one press each, in the app's one sheet. A contact whose Sylo can't take messages yet is there too and says so, so
 * nobody looks for someone who seems to be missing. The chat takes the sheet's place, over the page it was opened from.
 */
import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { FlatList, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Chats } from "@/core/chats/face";
import { layout } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { Button, DetailSheet, Text, useSheetClose } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { ChatSearch } from "./ChatSearch";
import { CHATS_HREF, chatHref } from "./chat-address";
import { finds } from "./chat-list";
import { type ChatPeople, useChatPeople } from "./chat-people";
import { fullName } from "./chat-words";
import { ReachedRow } from "./ReachedRow";

/** How much of the window the names take, and at most (pt): a list in a sheet needs a height of its own. */
const LIST = { share: 0.62, most: 640 } as const;
/** A list this short is read at a glance, so no search stands over it. */
const SEARCHED_FROM = 8;

export function NewMessageScreen() {
  const chats = useSession((s) => s.chats);
  const people = useChatPeople();
  // a browser starts no chat (the chats spec, rule 55.4): an address that leads here goes to the list, which says where one is started
  const isBrowser = chats?.isBrowser === true;
  useEffect(() => {
    if (chats === undefined) router.replace("/chat" as Href);
    else if (isBrowser) router.replace(CHATS_HREF);
  }, [chats, isBrowser]);
  if (chats === undefined || isBrowser) return null;
  return <NewMessage chats={chats} people={people} />;
}

export function NewMessage({ chats, people }: { chats: Chats; people: ChatPeople }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { leaving, close } = useSheetClose();
  const [search, setSearch] = useState("");
  const looked = search.trim();
  const shown = useMemo(() => (looked === "" ? people.all : people.all.filter((each) => finds(looked, fullName(each.name)))), [people, looked]);
  const open = (account: string) => router.dismissTo(chatHref(chats, account, people));
  return (
    <DetailSheet
      label={t`New message`}
      leaving={leaving}
      onDismiss={() => close()}
      scroll={false}
      header={
        <View style={styles.header}>
          <Text variant="title.2" accessibilityRole="header">
            {t`New message`}
          </Text>
          {people.all.length < SEARCHED_FROM ? null : <ChatSearch words={search} onChange={setSearch} isInSheet />}
        </View>
      }
    >
      {people.isRead && people.all.length === 0 ? (
        <View style={[styles.none, { paddingBottom: insets.bottom + layout.sheetPad }]} testID="no-contacts">
          <Text variant="body" color="secondary">
            {t`Your contacts show up here. Invite someone to start.`}
          </Text>
          <Button label={t`Invite someone`} onPress={() => close(() => openSettingsPage("people"))} />
        </View>
      ) : (
        <FlatList
          style={people.all.length < SEARCHED_FROM ? styles.short : { height: Math.round(Math.min(height * LIST.share, LIST.most)) }}
          data={shown}
          keyExtractor={(each) => each.account}
          renderItem={({ item }) => <ReachedRow chats={chats} person={item} onOpen={open} isInSheet />}
          contentInsetAdjustmentBehavior={NEVER_INSET}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: insets.bottom + layout.sheetPad }}
          ListEmptyComponent={
            looked === "" ? null : (
              <Text variant="body" color="tertiary" style={styles.nothing}>
                {t`Nothing found`}
              </Text>
            )
          }
        />
      )}
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  header: { gap: 12, paddingBottom: 8 },
  short: { flexGrow: 0 },
  none: { gap: 20, paddingHorizontal: layout.sheetPad, paddingTop: 4 },
  nothing: { paddingHorizontal: layout.sheetPad, paddingTop: 12 },
});
