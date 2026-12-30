/**
 * A group: its faces and name over the messages, the messages with who wrote each run, and the box. It is the chat with a person (./PersonChatScreen) on the
 * same shared list (features/chat/Transcript), with rows of its own, in a scope of its own, so nothing here reaches your Sylo's chat.
 *
 * Holding a message offers Reply, Copy, and Remove on one's own. Typing "@" offers the members to mention. A message from someone the person blocked is
 * folded, and alerts for none (rule 51). Where nothing may be sent, the reason stands in the box's place (rule 49's table). A tap on the head opens the
 * group's page. An invite opens as the invite, with Join and Not now (./GroupInviteScreen).
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Groups, OneGroup, OpenGroupView } from "@/core/chats/face";
import { useOneGroup } from "@/core/chats/use-chats";
import { holdChatInFront } from "@/core/notifications/chat-in-front";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import { announce, useScreenFocused, useTheme } from "@/design";
import { copyMessageWords } from "@/features/chat/copy-message";
import type { ChatListHandle } from "@/features/chat/follow-pin";
import { knownRowSize } from "@/features/chat/held-rows";
import type { ChatItem } from "@/features/chat/store";
import { ThreadFrame } from "@/features/chat/ThreadFrame";
import { Transcript } from "@/features/chat/Transcript";
import type { ThreadScopeValue } from "@/features/chat/thread-scope";
import { createThreadStore } from "@/features/chat/thread-store";
import { useLanguageUpdates } from "@/i18n/updates";
import { popOr } from "@/nav/PageTop";
import { useSession } from "@/session/session";
import type { TextInputInstance } from "@/ui/rn-refs";
import { Toast } from "@/ui/Toast";
import { Bones, Lines } from "./ChatParts";
import { didNotGo } from "./chat-acts";
import { CHATS_HREF } from "./chat-address";
import { type ChatPeople, useChatPeople } from "./chat-people";
import { lostWords, offlineWords, removeWords } from "./chat-words";
import { useDeskFocus } from "./desk-pane";
import { FailedSteps, GroupComposer } from "./GroupComposer";
import { GroupHeader } from "./GroupHeader";
import { Confirm } from "./GroupParts";
import { GroupRow } from "./GroupRow";
import { groupOf, groupPageHref, groupRef, inviteHref } from "./group-address";
import { giveGroupBack, groupDraftFor } from "./group-draft";
import { faceOf, hasPage, type MemberFace, memberShort, membersOf, peopleCount, plateOf, showsAsInvite } from "./group-people";
import { createGroupRows, type GroupLaid, type GroupWordsRow, groupRows, newestSeenSeq } from "./group-rows";
import { type GroupThread, GroupThreadScope } from "./group-thread";
import { groupName, leftOutWords, peopleWords, sendsNotWords } from "./group-words";
import { mentionsIn } from "./mentions";
import { messageActs } from "./message-acts";
import { useOwnName } from "./own-name";
import { useDayNow } from "./use-day";
import { useJump } from "./use-jump";

const ABOVE_FOOT = 8;
const NOTE_ROOM = 84;
const WEB = Platform.OS === "web";

const copyThere = (words: string, say: (words: string) => void) =>
  copyMessageWords(words, { write: writeDeviceClipboard, announce, say: (note) => say(note.words), isWeb: WEB }, true);

export function GroupChatScreen() {
  const { id = "" } = useLocalSearchParams<{ id?: string }>();
  const chats = useSession((s) => s.chats);
  const groups = chats?.groups;
  const chat = groupOf(id);
  const people = useChatPeople();
  const isNowhere = groups === undefined || chat === undefined;
  // with chats but no groups just now (a browser's key page locked, a store that doesn't open), the list, which says why
  useEffect(() => {
    if (isNowhere) router.replace(chats === undefined ? ("/chat" as Href) : CHATS_HREF);
  }, [isNowhere, chats]);
  if (groups === undefined || chat === undefined) return null;
  return <GroupChat key={chat} groups={groups} chat={chat} people={people} />;
}

/** The group as drawn; the screen above finds which one it is. */
export function GroupChat({ groups, chat, people, now }: { groups: Groups; chat: string; people: ChatPeople; now?: () => number }) {
  useLanguageUpdates();
  const open = useOneGroup(groups, chat);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [headerH, setHeaderH] = useState(insets.top + 100);
  const onHeaderLayout = useCallback((event: LayoutChangeEvent) => setHeaderH(event.nativeEvent.layout.height), []);
  const [note, setNote] = useState<string | null>(null);
  // an invite is shown as the invite: who asked, who is in it, Join and Not now; one joined already waits here, "Getting the group ready."
  const isInvite = open !== undefined && showsAsInvite(open.view);
  // a browser answers no invite (the chats spec, rule 55.4): the list, which says where it is answered
  const isBrowser = useSession((s) => s.chats)?.isBrowser === true;
  useEffect(() => {
    if (isInvite) router.replace(isBrowser ? CHATS_HREF : inviteHref(chat));
  }, [isInvite, isBrowser, chat]);
  const view = open?.view;
  const members = useMemo(() => (view === undefined ? new Map<string, MemberFace>() : membersOf(view, people)), [view, people]);
  const name = groupName(view?.name);
  const isRead = view !== undefined && view.stand !== "checking";
  const page = view !== undefined && hasPage(view) ? () => router.push(groupPageHref(chat)) : undefined;
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="group-chat">
      {open === undefined || view === undefined ? null : (
        <Messages groups={groups} chat={chat} group={open.group} view={view} people={people} members={members} headerH={headerH} say={setNote} now={now} />
      )}
      <GroupHeader
        chat={chat}
        name={name}
        count={isRead ? peopleWords(peopleCount(view)) : undefined}
        faces={view === undefined ? [] : plateOf(view, people)}
        onBack={popOr(CHATS_HREF)}
        onPage={page}
        onLayout={onHeaderLayout}
      />
      <Toast message={note} onDone={() => setNote(null)} bottom={insets.bottom + NOTE_ROOM} />
    </View>
  );
}

function Messages({
  groups,
  chat,
  group,
  view,
  people,
  members,
  headerH,
  say,
  now: clock,
}: {
  groups: Groups;
  chat: string;
  group: OneGroup;
  view: OpenGroupView;
  people: ChatPeople;
  members: ReadonlyMap<string, MemberFace>;
  headerH: number;
  say: (words: string) => void;
  now: (() => number) | undefined;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const day = useDayNow(clock);
  const [cache] = useState(createGroupRows);
  // the report sheet is handed the group's address and the row's key, never an account id, and finds both itself (features/people/report-chat.ts)
  const report = useCallback((key: string) => router.push({ pathname: "/report-person", params: { group: groupRef(chat) ?? "", message: key } }), [chat]);
  const rows = useMemo(() => groupRows(view), [view]);
  const all = useMemo(() => cache.items(rows), [cache, rows]);
  const items = useMemo(() => cache.lay(all, day), [cache, all, day]);
  const see = useSeen(group, rows, chat);
  const listRef = useRef<ChatListHandle>(null);
  const field = useRef<TextInputInstance>(null);
  const draft = groupDraftFor(groups, chat);
  const [answers, setAnswers] = useState<GroupWordsRow | undefined>(draft.answers);
  const answer = useCallback(
    (row: GroupWordsRow | undefined) => {
      draft.answers = row;
      setAnswers(row);
    },
    [draft],
  );
  const mayWrite = view.stand === "member" && view.sendsNot !== "closed" && view.sendsNot !== "out" && view.sendsNot !== "broken" && view.sendsNot !== "update";
  // the desktop window: the box takes the typing as the chat opens in the main column (./desk-pane.ts)
  const isFocused = useScreenFocused();
  useDeskFocus(field, mayWrite, isFocused);
  const latest = useRef(items);
  latest.current = items;
  const { goTo, stop: stopJump } = useJump(listRef, latest, { hasMore: false, headerH });
  const ownName = useOwnName();
  const face = useCallback((account: string) => faceOf(account, members, people), [members, people]);
  const me = view.members.find((member) => member.mine);
  const thread = useMemo<GroupThread>(
    () => ({
      mayWrite,
      me: me?.account ?? "",
      faceOf: face,
      mentionNames: (accounts) =>
        accounts.flatMap((account) => {
          const of = face(account);
          const own = view.members.find((member) => member.account === account)?.ownName;
          const mine = account === me?.account ? [me?.ownName, ownName] : [];
          return [of.name, of.name?.split(/\s+/u)[0], own, own?.split(/\s+/u)[0], ...mine].filter((each): each is string => each !== undefined && each !== "");
        }),
      answer(row) {
        answer(row);
        field.current?.focus();
      },
      retry: (key) => group.retry(key),
      goTo,
    }),
    [mayWrite, face, view.members, me, ownName, answer, goTo, group],
  );
  const [removing, setRemoving] = useState<string | undefined>(undefined);
  const removingRow = removing === undefined ? undefined : rows.find((row): row is GroupWordsRow => row.key === removing && row.is === "words");
  const isRemovingGone = removing !== undefined && removingRow === undefined;
  useEffect(() => {
    if (isRemovingGone) setRemoving(undefined);
  }, [isRemovingGone]);
  const [store] = useState(() => createThreadStore([]));
  const scope = useMemo<ThreadScopeValue>(
    () => ({
      store,
      trusted: false,
      can: { hold: true, report: false, remove: false },
      jump: thread.goTo,
      actions: (key) => {
        const row = latest.current.find((each) => each.id === key)?.row;
        return row?.is === "words"
          ? messageActs(row, { mayWrite, answer: thread.answer, copy: (words) => void copyThere(words, say), remove: (key) => setRemoving(key), report })
          : [];
      },
    }),
    [store, thread, mayWrite, say, report],
  );
  // a message the store then turned back never goes: its words, with whom they mentioned, go back in the box (core/chats/face `send`)
  const send = (words: string): boolean => {
    const answered = answers;
    const picked = draft.picked;
    const isTaken = group.send(words, mentionsIn(words, picked), answered?.key, () => {
      giveGroupBack(draft, words, answered, picked);
      answer(draft.answers);
      say(lostWords());
    });
    if (isTaken) {
      answer(undefined);
      draft.picked = [];
    }
    return isTaken;
  };
  const leftOut = view.members.filter((member) => member.leftOut && !member.mine && !member.gone).map((member) => memberShort(face(member.account)));
  const notes = view.isOffline ? offlineWords() : leftOutWords(leftOut);
  const mentionable = useMemo(() => view.members.filter((member) => !member.mine && !member.gone).map((member) => face(member.account)), [view.members, face]);
  const composer =
    view.sendsNot === undefined || view.sendsNot === "note" || view.sendsNot === "line" ? (
      <View>
        {view.sendsNot === undefined ? null : (
          <View style={styles.why} accessibilityLiveRegion="polite" testID={`group-waits-${view.sendsNot}`}>
            <Lines of={sendsNotWords(view.sendsNot)} />
          </View>
        )}
        <GroupComposer
          name={groupName(view.name)}
          draft={draft}
          answers={answers}
          answerer={answers === undefined || answers.mine ? undefined : memberShort(face(answers.from))}
          notes={notes}
          members={mentionable}
          steps={view.steps}
          field={field}
          onSend={send}
          onDropAnswer={() => answer(undefined)}
          onDismiss={(step) => group.dismiss(step)}
        />
      </View>
    ) : (
      <View style={styles.place} testID={`group-no-box-${view.sendsNot}`}>
        {/* a step that didn't go is said here too, where there is no box to say it over: a leave from a closed group, a rename refused */}
        <FailedSteps steps={view.steps} onDismiss={(step) => group.dismiss(step)} />
        <View style={styles.why} accessibilityLiveRegion="polite">
          <Lines of={sendsNotWords(view.sendsNot)} />
        </View>
      </View>
    );
  return (
    <ThreadFrame value={scope}>
      <GroupThreadScope value={thread}>
        <Transcript
          items={items}
          renderItem={renderRow}
          extraData={day}
          topInset={headerH}
          bottomInset={insets.bottom + ABOVE_FOOT}
          listKey={chat}
          listRef={listRef}
          knownSize={knownRowSize}
          onVisibleIdsChange={see}
          onTouched={stopJump}
          empty={items.length > 0 ? undefined : view.stand === "checking" ? <Bones /> : null}
          restsAtFoot
          composer={composer}
        />
      </GroupThreadScope>
      {removingRow === undefined ? null : (
        <Confirm
          {...removeAsked(removingRow)}
          act={t({ message: "Remove", context: "take back a message of your own" })}
          onCancel={() => setRemoving(undefined)}
          onConfirm={() => {
            setRemoving(undefined);
            if (!group.remove(removingRow.key)) say(didNotGo());
          }}
        />
      )}
    </ThreadFrame>
  );
}

const renderRow = (item: ChatItem) => <GroupRow item={item as GroupLaid} />;

/** What the confirm over Remove says: one that went goes for everyone in the group, for good; one that didn't go is just never sent. */
function removeAsked(row: GroupWordsRow): { readonly title: string; readonly body: string } {
  if (row.state === "waiting" || row.state === "failed") return removeWords(row.state, undefined);
  return { title: t`Remove for everyone?`, body: t`Nobody in the group will see it any more. This can’t be undone.` };
}

/** Tells the group how far the person has read: the newest message on the screen, while the screen is in front of an app that is too. */
function useSeen(group: OneGroup, rows: ReturnType<typeof groupRows>, chat: string): (ids: string[]) => void {
  const focused = useScreenFocused();
  const [isActive, setActive] = useState(() => AppState.currentState !== "background");
  useEffect(() => {
    const watching = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => watching.remove();
  }, []);
  // while this group is the screen in front, no alert of its is drawn (core/notifications/chat-in-front.ts), as for a chat
  useEffect(() => (focused && isActive ? holdChatInFront(chat) : undefined), [focused, isActive, chat]);
  const visible = useRef<readonly string[]>([]);
  const said = useRef<number | undefined>(undefined);
  const tell = useCallback(() => {
    if (!focused || !isActive) return;
    const seq = newestSeenSeq(rows, visible.current, said.current);
    if (seq === undefined) return;
    said.current = seq;
    group.read(seq);
  }, [focused, isActive, rows, group]);
  useEffect(tell, [tell]);
  return useCallback(
    (ids) => {
      visible.current = ids;
      tell();
    },
    [tell],
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  place: { gap: 16, paddingTop: 12, paddingBottom: 8 },
  why: { alignItems: "center", paddingHorizontal: 24, paddingBottom: 12 },
});
