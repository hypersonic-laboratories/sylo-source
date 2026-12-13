/**
 * One session on show, drawn from RS's blocks: the chat's own header over a list of rows (one row a block, ./Row.tsx), the chat's composer under it, the pictures
 * asked for as their tiles come on screen, and the file viewer. Nothing here draws a message and nothing waits under a layer: the first frame is the rows the last
 * visit kept (data/useThread.ts), and a block that arrives draws the one row it changed.
 *
 *   header (≡  name  status  ⋯)          the chat's ChatHeader, over the list
 *   rows, newest at the foot             ChatList (inverted, kept in place when a page lands above)
 *   composer                             CodeComposer, given this thread's own send and stop as props
 *
 * Opening another session is a state change of the sessions store (data/sessions.ts `open`); this view is keyed by the session, and the held rows of the last three
 * threads are kept (`heldItems`) so a switch back builds nothing new for rows that did not change.
 */

import { t } from "@lingui/core/macro";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated from "react-native-reanimated";
import { announce, haptic, useTheme } from "@/design";
import { NO_PICTURES, PictureSourceContext } from "@/features/chat/attachments/picture-source";
import type { Uploading } from "@/features/chat/attachments/staging";
import { COMPOSER_TOP_PAD } from "@/features/chat/composer-fade";
import { JumpToLatest } from "@/features/chat/JumpToLatest";
import { NOT_FOUND_SAID } from "@/features/chat/jump-to-replied";
import { LoopOwnerProvider } from "@/features/chat/loop-owner";
import { ThreadFrame } from "@/features/chat/ThreadFrame";
import type { ThreadScopeValue } from "@/features/chat/thread-scope";
import { useSelectingEnds } from "@/features/chat/use-selecting-ends";
import { useChatMax } from "@/features/chat/useChatColumn";
import { useDeskShown } from "@/features/sidechats/deskSidebar";
import { useSideChats } from "@/features/sidechats/store";
import { confirmWithPasskey } from "@/features/vault/passkey";
import type { FileLinkOpener } from "@/fx/file-link";
import { useLanguageUpdates } from "@/i18n/updates";
import { useBarInset } from "@/nav/barInset";
import { ToolbarButton, usePageSteps } from "@/nav/PageSteps";
import { RELEASE } from "@/release";
import { useSession as useAccount } from "@/session/session";
import type { TextInputInstance } from "@/ui/rn-refs";
import { CodeSwitchHere, useThisMac } from "../Banners";
import { CodeComposer } from "../CodeComposer";
import { CodeHeader } from "../CodeHeader";
import { useThreadChrome } from "../chrome";
import { createBlobPictures } from "../data/blobs";
import { listed, useUnborn } from "../data/outboxes";
import { createThreadStore, draftOf } from "../data/scopeStore";
import { remoteStateOf, useSession, useSessions } from "../data/sessions";
import { getTransport, onTransportChange } from "../data/transport";
import { useThread } from "../data/useThread";
import { EarlierNote } from "../EarlierNote";
import { FileHost, fileOpenerOf } from "../FileHost";
import { pathsNamed } from "../files";
import { openInFilesPanel, opensInPanel } from "../files-panel";
import { useOffHosts } from "../folders";
import { useGone } from "../gone";
import { harnessOf } from "../harness";
import { renameSession, useMarks } from "../marks";
import { canInterrupt, headerLine, readRefusalWords, unreadableWords } from "../model";
import { PanelDock, toggleSidePanel, useSidePanelOpen } from "../PanelDock";
import { icons, Notice } from "../Parts";
import { tasksPane, useTasksPane } from "../panel-dock";
import { awayOf, linkOf } from "../presence";
import { outputsOf, RAIL_ROOM, RAIL_WIDTH, toggleSessionRail, useSessionRail } from "../rail-state";
import { readinessWords } from "../readiness";
import { reopensOnReturn } from "../readMiss";
import { SessionRail } from "../SessionRail";
import { SessionSettingsButton, useModelWords, useSettingsOffered } from "../SessionSettings";
import { useCodeSettings } from "../settings";
import { useCode } from "../store";
import { SessionTasks } from "../TasksSheet";
import { isRunning } from "../tasks";
import { readTime, useMarkRead } from "../useMarkRead";
import { useSessionMenu } from "../useSessionMenu";
import { useSessionTasks } from "../useSessionTasks";
import { keepReaction, useWords } from "../words";
import { useAway } from "./away";
import { ChatList, type ChatListHandle } from "./ChatList";
import { HeldAllow } from "./HeldAllow";
import { chatItemOf, type ListItem, listItemsOf } from "./items";
import { sendOrKeep } from "./oldHost";
import { keepPlace, openAt } from "./place";
import { ThreadRow } from "./Row";
import { StillReading } from "./StillReading";
import { holdNewest } from "./scrollAnchor";
import { KeyboardColumn, useComposerPad } from "./ThreadColumn";
import { THREAD_GUTTER, threadMax } from "./threadMax";
import { UpdateHost } from "./UpdateHost";

const StillHeader = memo(CodeHeader);
const openDrawer = () => useSideChats.getState().setDrawer(true);

/** The rows built for the last threads seen, by session: a thread opened again finds each row that says the same as the object it had. */
const HELD_THREADS = 3;
const heldThreads = new Map<string, Map<string, ListItem>>();
export function heldItems(key: string): Map<string, ListItem> {
  const was = heldThreads.get(key);
  if (was !== undefined) {
    heldThreads.delete(key);
    heldThreads.set(key, was);
    return was;
  }
  const fresh = new Map<string, ListItem>();
  heldThreads.set(key, fresh);
  for (const old of [...heldThreads.keys()]) {
    if (heldThreads.size <= HELD_THREADS) break;
    heldThreads.delete(old);
  }
  return fresh;
}

const COMPOSER_GAP = 8;
const keyOfPending = (id: string): string => id.replace(/^pending:/, "");

/** `live`: the connection speaks the data plane. Until it does the thread is drawn from the rows the device kept, and opens nothing (it is marked `kept`). */
export const ThreadView = memo(function ThreadView({
  sessionKey,
  onOpen,
  live = true,
  focused = true,
  onEmptied,
}: {
  sessionKey: string;
  onOpen: (key: string) => void;
  live?: boolean;
  focused?: boolean;
  /** The only message of a session that was never started was put away: the screen goes back to the new-session page. */
  onEmptied?: (() => void) | undefined;
}) {
  const [attempt, setAttempt] = useState(0);
  const tryAgain = useCallback(() => setAttempt((n) => n + 1), []);
  return (
    <ThreadBody
      key={`${sessionKey}:${attempt}`}
      sessionKey={sessionKey}
      live={live}
      focused={focused}
      onOpen={onOpen}
      tryAgain={tryAgain}
      onEmptied={onEmptied}
    />
  );
});

function ThreadBody({
  sessionKey,
  live,
  focused,
  onOpen,
  tryAgain,
  onEmptied,
}: {
  sessionKey: string;
  live: boolean;
  focused: boolean;
  onOpen: (key: string) => void;
  tryAgain: () => void;
  onEmptied: (() => void) | undefined;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const chrome = useThreadChrome();
  // the connection's own list names it a moment before the sessions store has it mirrored in: the thread is drawn from either
  // a session this device made the id of is drawn from what it made until its computer lists it, and never read again after
  const made = useUnborn(sessionKey);
  const named = useSession(sessionKey);
  const session = named ?? made;
  useEffect(() => {
    if (named !== undefined && made !== undefined) listed(sessionKey);
  }, [named, made, sessionKey]);
  const gone = useGone(sessionKey, session !== undefined);
  const off = useOffHosts();
  // what is on screen is read: the sidebar's dot goes, and comes back only for what lands after it is left
  // the sidebar's dot compares the connection's list time, which the plane's own time for the session can trail by more than the list's rounding: read up to the later of the two
  useMarkRead(sessionKey, focused ? readTime(session?.at) : undefined);
  const hosts = useCode((s) => s.snapshot.hosts);
  const host = hosts.find((h) => h.id === session?.hostId);
  const hostName = host?.label ?? t`your computer`;
  const here = useThisMac(host);
  // an older Sylo on the computer cannot take a send by session id: its rows read, and the person is told to update it (gated by what it lists, never by a version)
  const oldHost = host !== undefined && host.online && host.first !== true;
  const bound = useSyncExternalStore(onTransportChange, getTransport, getTransport);
  const transport = live ? bound : undefined;
  const watched = session?.session ?? session?.key;
  const watchKey = useMemo(() => (session && watched !== undefined ? { hostId: session.hostId, session: watched } : undefined), [session?.hostId, watched]);
  // a session its computer lists and does not read is told in a notice and opened on no stream
  const unreadable = session?.readable === false;
  const companion = useAccount((s) => s.chat?.getSnapshot().isCompanion === true);
  const online = host?.online === true;
  const thread = useThread(unreadable ? undefined : watchKey, { transport, host: host?.label, hostOnline: online, live, allow: allowOf, companion, onEmptied });

  // the computer that was away comes back while the thread says so: the thread is opened again, as Try again would
  const wasOnline = useRef(online);
  const refusedWith = thread.refusal?.code;
  useEffect(() => {
    const back = online && !wasOnline.current;
    wasOnline.current = online;
    if (reopensOnReturn(back, refusedWith)) tryAgain();
  }, [online, refusedWith, tryAgain]);

  const state = session ? (thread.stream ? remoteStateOf(thread.stream.state) : session.state) : "ended";
  const canStop = canInterrupt(state, session?.run) || thread.stopping;

  // the list items: one per row, kept while the row says the same (an object that did not change draws nothing)
  const seenAt = useRef(new Map<string, number>());
  const atOf = useCallback((id: string) => {
    let at = seenAt.current.get(id);
    if (at === undefined) {
      at = Date.now();
      seenAt.current.set(id, at);
    }
    return at;
  }, []);
  // the reactions the person gave here: theirs alone, kept on this device and never sent (the program has no one to read them)
  const reacted = useWords((s) => s.runs[sessionKey]?.reacted);
  const items = useMemo(() => {
    const held = heldItems(sessionKey);
    const built = listItemsOf(thread.rows, held, Date.now(), atOf, reacted);
    held.clear();
    for (const it of built) held.set(it.id, it);
    return built;
  }, [thread.rows, sessionKey, atOf, reacted]);

  // the pictures: asked for as their tiles come on screen, one ask each (data/blobs.ts)
  const pictures = useMemo(() => createBlobPictures(transport, watchKey), [transport, watchKey]);
  useEffect(() => () => pictures.dispose(), [pictures]);
  useMemo(() => {
    for (const it of items) for (const a of it.atts) pictures.note(a.ref, a.att);
  }, [items, pictures]);

  const sessionNow = useRef(session);
  sessionNow.current = session;
  // the store the chat's bubbles read, and what a row can do about a message
  // seeded with the first build: a store filled after mount made every row that reads it draw twice before the first paint
  const [store] = useState(() =>
    createThreadStore([...items].reverse().map(chatItemOf), (turn, reaction) => {
      const now = sessionNow.current;
      if (now !== undefined) keepReaction(sessionKey, now.hostId, turn, reaction);
    }),
  );
  useSelectingEnds(store);
  const working = thread.rows.find((r) => r.kind === "assistant" && r.streaming)?.id ?? null;
  const link = linkOf(host);
  const seeded = useRef(true);
  useLayoutEffect(() => {
    if (seeded.current) {
      seeded.current = false;
      store.setState({ activeTurnId: working, canStop, link });
      return;
    }
    store.setState({ items: [...items].reverse().map(chatItemOf), activeTurnId: working, canStop, link });
  }, [store, items, working, canStop, link]);

  const listRef = useRef<ChatListHandle>(null);
  const { away, fresh, onPinnedChange: onAway } = useAway(items[0]?.id);
  // A reader up the thread is shown the list as it was when they left it: a working session's arrivals (and the oldest rows it drops) would each be a scroll-offset
  // correction, moving the scroll indicator several times a second under a still page (scrollAnchor.ts, holdNewest).
  const leftAs = useRef<ListItem[] | null>(null);
  const drawn = useMemo(() => {
    if (!away) {
      leftAs.current = null;
      return items;
    }
    leftAs.current ??= items;
    return holdNewest(leftAs.current, items, (l) => l.id);
  }, [away, items]);
  // where the session is left is kept (./place.ts): up the thread the row at the top of the view, at the foot nothing
  const trimToTail = thread.trimToTail;
  const onPinnedChange = useCallback(
    (pinned: boolean) => {
      if (pinned) keepPlace(sessionKey, null);
      if (pinned) trimToTail();
      onAway(pinned);
    },
    [onAway, sessionKey, trimToTail],
  );
  const onPlace = useCallback((row: string) => keepPlace(sessionKey, row), [sessionKey]);
  // opened where it was left, once the list holds that row; the reader's own scroll after that is theirs
  const [anchor, setAnchor] = useState<{ key: string; at: number } | null>(null);
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    const row = openAt(sessionKey, items);
    if (row === undefined) return;
    restored.current = true;
    setAnchor({ key: row, at: Date.now() });
  }, [items, sessionKey]);
  const toLatest = useCallback(() => listRef.current?.scrollToBottom(true), []);
  const field = useRef<TextInputInstance | null>(null);
  // a wide window opens a file link in the Files panel beside the thread, as a tab; a phone, as a page of its own. A picture goes to the lightbox at every width unless the person chose the panel
  const filesWide = usePageSteps();
  const picturesInPanel = useCodeSettings((s) => s.picturesInPanel);
  // a bare file name in a reply may be a file this session wrote or read in another folder than its own: the paths its rows hold are asked after the session's folder
  const openFile = useMemo<FileLinkOpener>(() => {
    const plain = fileOpenerOf(() => sessionNow.current);
    return (path, from, options) => {
      const hints = pathsNamed(latest.current.rows, path);
      const asked = hints.length === 0 ? options : { ...options, hints };
      if (!opensInPanel(path, asked, { wide: filesWide, picturesInPanel })) return plain(path, from, asked);
      const of = sessionNow.current;
      if (of !== undefined) openInFilesPanel(of, path, from, asked);
    };
  }, [filesWide, picturesInPanel]);
  const draft = useMemo(() => draftOf(sessionKey), [sessionKey]);
  const programLabel = harnessOf(session?.harness).label;
  const latest = useRef(thread);
  latest.current = thread;
  const focusComposer = useCallback(() => requestAnimationFrame(() => field.current?.focus()), []);
  // a session made here: the person was typing on the page before it, and goes on
  useEffect(() => {
    if (made !== undefined) focusComposer();
    // once, as the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);
  const scope = useMemo<ThreadScopeValue>(
    () => ({
      store,
      trusted: false,
      draft,
      openFile,
      resend: (id) => latest.current.retry(keyOfPending(id)),
      discard: (id) => latest.current.discard(keyOfPending(id)),
      passive: true,
      agent: programLabel,
      chat: sessionKey,
      can: { hold: true, report: false, remove: false },
      jump: () => {
        haptic("warning");
        announce(NOT_FOUND_SAID());
      },
      focusComposer,
    }),
    [store, draft, openFile, programLabel, sessionKey, focusComposer],
  );

  // the composer takes this thread's own send and stop as props (CodeComposer's `plane`); it reads a boolean of the rows, not the rows, so a block that lands leaves it be
  const retrying = thread.rows.some((r) => r.kind === "user" && r.failed === true);
  const plane = useMemo(
    () => ({
      send: (text: string, attached?: readonly string[], uploading?: Uploading) => {
        sendOrKeep(oldHost, text, draft, () => {
          void latest.current.send(text, attached ? [...attached] : undefined, uploading);
          listRef.current?.scrollToBottom(true);
        });
      },
      stop: () => {
        const now = sessionNow.current;
        const source = useCode.getState().source;
        if (!now || !source) return;
        latest.current.markStopping();
        void source.interrupt(now);
      },
      refusal: thread.refusal,
      loaded: thread.phase === "ready",
      retrying,
      holds: oldHost,
    }),
    [thread.refusal, thread.phase, retrying, oldHost, draft],
  );
  const barInset = useBarInset();
  const colMax = useChatMax();
  const padLift = useComposerPad(chrome.bottomInset || 12, (chrome.bottomInset || 12) - (chrome.bottomInset - COMPOSER_GAP));

  const marks = useMarks((s) => s.marks);
  const sidebarShown = useDeskShown();
  const otherNeedsYou = useSessions((s) => s.order.some((k) => k !== sessionKey && s.byKey[k]?.state === "asking"));
  const [sheet, setSheet] = useState<"settings" | undefined>(undefined);
  // another session opens none of them
  useEffect(() => setSheet(undefined), [sessionKey]);
  const settingsOffered = useSettingsOffered(sessionKey, session, hostName);
  const [tasksOpen, setTasksOpen] = useState(false);
  // a wide window: the toolbar's list button shows the session rail beside the thread, and a task pressed there opens the Background tasks panel beside the rail
  const wide = usePageSteps();
  // the rail steps aside while the page is too narrow to keep the thread a column beside it (a panel open beside the page); it comes back with the room
  const [pageW, setPageW] = useState(0);
  const railFits = pageW === 0 || pageW - RAIL_WIDTH >= RAIL_ROOM;
  const railOpen = useSessionRail((s) => s.open) && wide && railFits;
  // with no room for it beside the thread, the toolbar's button shows the rail as a card over the thread, until a press elsewhere
  const [railPop, setRailPop] = useState(false);
  const railCard = railPop && wide && !railFits;
  useEffect(() => {
    if (railFits) setRailPop(false);
  }, [railFits]);
  const closeRailCard = useCallback(() => setRailPop(false), []);
  // a wide window's Background tasks: a pane of the session's right-hand panel (./PanelDock.web.tsx), for this session alone
  const tasksPaneOpen = useTasksPane((s) => s.open && s.sessionKey === sessionKey);
  const tasks = useSessionTasks(
    useCode((s) => s.source),
    session,
    thread.stream?.tasks,
    // the rail shows the running ones' times: it reads as the open panel does
    tasksOpen || tasksPaneOpen || railOpen || railCard,
    live,
    focused,
  );
  const openSettings = useCallback(() => setSheet("settings"), []);
  const closeSheet = useCallback(() => setSheet(undefined), []);
  // a wide window's toolbar: the name edits where it stands, and the options' Rename opens that field (a phone keeps the dialog)
  const [renameSignal, setRenameSignal] = useState(0);
  const renameHere = useCallback(() => setRenameSignal((n) => n + 1), []);
  const renameTo = useCallback(
    (typed: string) => {
      if (session) renameSession(session, typed);
    },
    [session],
  );
  const options = useSessionMenu(session, hostName, {
    onSettings: session && settingsOffered ? openSettings : undefined,
    onRenameHere: wide ? renameHere : undefined,
  });
  // the sheet takes the keyboard with it: whether it was up when the name was pressed is what the field is focused again for once the sheet shuts
  const keyboardWasUp = useRef(false);
  const openOptions = useCallback(
    (frame: Parameters<typeof options.open>[0]) => {
      keyboardWasUp.current = KeyboardController.isVisible();
      options.open(frame);
    },
    [options.open],
  );
  // one object while the sheet stays as it is, so the memoized sheets are not drawn again for every block that lands
  const settingsOpen = sheet === "settings";
  const settingsShown = useMemo(
    () => ({ open: settingsOpen, onOpen: openSettings, onClose: closeSheet, keyboardWasUp }),
    [settingsOpen, openSettings, closeSheet],
  );
  const anyRunning = tasks.some(isRunning);
  const tasksRunning = tasks.filter(isRunning).length;
  const composerPlane = useMemo(() => ({ ...plane, tasksRunning }), [plane, tasksRunning]);
  const sidePanelOn = useSidePanelOpen(sessionKey);
  const tasksControl = useMemo(
    () =>
      wide ? (
        <>
          <ToolbarButton
            icon="tasks"
            label={railOpen || railCard ? t`Hide session rail` : t`Show session rail`}
            expanded={railOpen || railCard}
            dot={anyRunning && !railOpen && !railCard}
            onPress={railFits ? toggleSessionRail : () => setRailPop((v) => !v)}
            testID="session-rail-toggle"
          />
          {sidePanelOn ? null : (
            <ToolbarButton icon="side" label={t`Show side panel`} onPress={() => toggleSidePanel(sessionNow.current)} testID="side-panel-toggle" />
          )}
        </>
      ) : (
        <SessionTasks sessionKey={sessionKey} tasks={tasks} onOpen={setTasksOpen} />
      ),
    [wide, railOpen, railCard, railFits, anyRunning, sessionKey, tasks, sidePanelOn],
  );
  const openTasksPanel = useCallback((pick?: string) => tasksPane.open(sessionKey, pick), [sessionKey]);
  const outputs = useMemo(() => (railOpen || railCard ? outputsOf(thread.rows) : []), [railOpen, railCard, thread.rows]);
  const modelWords = useModelWords(sessionKey, session);
  // the rail says how the computer stands while it is away, in the picker's own word (../readiness.ts)
  const hostAway = awayOf(host);
  const hostStatus =
    hostAway === undefined
      ? undefined
      : readinessWords(
          hostAway === "no_answer" ? { kind: "no_answer" } : { kind: host?.asleep === true ? "asleep" : "offline", since: undefined },
          hostName,
          Date.now(),
        ).status;
  const sheets = session ? <SessionSettingsButton sessionKey={sessionKey} session={session} hostName={hostName} field={field} shown={settingsShown} /> : null;

  const renderItem = useCallback(
    (l: ListItem) => (
      <View style={[styles.column, { maxWidth: threadMax(colMax) }]}>
        <ThreadRow l={l} />
      </View>
    ),
    [colMax],
  );
  const keyExtractor = useCallback((l: ListItem) => l.id, []);
  const top = useMemo(() => <View style={{ height: chrome.headerH + 8 }} />, [chrome.headerH]);
  const foot = useMemo(() => <View style={{ height: 12 }} />, []);

  if (!session) {
    // not named yet (a start before the list that names its run, a list asked again): the canvas holds until the computer has really answered without it
    if (!gone) return <View style={styles.fill} />;
    return (
      <View style={[styles.fill, { paddingTop: chrome.insets.top + 56 }]}>
        <Notice icon={icons.chat} title={t`That session isn’t here`} line={t`It may be older than 7 days, or on a computer that isn’t linked.`} />
      </View>
    );
  }
  // the computer lists this session and does not read it (Remote is off there, a place macOS guards, not shared): the notice says what to do, with no rows and no composer
  const unreadableNow = session.readable === false;
  if (unreadableNow || (thread.phase === "error" && thread.refusal)) {
    const unread = unreadableNow ? unreadableWords(session, off.has(session.hostId), hostName, here) : undefined;
    const words = unread ?? readRefusalWords(thread.refusal?.code ?? "", thread.refusal?.detail, hostName);
    return (
      <View style={styles.fill}>
        <View style={[styles.fill, { paddingTop: chrome.headerH }]}>
          <Notice
            icon={icons.computer}
            title={words.title}
            line={words.line}
            action={unread ? undefined : t`Try again`}
            onAction={unread ? undefined : tryAgain}
            below={unread && off.has(session.hostId) && here ? <CodeSwitchHere /> : undefined}
          />
        </View>
        <CodeHeader
          name={marks[sessionKey]?.name ?? session.title}
          line={headerLine({ harness: session.harness, state }, hostName)}
          veil={false}
          onMenu={RELEASE.chat.sideChats && !sidebarShown ? openDrawer : undefined}
          menuNeedsYou={otherNeedsYou}
          onPill={openOptions}
          onLayout={chrome.onHeaderLayout}
        />
        {options.menu}
      </View>
    );
  }
  return (
    <PictureSourceContext.Provider value={pictures ?? NO_PICTURES}>
      <View style={[styles.fill, styles.row]} onLayout={(e) => setPageW(e.nativeEvent.layout.width)}>
        <View style={styles.fill}>
          <ThreadFrame value={scope}>
            <LoopOwnerProvider owner={working}>
              <KeyboardColumn style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
                <View style={styles.fill}>
                  <ChatList
                    ref={listRef}
                    data={drawn}
                    keyExtractor={keyExtractor}
                    renderItem={renderItem}
                    ListFooterComponent={top}
                    ListHeaderComponent={foot}
                    hasOlder={thread.hasOlder}
                    loadingOlder={thread.loadingOlder}
                    olderFailed={thread.olderFailed}
                    onNearOldest={thread.loadOlder}
                    onPinnedChange={onPinnedChange}
                    onPlace={onPlace}
                    anchor={anchor}
                  />
                  {/* in the rows' area only: the composer, with a pending approval above it, is never under the bones */}
                  {thread.phase === "loading" && items.length === 0 && !thread.refusal ? <StillReading host={hostName} top={chrome.headerH + 8} /> : null}
                  <View style={styles.jump} pointerEvents="box-none">
                    <JumpToLatest visible={away && items.length > 0} fresh={fresh} onPress={toLatest} />
                  </View>
                </View>
                <Animated.View style={[styles.composerPad, { maxWidth: threadMax(colMax) }, Platform.OS === "ios" && { paddingHorizontal: barInset }, padLift]}>
                  <View>
                    {thread.held ? <HeldAllow hostName={hostName} onAllow={thread.allow} companion={companion} /> : null}
                    {oldHost ? <UpdateHost hostName={hostName} /> : null}
                    <CodeComposer
                      sessionKey={sessionKey}
                      session={session}
                      hostName={hostName}
                      state={state}
                      canStop={canStop}
                      field={field}
                      toLatest={toLatest}
                      onOpen={onOpen}
                      plane={composerPlane}
                    />
                  </View>
                </Animated.View>
              </KeyboardColumn>
            </LoopOwnerProvider>
          </ThreadFrame>
        </View>
        {railOpen || railCard ? (
          <SessionRail
            top={chrome.headerH}
            {...(railCard ? { onDismiss: closeRailCard } : {})}
            hostName={hostName}
            hostStatus={hostStatus}
            program={programLabel}
            folder={session.folder}
            model={modelWords}
            onModel={settingsOffered ? openSettings : undefined}
            outputs={outputs}
            tasks={tasks}
            openFile={openFile}
            onOpenTask={openTasksPanel}
          />
        ) : null}
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {items.length > 0 && (thread.loadingOlder || thread.olderFailed) ? (
            <EarlierNote failing={thread.olderFailed && !thread.loadingOlder} top={chrome.headerH + 8} />
          ) : null}
          <StillHeader
            name={marks[sessionKey]?.name ?? session.title}
            line={headerLine({ harness: session.harness, state }, hostName)}
            veil={items.length > 0}
            onMenu={RELEASE.chat.sideChats && !sidebarShown ? openDrawer : undefined}
            menuNeedsYou={otherNeedsYou}
            onPill={openOptions}
            onRename={wide ? renameTo : undefined}
            renameSignal={renameSignal}
            tasks={tasksControl}
            tasksPanel={wide ? openTasksPanel : undefined}
            onLayout={chrome.onHeaderLayout}
          />
          {options.menu}
          {sheets}
          {wide ? <PanelDock session={session} tasks={tasks} host={host} /> : null}
        </View>
        <FileHost session={session} openFile={openFile} />
      </View>
    </PictureSourceContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row" },
  column: { width: "100%", alignSelf: "center" },
  jump: { position: "absolute", bottom: 0, start: 0, end: 0, alignItems: "center" },
  composerPad: { paddingHorizontal: THREAD_GUTTER, paddingTop: COMPOSER_TOP_PAD, width: "100%", alignSelf: "center" },
});

/**
 * Allow: the person's passkey confirmation first (a tap is none), then the frame that lets the computer's Claude accept messages from other sessions. The frame is never
 * sent without the confirmation; a device that cannot confirm sends nothing and the message stays held.
 */
async function allowOf(hostId: string): Promise<boolean> {
  const reason = t`Allow messages from Sylo to reach your Claude Code`;
  if ((await confirmWithPasskey(reason)) !== "ok") return false;
  const out = await useCode.getState().source?.allowPeers?.(hostId);
  return out?.ok === true;
}
