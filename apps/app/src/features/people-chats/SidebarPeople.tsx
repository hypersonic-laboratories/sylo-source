/**
 * The latest chats with people in the phone's sidebar, over the side chats: the way in to them from every tab. With no chats on this device it draws nothing
 * at all, so the sidebar is the one it was.
 */
import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import type { Chats } from "@/core/chats/face";
import { layout, useTheme } from "@/design";
import { SectionLabel } from "@/features/sidechats/parts";
import { useSideChats } from "@/features/sidechats/store";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { PressableScale, Text } from "@/ui";
import { CHATS_HREF, chatHref } from "./chat-address";
import { type ChatPeople, useChatPeople } from "./chat-people";
import { standWords } from "./chat-words";
import { ListedRow } from "./ListRows";
import { useDayNow } from "./use-day";

/** How many chats the sidebar shows; the rest are a press away on the Chats page. */
const LATEST = 5;

/** The sidebar goes as the page it led to comes. */
const close = () => useSideChats.getState().setDrawer(false);

export function SidebarPeople() {
  const chats = useSession((s) => s.chats);
  return chats === undefined ? null : <Section chats={chats} />;
}

function Section({ chats }: { chats: Chats }) {
  const people = useChatPeople();
  const isOpen = useSideChats((s) => s.drawer);
  return <LatestChats chats={chats} people={people} isOpen={isOpen} />;
}

export function LatestChats({
  chats,
  people,
  isOpen,
  now,
}: {
  chats: Chats;
  people: ChatPeople;
  /** The sidebar is on show: it stays mounted while it is shut, and a shut one asks for nothing. */
  isOpen: boolean;
  now?: () => number;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const subscribe = useCallback((changed: () => void) => chats.subscribe(changed), [chats]);
  const view = useSyncExternalStore(subscribe, () => chats.view);
  useEffect(() => (isOpen ? chats.watch() : undefined), [chats, isOpen]);
  const day = useDayNow(now);
  const open = useCallback(
    (account: string) => {
      close();
      router.navigate(chatHref(chats, account, people));
    },
    [chats, people],
  );
  const isTrouble = view.stand === "shut" || view.stand === "update";
  const hasSomeone = people.all.length > 0 || view.shown.length > 0 || view.hidden.length > 0;
  if (!isTrouble && (view.stand !== "open" || !hasSomeone)) return null;
  return (
    <View style={styles.section} testID="sidebar-people">
      <SectionLabel
        trailing={
          <PressableScale
            onPress={() => {
              close();
              router.navigate(CHATS_HREF);
            }}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`All chats`}
            style={styles.all}
            testID="all-chats"
          >
            <SymbolView
              name={{ ios: "chevron.forward", android: "chevron_right", web: "chevron_right" }}
              size={15}
              weight="medium"
              tintColor={colors.text.secondary}
            />
          </PressableScale>
        }
      >
        {t`People`}
      </SectionLabel>
      {view.shown.slice(0, LATEST).map((chat) => (
        <ListedRow key={chat.account} chat={chat} person={people.of(chat.account)} now={day} isSmall onOpen={open} />
      ))}
      {isTrouble || view.shown.length === 0 ? (
        <Text variant="subheadline" color="tertiary" style={styles.note}>
          {isTrouble ? standWords(view.stand as "shut" | "update").join("\n") : t`Write to someone and it shows up here.`}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { paddingBottom: 8 },
  all: { width: layout.hit, height: layout.hit, alignItems: "center", justifyContent: "center" },
  note: { paddingHorizontal: 12, paddingBottom: 8 },
});
