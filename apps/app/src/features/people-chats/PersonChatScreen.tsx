/**
 * A chat with a person: their name and photo over the messages, the messages, and the box. It is the chat with your Sylo's own list (features/chat/Transcript:
 * it opens at the newest message, follows its end, rides the keyboard, and older messages come in over the top without a jump) with rows of its own, in a
 * scope of its own, so nothing here reaches your Sylo's chat and nothing of your Sylo's is offered here.
 *
 * Report stands under Copy on a held message of theirs, and with Block on the ⋯ over the chat. Report opens the report sheet, which shows what would go and
 * sends it only with the person's okay; Block asks once, and the chat leaves the list (the chats spec, rules 25 and 35).
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatRow, Chats, OneChat, WordsRow } from "@/core/chats/face";
import { useOneChat, useReach } from "@/core/chats/use-chats";
import { holdChatInFront } from "@/core/notifications/chat-in-front";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import { announce, useScreenFocused, useTheme } from "@/design";
import { copyMessageWords } from "@/features/chat/copy-message";
import type { ChatListHandle } from "@/features/chat/follow-pin";
import { knownRowSize, useHeldRows } from "@/features/chat/held-rows";
import { useKeepPlace } from "@/features/chat/scroll-history";
import type { ChatItem } from "@/features/chat/store";
import { ThreadFrame } from "@/features/chat/ThreadFrame";
import { Transcript } from "@/features/chat/Transcript";
import type { ThreadScopeValue } from "@/features/chat/thread-scope";
import { createThreadStore } from "@/features/chat/thread-store";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { popOr } from "@/nav/PageTop";
import { useSession } from "@/session/session";
import type { TextInputInstance } from "@/ui/rn-refs";
import { Toast } from "@/ui/Toast";
import { PEOPLE_WORDS } from "../people/people-words";
import { ChatMenu } from "./ChatMenu";
import { BlockConfirm, Bones, FirstMessage, InBoxPlace, NotYetPlace, RemoveConfirm } from "./ChatParts";
import { type ChatMenuItem, chatActs, chatMenuItems, didNotGo } from "./chat-acts";
import { accountOf, CHATS_HREF } from "./chat-address";
import { useChatPeople } from "./chat-people";
import { blockElsewhereWords, fullName, lostWords, offlineWords, waitsWords } from "./chat-words";
import { useDeskFocus } from "./desk-pane";
import { groupsFollowPeople } from "./groups-follow-people";
import { useListedState } from "./listed-state";
import { messageActs } from "./message-acts";
import { PersonComposer } from "./PersonComposer";
import { type HeadPerson, PersonHeader } from "./PersonHeader";
import { PersonRow } from "./PersonRow";
import { draftFor, giveBack } from "./person-draft";
import { type PersonThread, PersonThreadScope } from "./person-thread";
import { newestSeen } from "./seen";
import { createThreadRows, type LaidItem, layRow, type ThreadItem } from "./thread-rows";
import { useChatsLock } from "./use-chats-lock";
import { useDayNow } from "./use-day";
import { useJump } from "./use-jump";
import { useOlder } from "./use-older";

/** The room between the box and the window's foot (pt), as the chat with your Sylo keeps it over its bar. */
const ABOVE_FOOT = 8;
/** Where a note stands over the window's foot (pt): clear of the box at one line. */
const NOTE_ROOM = 84;
const WEB = Platform.OS === "web";

/** The words to the clipboard. A phone says so itself; the web shows it, and a copy that didn't land is said on both. */
const copyThere = (words: string, say: (words: string) => void) =>
  copyMessageWords(words, { write: writeDeviceClipboard, announce, say: (note) => say(note.words), isWeb: WEB }, true);

export function PersonChatScreen() {
  const { id = "" } = useLocalSearchParams<{ id?: string }>();
  const chats = useSession((s) => s.chats);
  const people = useChatPeople();
  const account = chats === undefined ? undefined : accountOf(chats, id, people);
  const contact = account === undefined ? undefined : people.of(account);
  // no chats here, or an address that names none of them (an old link, a contact that is gone): the list, or the app itself
  const isNowhere = chats === undefined || (account === undefined && people.isRead);
  useEffect(() => {
    if (isNowhere) router.replace(chats === undefined ? ("/chat" as Href) : CHATS_HREF);
  }, [isNowhere, chats]);
  // the sheet is handed this chat's address and the row's key, never an account id (./chat-address.ts), and finds both itself
  const report = useCallback(
    (key?: string) => router.push({ pathname: "/report-person", params: { chat: id, ...(key === undefined ? {} : { message: key }) } }),
    [id],
  );
  const links = useSession((s) => s.links);
  if (chats === undefined || account === undefined) return null;
  const block = contact === undefined || links === undefined ? undefined : () => links.block(contact.id);
  return (
    <PersonChat
      key={account}
      chats={chats}
      person={{ account, name: contact?.name, photo: contact?.photo }}
      page={contact === undefined ? undefined : `people/${encodeURIComponent(contact.id)}`}
      report={report}
      block={block}
    />
  );
}

/**
 * The chat as drawn for one person; the screen above finds who that is. `page` is their contact's Settings page, none for one who isn't a contact any more.
 * `report` opens the report sheet, of the row whose key it is given or of the person; `block` blocks them as a contact, none for one who isn't.
 */
export function PersonChat({
  chats,
  person,
  page,
  now,
  report,
  block,
}: {
  chats: Chats;
  person: HeadPerson;
  page: string | undefined;
  now?: () => number;
  report?: ((key?: string) => void) | undefined;
  block?: (() => Promise<{ readonly ok: boolean }>) | undefined;
}) {
  useLanguageUpdates();
  const open = useOneChat(chats, person.account);
  // a contact whose app never made keys for chats can't be written to, whatever the chat says (core/chats/face `reach`)
  const isNotYet = useReach(chats, person.account) === "not_yet";
  const { colors } = useTheme();
  const listed = useListedState(chats, person.account);
  const [menu, setMenu] = useState<RowFrame | null>(null);
  const [headerH, onHeaderLayout] = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState<string | null>(null);
  const acts = chatActs(chats, person.account, setNote);
  const name = person.name;
  const isAlone = open?.view.isEmpty === true && open.view.writing.may && !isNotYet;
  const [isBlocking, setBlocking] = useState(false);
  const [isBlockBusy, setBlockBusy] = useState(false);
  // a browser blocks nobody (the chats spec, rule 55.4; the people spec, rule 51), whatever it is handed: its menu says where that is done instead
  const isBrowser = chats.isBrowser === true;
  const items: ChatMenuItem[] = chatMenuItems(listed, {
    mute: acts.mute,
    hide: acts.hide,
    page: page === undefined ? undefined : () => openSettingsPage(page),
    report: report === undefined ? undefined : () => report(),
    block: block === undefined || isBrowser ? undefined : () => setBlocking(true),
  });
  const confirmBlock = () => {
    if (block === undefined || isBrowser || isBlockBusy) return;
    setBlockBusy(true);
    void block()
      .catch(() => ({ ok: false }))
      .then((answer) => {
        setBlockBusy(false);
        setBlocking(false);
        if (!answer.ok) {
          setNote(didNotGo());
          return;
        }
        // nobody is told: the chat leaves the list, and the screen goes back to it; in the person's groups their messages fold
        groupsFollowPeople(chats);
        announce(PEOPLE_WORDS.blocked(fullName(name)), { shownIn: "live-region" });
        popOr(CHATS_HREF)();
      });
  };
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="person-chat">
      {open === undefined ? null : (
        <Messages
          chats={chats}
          chat={open.chat}
          view={open.view}
          person={person}
          isNotYet={isNotYet}
          headerH={headerH}
          say={setNote}
          now={now}
          report={report}
        />
      )}
      <PersonHeader
        person={person}
        isAlone={isAlone}
        onBack={popOr(CHATS_HREF)}
        onPerson={page === undefined ? undefined : () => openSettingsPage(page)}
        onMore={items.length === 0 ? undefined : setMenu}
        onLayout={onHeaderLayout}
      />
      <Toast message={note} onDone={() => setNote(null)} bottom={insets.bottom + NOTE_ROOM} />
      {menu === null ? null : (
        <ChatMenu
          label={t`Options for ${fullName(name)}`}
          at={menu}
          items={items}
          {...(isBrowser ? { note: blockElsewhereWords() } : {})}
          onClose={() => setMenu(null)}
        />
      )}
      {isBlocking ? <BlockConfirm name={name} busy={isBlockBusy} onCancel={() => setBlocking(false)} onConfirm={confirmBlock} /> : null}
    </View>
  );
}

function useHeaderHeight(): [number, (event: LayoutChangeEvent) => void] {
  const insets = useSafeAreaInsets();
  // until it is measured: the disc, its name and their air, so the first messages don't move when it is
  const [height, setHeight] = useState(insets.top + 100);
  return [height, useCallback((event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height), [])];
}

function Messages({
  chats,
  chat,
  view,
  person,
  isNotYet,
  headerH,
  say,
  now: clock,
  report,
}: {
  chats: Chats;
  chat: OneChat;
  view: OneChat["view"];
  person: HeadPerson;
  /** Their app never made keys for chats: nothing can be written to them yet. */
  isNotYet: boolean;
  headerH: number;
  /** A short note over the box: what was asked for and didn't happen. */
  say: (words: string) => void;
  now: (() => number) | undefined;
  /** Opens the report sheet of a row of theirs. */
  report: ((key?: string) => void) | undefined;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const name = person.name;
  const day = useDayNow(clock);
  const [rows] = useState(createThreadRows);
  const all = useMemo(() => rows.items(view.rows), [rows, view.rows]);
  // a page of older messages is measured off the screen, then goes in over the top at the heights it has (features/chat/held-rows)
  const { shown, held, measure, onMeasured } = useHeldRows(all, person.account);
  const items = useMemo(() => rows.lay(shown, day), [rows, shown, day]);
  const isHeld = held > 0;
  const seeOlder = useOlder(() => chat.older(), { rows: shown, before: view.before, isHeld });
  // a short chat stands on the box, and only once nothing can land above it: the list pads its rows down for that, which a page going in would undo under them
  const keepPlace = useKeepPlace(view.before === "reading" || isHeld);
  const see = useSeen(chat, view.rows, person.account);
  const onVisible = useCallback(
    (ids: string[]) => {
      seeOlder(ids);
      see(ids);
    },
    [seeOlder, see],
  );

  const listRef = useRef<ChatListHandle>(null);
  const field = useRef<TextInputInstance>(null);
  const draft = draftFor(chats, person.account);
  const [answers, setAnswers] = useState<WordsRow | undefined>(draft.answers);
  const answer = useCallback(
    (row: WordsRow | undefined) => {
      draft.answers = row;
      setAnswers(row);
    },
    [draft],
  );
  const mayWrite = view.writing.may && !isNotYet;
  // a browser whose key page is locked: Unlock where the box was (./browser-lock.ts)
  const lock = useChatsLock(chats);
  // the desktop window: the box takes the typing as the chat opens in the main column (./desk-pane.ts)
  const isFocused = useScreenFocused();
  useDeskFocus(field, mayWrite, isFocused);
  const latest = useRef(items);
  latest.current = items;
  const { goTo, stop: stopJump } = useJump(listRef, latest, { hasMore: view.before !== "none", headerH });
  const thread = useMemo<PersonThread>(
    () => ({
      name,
      mayWrite,
      answer(row) {
        answer(row);
        field.current?.focus();
      },
      retry: (key) => chat.retry(key),
      goTo,
    }),
    [name, mayWrite, answer, chat, goTo],
  );
  // Remove goes for everyone and can't be undone, so it asks once first, as the Sylo chat's Delete does
  // kept by key and read fresh from the chat, so what the confirm asks follows the message while it is open (sending, then sent); gone, the confirm goes too
  const [removing, setRemoving] = useState<string | undefined>(undefined);
  const removingRow = removing === undefined ? undefined : view.rows.find((row): row is WordsRow => row.key === removing && row.is === "words");
  // once the row is gone the key goes too, so a re-read that brings the same key back as words never opens the confirm again by itself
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
    [store, thread, mayWrite, chat, say, report],
  );

  // a message the store then turned back never goes: its words go back in the box, and the person is told (core/chats/face `send`)
  const send = (words: string): boolean => {
    const answered = answers;
    const isTaken = chat.send(words, answered?.key, () => {
      giveBack(draft, words, answered);
      answer(draft.answers);
      say(lostWords());
    });
    if (isTaken) answer(undefined);
    return isTaken;
  };
  const { writing } = view;
  const notes = !writing.may ? [] : writing.waits !== undefined ? waitsWords(writing.waits, name) : view.isOffline ? offlineWords() : [];
  const composer = isNotYet ? (
    <NotYetPlace name={name} />
  ) : writing.may ? (
    <PersonComposer name={name} draft={draft} answers={answers} notes={notes} field={field} onSend={send} onDropAnswer={() => answer(undefined)} />
  ) : (
    <InBoxPlace why={writing.why} name={name} onInvite={() => openSettingsPage("people")} lock={lock} />
  );
  const renderHeld = useCallback(
    (item: ChatItem, prev: ChatItem | undefined) => (
      <PersonRow item={prev === undefined ? layRow([item as ThreadItem], 0, day) : layRow([prev as ThreadItem, item as ThreadItem], 1, day)} />
    ),
    [day],
  );
  return (
    <ThreadFrame value={scope}>
      <PersonThreadScope value={thread}>
        <Transcript
          items={items}
          renderItem={renderRow}
          extraData={day}
          topInset={items.length === 0 ? insets.top : headerH}
          bottomInset={insets.bottom + ABOVE_FOOT}
          listKey={person.account}
          listRef={listRef}
          keepPlace={keepPlace}
          held={isHeld ? { rows: measure, render: renderHeld, onSize: onMeasured } : undefined}
          knownSize={knownRowSize}
          onVisibleIdsChange={onVisible}
          onTouched={stopJump}
          empty={
            items.length > 0 ? undefined : view.isEmpty ? (
              mayWrite ? (
                <FirstMessage person={person} isBrowser={chats.isBrowser === true} />
              ) : null
            ) : view.isOffline || !writing.may ? null : (
              <Bones />
            )
          }
          restsAtFoot={view.before === "none" && !keepPlace}
          composer={composer}
        />
      </PersonThreadScope>
      {removingRow === undefined ? null : (
        <RemoveConfirm
          row={removingRow}
          name={name}
          onCancel={() => setRemoving(undefined)}
          onConfirm={() => {
            setRemoving(undefined);
            chat.remove(removingRow.key);
          }}
        />
      )}
    </ThreadFrame>
  );
}

/** The one renderer of every row, the same for the chat's whole life: a row is drawn again when its own item is another, and for nothing else. */
const renderRow = (item: ChatItem) => <PersonRow item={item as LaidItem} />;

/**
 * Tells the chat how far the person has read: the newest message of theirs on the screen, while the screen is the one in front of an app that is too. For as
 * long as it is, no alert of this chat's is drawn (core/notifications/chat-in-front.ts).
 */
function useSeen(chat: OneChat, rows: readonly ChatRow[], account: string): (ids: readonly string[]) => void {
  const focused = useScreenFocused();
  const [isActive, setActive] = useState(() => AppState.currentState !== "background");
  useEffect(() => {
    const watching = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => watching.remove();
  }, []);
  useEffect(() => (focused && isActive ? holdChatInFront(account) : undefined), [focused, isActive, account]);
  const visible = useRef<readonly string[]>([]);
  const said = useRef<string | undefined>(undefined);
  const tell = useCallback(() => {
    if (!focused || !isActive) return;
    const key = newestSeen(rows, visible.current, said.current);
    if (key === undefined) return;
    said.current = key;
    chat.read(key);
  }, [focused, isActive, rows, chat]);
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
});
