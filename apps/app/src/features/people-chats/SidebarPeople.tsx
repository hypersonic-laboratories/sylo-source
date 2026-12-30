/**
 * The latest chats with people in the sidebar, over the side chats: the way in to them from every tab. A phone's sidebar, and the desktop window's beside the
 * page, and a browser's beside the page too, where the chat a row opens stands in Chat's main column (./desk-pane.ts) and its row stays lit while it is open
 * there. With no chats on this device (a browser or the desktop window while its switch is off, a browser that holds no web device) it draws nothing at
 * all, so the sidebar is the one it was.
 */
import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import type { Chats, ListedChat } from "@/core/chats/face";
import { announce, layout, useTheme } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { SectionLabel } from "@/features/sidechats/parts";
import { useSideChats } from "@/features/sidechats/store";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { PressableScale, Text } from "@/ui";
import { ChatMenu } from "./ChatMenu";
import { chatActs, chatMenuItems } from "./chat-acts";
import { CHATS_HREF, chatHref, chatRef } from "./chat-address";
import { type ChatPeople, useChatPeople } from "./chat-people";
import { fullName, standWords, startsElsewhereWords } from "./chat-words";
import { goToChat, usePaneChat } from "./desk-pane";
import { ListedRow } from "./ListRows";
import { LockedPlace } from "./LockedPlace";
import { useChatsLock } from "./use-chats-lock";
import { useDayNow } from "./use-day";

/** How many chats the sidebar shows; the rest are a press away on the Chats page. */
const LATEST = 5;

/** The sidebar goes as the page it led to comes. */
const close = () => useSideChats.getState().setDrawer(false);

export function SidebarPeople({ open, docked = false }: { open: boolean; docked?: boolean }) {
  const chats = useSession((s) => s.chats);
  return chats === undefined ? null : <Section chats={chats} open={open} docked={docked} />;
}

function Section({ chats, open, docked }: { chats: Chats; open: boolean; docked: boolean }) {
  const people = useChatPeople();
  // the phone's sidebar is on show while its drawer is out; the window's beside the page while it isn't put away
  const isDrawerOut = useSideChats((s) => s.drawer);
  const shown = usePaneChat("person");
  return <LatestChats chats={chats} people={people} isOpen={docked ? open : isDrawerOut} shown={shown} hasMenu={docked} />;
}

export function LatestChats({
  chats,
  people,
  isOpen,
  shown,
  hasMenu = false,
  now,
}: {
  chats: Chats;
  people: ChatPeople;
  /** The sidebar is on show: it stays mounted while it is shut, and a shut one asks for nothing. */
  isOpen: boolean;
  /** The chat open in the desktop window's main column, by its address's last part (./chat-address.ts `chatRef`): its row is lit. */
  shown?: string | undefined;
  /** The desktop window's sidebar: a row's menu (the Chats page's own) opens from a right-click, or from its ⋯ on hover or keyboard focus. */
  hasMenu?: boolean;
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
      goToChat(chatHref(chats, account, people));
    },
    [chats, people],
  );
  const [menu, setMenu] = useState<{ readonly account: string; readonly at: RowFrame } | null>(null);
  const hold = useCallback((account: string, at: RowFrame) => setMenu({ account, at }), []);
  const held = menu === null ? undefined : view.shown.find((chat) => chat.account === menu.account);
  const isTrouble = view.stand === "shut" || view.stand === "update";
  // a browser's chats: Unlock while its key page is locked, and its own words where a phone's say to write to someone (rule 55; ./browser-lock.ts)
  const isBrowser = chats.isBrowser === true;
  const lock = useChatsLock(chats);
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
        <ListedRow
          key={chat.account}
          chat={chat}
          person={people.of(chat.account)}
          now={day}
          isSmall
          isSelected={shown !== undefined && chatRef(chats, chat.account, people) === shown}
          onOpen={open}
          onHold={hasMenu ? hold : undefined}
        />
      ))}
      {view.stand === "shut" && lock !== undefined ? (
        <View style={styles.note}>
          <LockedPlace lock={lock} inline />
        </View>
      ) : isTrouble || view.shown.length === 0 ? (
        <Text variant="subheadline" color="tertiary" style={styles.note}>
          {isTrouble
            ? standWords(view.stand as "shut" | "update", isBrowser).join("\n")
            : isBrowser
              ? startsElsewhereWords()
              : t`Write to someone and it shows up here.`}
        </Text>
      ) : null}
      {menu === null || held === undefined ? null : <HeldMenu chats={chats} chat={held} people={people} at={menu.at} now={day} onClose={() => setMenu(null)} />}
    </View>
  );
}

/** A row's menu in the desktop window's sidebar: the person's page, Mute, and taking the chat off the list, as on the Chats page. */
function HeldMenu({
  chats,
  chat,
  people,
  at,
  now,
  onClose,
}: {
  chats: Chats;
  chat: ListedChat;
  people: ChatPeople;
  at: RowFrame;
  now: number;
  onClose: () => void;
}) {
  const person = people.of(chat.account);
  // no toast in the sidebar: what didn't go is said aloud, and the row shows it is as it was
  const acts = chatActs(chats, chat.account, (words) => announce(words));
  const page = person === undefined ? undefined : () => openSettingsPage(`people/${encodeURIComponent(person.id)}`);
  return (
    <ChatMenu
      label={t`Options for ${fullName(person?.name)}`}
      at={at}
      lifted={<ListedRow chat={chat} person={person} now={now} isSmall onOpen={() => undefined} />}
      items={chatMenuItems({ isListed: true, muted: chat.muted, isHidden: false }, { ...acts, page })}
      onClose={onClose}
    />
  );
}

const styles = StyleSheet.create({
  section: { paddingBottom: 8 },
  all: { width: layout.hit, height: layout.hit, alignItems: "center", justifyContent: "center" },
  note: { paddingHorizontal: 12, paddingBottom: 8 },
});
