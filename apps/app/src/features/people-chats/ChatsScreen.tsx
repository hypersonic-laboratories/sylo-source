/**
 * The person's chats, all in one place: your Sylo on top, the people and groups, then the side chats.
 *
 *   (‹) Chats                     (+) (✎)     the way back · a new group, where there are groups · a new message to a contact
 *   (◌) Sylo                      11:16 AM
 *       Moved. Your sister has the new time.
 *   People                               ▤     the chats taken off the list, when there are some
 *   (◍) Book club                             an invite: Join and Not now under it
 *       Kim invited you
 *       [Join] [Not now]
 *   (SL) Sam Lee                   9:38 AM
 *        Ha, deal. See you at 7          (1)
 *   (◍) Cottage crew               9:12 AM     a group, among the chats by its newest message
 *                                       (3)
 *   Side chats
 *   Lisbon trip                        Tue
 *   ( ⌕ Search )                               over names and last lines, on this phone alone
 */
import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Chats } from "@/core/chats/face";
import { useChatList, useGroupList } from "@/core/chats/use-chats";
import { onChatTap, takeChatTap } from "@/core/notifications/chat-tap";
import { layout, useTheme } from "@/design";
import { KeyboardColumn } from "@/features/chat/KeyboardColumn";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { chatListRows } from "@/features/sidechats/rows";
import { useSideChats } from "@/features/sidechats/store";
import { threadTitle } from "@/features/sidechats/title";
import { useLanguageUpdates } from "@/i18n/updates";
import { usePageColumn } from "@/nav/frame";
import { pageTopInset, popOr } from "@/nav/PageTop";
import { ScrollEdge } from "@/nav/TabTitle";
import { useScrollEdge } from "@/nav/useScrollEdge";
import { useSession } from "@/session/session";
import { GlassIconButton, PressableScale, Text } from "@/ui";
import { BackButton } from "@/ui/BackButton";
import { Toast } from "@/ui/Toast";
import { ChatMenu } from "./ChatMenu";
import { ChatSearch, SEARCH_ROOM } from "./ChatSearch";
import { chatActs, chatMenuItems, didNotGo } from "./chat-acts";
import { chatHref, NEW_MESSAGE_HREF } from "./chat-address";
import { type ListRow, listRows, type SideRow, type SyloRow } from "./chat-list";
import { type ChatPeople, useBlockedOf, useChatPeople } from "./chat-people";
import { fullName, standWords, startsElsewhereWords } from "./chat-words";
import { goToSylo } from "./go-to-chat";
import { groupHref, groupPageHref, inviteHref, NEW_GROUP_HREF } from "./group-address";
import { groupListActs, groupMenuItems } from "./group-menu";
import { listedPlate } from "./group-people";
import { groupName, groupRowLine } from "./group-words";
import { GroupListRow, InviteRow, ListedRow, SideChatRow, SyloListRow } from "./ListRows";
import { LockedPlace } from "./LockedPlace";
import { useOwnName } from "./own-name";
import { ReachedRow } from "./ReachedRow";
import { useChatsLock } from "./use-chats-lock";
import { useDayNow } from "./use-day";
import { useSyloRow } from "./use-sylo-row";

/** The page over the keyboard, so the search at its foot rides on it; a browser does that by itself. */
const Column = Platform.OS === "web" ? View : KeyboardColumn;

export function ChatsScreen() {
  const chats = useSession((s) => s.chats);
  const people = useChatPeople();
  const blocked = useBlockedOf(useSession((s) => s.links));
  const sylo = useSyloRow();
  const threads = useSideChats((s) => s.threads);
  const side = useMemo(
    () =>
      chatListRows({ threads, current: null, tab: null, mainUnread: false, showArchived: false }).flatMap((row) =>
        row.kind === "side" ? [{ id: row.id, title: threadTitle(row.thread.title), at: row.thread.updatedAt, unread: row.thread.unread }] : [],
      ),
    [threads],
  );
  useEffect(() => {
    if (chats !== undefined) return;
    // a chat's alert tapped where there are no chats any more opens nothing later either
    takeChatTap();
    router.replace("/chat" as Href);
  }, [chats]);
  if (chats === undefined) return null;
  return <ChatsPage chats={chats} people={people} sylo={sylo} side={side} blocked={blocked} />;
}

/** The page as drawn, from what it shows. */
export function ChatsPage({
  chats,
  people,
  sylo,
  side,
  now,
  blocked,
}: {
  chats: Chats;
  people: ChatPeople;
  sylo: SyloRow;
  side: readonly SideRow[];
  now?: () => number;
  /** The accounts the person blocked: their chats are shown nowhere. */
  blocked?: ReadonlySet<string>;
}) {
  useLanguageUpdates();
  const view = useChatList(chats);
  const day = useDayNow(now);
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const edge = useScrollEdge();
  // the desktop window: the page stands in the one column every page beside the sidebar shares, its title where theirs is (nav/frame.ts); a phone's fills it
  const column = usePageColumn();
  const [search, setSearch] = useState("");
  const [showsHidden, setShowsHidden] = useState(false);
  const [menu, setMenu] = useState<{ readonly account: string; readonly at: RowFrame } | null>(null);
  const [groupMenu, setGroupMenu] = useState<{ readonly chat: string; readonly at: RowFrame } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const groupsApi = chats.groups;
  const groups = useGroupList(groupsApi);
  const ownName = useOwnName();
  // a browser starts no chat, makes no group and joins nothing (the chats spec, rule 55.4): none of them is offered, and the page says where they are done
  const isBrowser = chats.isBrowser === true;
  const lock = useChatsLock(chats);
  const rows = useMemo(
    () => listRows({ view, people, sylo, side, search, showsHidden, blocked, groups: groupsApi === undefined ? undefined : groups, startsChats: !isBrowser }),
    [view, people, sylo, side, search, showsHidden, blocked, groups, groupsApi, isBrowser],
  );
  const open = useCallback((account: string) => router.push(chatHref(chats, account, people)), [chats, people]);
  // a tap on a chat's alert opened this page with its sender held (core/notifications/chat-tap.ts): their chat opens over it, once, and only where they are
  // a contact or already have a chat here. A link any app or page can make, or a sender a push named without the extension opening it, names anyone: for
  // someone who is neither, the page stays as it is
  const [tapped, setTapped] = useState<string | undefined>(undefined);
  useEffect(() => {
    const take = () => {
      const from = takeChatTap();
      if (from !== undefined) setTapped(from);
    };
    take();
    return onChatTap(take);
  }, []);
  useEffect(() => {
    if (tapped === undefined) return;
    if (people.of(tapped) !== undefined || [...view.shown, ...view.hidden].some((each) => each.account === tapped)) {
      setTapped(undefined);
      open(tapped);
    } else if (people.isRead && view.isRead) {
      setTapped(undefined);
    }
  }, [tapped, people, view, open]);
  const hold = useCallback((account: string, at: RowFrame) => setMenu({ account, at }), []);
  const openSylo = useCallback(() => goToSylo(null), []);
  const held = menu === null ? undefined : [...view.shown, ...view.hidden].find((each) => each.account === menu.account);
  const isHeldHidden = held !== undefined && view.hidden.includes(held);
  const heldGroup = groupMenu === null ? undefined : groups.groups.find((each) => each.chat === groupMenu.chat);
  const openGroup = useCallback((chat: string) => router.push(groupHref(chat)), []);
  const holdGroup = useCallback((chat: string, at: RowFrame) => setGroupMenu({ chat, at }), []);
  const openInvite = useCallback((chat: string) => router.push(inviteHref(chat)), []);
  // Join from the row gives the name the person goes by elsewhere; the invite's own page lets them give another first
  // an invite is answered once from its row: a second press, before the row goes, does nothing; one that shows again (its answer failed) may be answered again
  const answered = useRef(new Set<string>());
  useEffect(() => {
    for (const invite of groups.invites) {
      answered.current.delete(invite.chat);
    }
  }, [groups.invites]);
  const join = useCallback(
    (chat: string) => {
      if (groupsApi === undefined || answered.current.has(chat)) return;
      if (ownName !== "") answered.current.add(chat);
      if (ownName === "" || !groupsApi.join(chat, ownName)) {
        answered.current.delete(chat);
        if (ownName === "") router.push(inviteHref(chat));
        else setNote(didNotGo());
        return;
      }
      router.push(groupHref(chat));
    },
    [groupsApi, ownName],
  );
  const decline = useCallback(
    (chat: string) => {
      if (groupsApi === undefined || answered.current.has(chat)) return;
      answered.current.add(chat);
      if (!groupsApi.decline(chat)) {
        answered.current.delete(chat);
        setNote(didNotGo());
      }
    },
    [groupsApi],
  );

  const draw = ({ item }: { item: ListRow }) => {
    switch (item.is) {
      case "sylo":
        return <SyloListRow sylo={item.sylo} now={day} onOpen={openSylo} />;
      case "chat":
        return <ListedRow chat={item.chat} person={item.person} now={day} onOpen={open} onHold={hold} />;
      case "person":
        return <ReachedRow chats={chats} person={item.person} onOpen={open} />;
      case "group":
        return (
          <GroupListRow
            group={item.group}
            faces={listedPlate(item.group.people, people)}
            line={groupRowLine(item.group, people)}
            spokenLine={groupRowLine(item.group, people, true)}
            now={day}
            onOpen={openGroup}
            onHold={holdGroup}
          />
        );
      case "invite":
        return <InviteRow invite={item.invite} by={fullName(people.of(item.invite.by)?.name)} onOpen={openInvite} onJoin={join} onDecline={decline} />;
      case "side":
        return <SideChatRow side={item.side} now={day} onOpen={goToSylo} />;
      case "label":
        return <Label of={item.of} hidden={item.hidden} onToggle={() => setShowsHidden(!showsHidden)} />;
      case "note":
        return item.of === "shut" && lock !== undefined ? (
          <View style={styles.locked}>
            <LockedPlace lock={lock} inline />
          </View>
        ) : (
          <Note of={item.of} isBrowser={isBrowser} />
        );
    }
  };
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="chats-page">
      <Column style={styles.fill}>
        <FlatList
          data={rows}
          renderItem={draw}
          keyExtractor={(row) => row.key}
          onScroll={edge.onScroll}
          onContentSizeChange={edge.onContentSizeChange}
          onLayout={edge.onLayout}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[{ paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + SEARCH_ROOM }, column]}
          ListHeaderComponent={
            <>
              <View style={styles.top}>
                <BackButton onPress={popOr("/chat" as Href)} />
                <Text variant="title.large" accessibilityRole="header" numberOfLines={1} style={styles.title}>
                  {t`Chats`}
                </Text>
                {view.stand === "open" && groupsApi !== undefined && !isBrowser ? (
                  <GlassIconButton
                    symbol="person.2.badge.plus"
                    fallback="groups"
                    label={t`New group`}
                    hint={t`Starts a group with your contacts`}
                    onPress={() => router.push(NEW_GROUP_HREF)}
                    raised
                  />
                ) : null}
                {view.stand === "open" && !isBrowser ? (
                  <GlassIconButton
                    symbol="square.and.pencil"
                    fallback="edit_square"
                    label={t`New message`}
                    hint={t`Writes to one of your contacts`}
                    onPress={() => router.push(NEW_MESSAGE_HREF)}
                    raised
                  />
                ) : null}
              </View>
              {/* where ✎ stands on a phone or the desktop app: a browser says where a new chat is started, once there are chats to show it over */}
              {isBrowser && view.stand === "open" && rows.some((row) => row.is === "chat" || row.is === "group") ? (
                <Text variant="subheadline" color="secondary" style={styles.elsewhere} testID="starts-elsewhere">
                  {startsElsewhereWords()}
                </Text>
              ) : null}
            </>
          }
        />
        <ChatSearch words={search} onChange={setSearch} column={column} />
      </Column>
      <ScrollEdge progress={edge.progress} />
      {menu !== null && held !== undefined ? (
        <ChatMenu
          label={t`Options for ${fullName(people.of(menu.account)?.name)}`}
          at={menu.at}
          lifted={<ListedRow chat={held} person={people.of(menu.account)} now={day} onOpen={open} />}
          items={chatMenuItems({ isListed: true, muted: held.muted, isHidden: isHeldHidden }, chatActs(chats, menu.account, setNote))}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {groupMenu !== null && heldGroup !== undefined && groupsApi !== undefined ? (
        <ChatMenu
          label={t`Options for ${groupName(heldGroup.name)}`}
          at={groupMenu.at}
          lifted={
            <GroupListRow group={heldGroup} faces={listedPlate(heldGroup.people, people)} line={groupRowLine(heldGroup, people)} now={day} onOpen={openGroup} />
          }
          items={groupMenuItems(heldGroup, {
            page: heldGroup.state === "member" ? () => router.push(groupPageHref(heldGroup.chat)) : undefined,
            hide: groupListActs(groupsApi, heldGroup.chat, setNote).hide,
          })}
          onClose={() => setGroupMenu(null)}
        />
      ) : null}
      <Toast message={note} onDone={() => setNote(null)} bottom={insets.bottom + SEARCH_ROOM} assertive />
    </View>
  );
}

/** A section's name; People's end holds the chats taken off the list, when there are some. */
function Label({ of, hidden, onToggle }: { of: "people" | "hidden" | "side"; hidden: number; onToggle: () => void }) {
  const { colors } = useTheme();
  const isOpen = of === "hidden";
  return (
    <View style={styles.label}>
      <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.labelWords}>
        {of === "side" ? t`Side chats` : isOpen ? t`Hidden chats` : t`People`}
      </Text>
      {hidden > 0 ? (
        <PressableScale
          onPress={onToggle}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityState={{ expanded: isOpen }}
          accessibilityLabel={t`Hidden chats, ${hidden}`}
          style={styles.toggle}
          testID="hidden-chats"
        >
          <SymbolView
            name={{ ios: isOpen ? "eye.slash.fill" : "eye.slash", android: "visibility_off", web: "visibility_off" }}
            size={17}
            weight="medium"
            tintColor={isOpen ? colors.accent.text : colors.text.secondary}
          />
        </PressableScale>
      ) : null}
    </View>
  );
}

function Note({ of, isBrowser }: { of: "none" | "shut" | "update" | "nothing"; isBrowser: boolean }) {
  const none = isBrowser ? startsElsewhereWords() : t`Write to someone and it shows up here.`;
  return (
    <Text variant="subheadline" color="tertiary" style={styles.note} testID={`list-${of}`}>
      {of === "none" ? none : of === "nothing" ? t`Nothing found` : standWords(of, isBrowser).join("\n")}
    </Text>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: layout.hit, paddingHorizontal: layout.gutter.compact, paddingBottom: 12 },
  title: { flex: 1 },
  label: { flexDirection: "row", alignItems: "flex-end", minHeight: layout.hit, paddingHorizontal: layout.gutter.compact, paddingBottom: 6 },
  labelWords: { flex: 1, fontWeight: "500" },
  // a finger's target whose symbol ends where the times under it do
  toggle: { width: layout.hit, height: layout.hit, marginBottom: -12, marginEnd: -13, alignItems: "center", justifyContent: "center" },
  note: { paddingHorizontal: layout.gutter.compact, paddingVertical: 12 },
  locked: { paddingHorizontal: layout.gutter.compact },
  elsewhere: { paddingHorizontal: layout.gutter.compact, paddingBottom: 8 },
});
