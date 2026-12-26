/**
 * Chat (the core thread + the Work Ledger).
 *
 * DESIGN INTENT
 *  1. The most-used surface: calm, fast, exquisite. Black canvas, no wash once there's a conversation;
 *     craft lives in the content, chrome stays native and quiet (glass only on the composer and one circle).
 *  2. Texting someone: your words are blue bubbles, Sylo's are faint grey ones (body 17/22), and
 *     nothing sits under them; holding one gives reactions, Reply, Copy, Select, Share and Report.
 *  3. Work is watchable, then becomes a receipt in the same place: the ledger ticks honestly from step
 *     events (StepMark, shimmer on the live line, ink settling on finished ones, sub-actions, letter discs)
 *     and folds on `settle` into "Worked 27s · 6 steps · 3 sites". That fold is the screen's one spell.
 *  4. One loop at a time: typing wave → ledger shimmer (or the header line when the ledger
 *     is offscreen) → the hedgehog's idle life. One light: the composer comet while Sylo works.
 *  5. A chat log: your message lands at the end and the reply grows under it; the list ends at the last message.
 *  6. Motion only from tokens; tens-per-day things ≤ 250 ms; typing, scrolling and streaming never animate
 *     beyond the 180 ms ink veil on new words. Nothing user-visible is faked: times come from events.
 *  7. Nothing is sent for you: starters fill the composer, you press send.
 *  8. Facts become objects: the flights are dealt from the hedgehog's paws onto the table,
 *     the pick lands last and carries the one moving light; choosing steps the others back.
 *  9. Money is a deliberate act: one last look at exactly what, where and how much, a slide that
 *     traces the shield around the amount and turns the key at 92%, then Face ID; the card becomes its
 *     receipt in the same place. "Not now" is as big and as easy; the hedgehog only guards, still.
 * 10. One spell at a time: the ledger folds, THEN the cards are dealt; the approval waits for its fold.
 *
 * 11. Chat is a tab: the composer floats 8 pt above the tab bar (its inset comes from the
 *     safe area, which includes the bar; never a hard-coded bar height) and rides the keyboard, which
 *     covers the bar; the bar is never hidden. The presence accessory is hidden here: the composer IS Ask.
 *
 * Dev (headless): /chat?state=empty|first|draft|composing|multiline|working-draft|ledger-running|ledger-done
 *   |ledger-open|stopped|failed|failed-slow|failed-snag|long|jump|new-chat|cards|picked|approval|booked|declined
 *   |remember|remember-quiet|remember-off|remember-leave|remember-undone (a "Remember that …" by your
 *   choices in Mepedia → What Sylo keeps) |ways ("I prefer window seats …": into Your ways)
 *   |reactions|react-bar (your like on Sylo's answer and Sylo's heart on your thanks; `react-bar` raises the bar)
 *   |delete-menu (two messages in Sylo's record, each with Delete in its menu; the confirm removes it) |delete-menu-open (the menu raised)
 *   |react-back (Sylo's reaction landing on your words with its reply already under them, then changing, then taken back)
 *   |references (a message about a reply, a fact, a routine, a post, an idea, a task and a document, as sent)
 *   |open-message-held|open-message-held-sylo|open-message-older|open-message-not-yet|open-message-gone|open-message-offline|open-message-later
 *   |open-message-unsupported|open-message-loading (a message opened in context: scrolled to and marked, or read in place when it is older)
 *   |chat-search|chat-search-empty|chat-search-offline|chat-search-later|chat-search-unsupported (the search over the conversation and a side chat)
 *   |reference-reply|reference-fact|reference-routine|reference-idea|reference-post|reference-task|reference-document|reference-hub|reference-long
 *   (the line over the composer for each kind; `long` is one far past a line)
 *   |react-cases (a chip on each kind of bubble: the chat's first, one word, many lines, a reply, the middle of a run, Sylo's)
 *   |home-online|home-connecting|home-asleep|home-offline|home-starting|home-updating|home-failing|home-leaving|home-waiting|home-disk|home-pair|home-scrolled
 *   (a Sylo on the person's computer: the header's line, the strip over the composer, the held messages' feet; features/chat/dev/home.ts)
 *   &ledger=open (any seeded state: the newest ledger's record opened under its pill) &y=<offset> (scrolled there)
 *   ?paste=ask|import|card|message|list|other (a dump of facts from another app, on a pretend session: features/chat/paste/dev-paste.ts)
 *   ?autoplay=flight (the whole errand, end to end) |deal|pick|slide|slide-fail|slide-short|decline
 *   |remember (type it, send, then Mepedia, where the line is the newest) |ways (the same into Your
 *   ways, then Your Sylo there) · &rm=1 · &pace=2
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { BackHandler, type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { initialWindowMetrics, useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api";
import { endSession } from "@/auth/endSession";
import { liveTrace } from "@/core/browser/live-trace";
import { bindGhostPort, useGhost } from "@/core/chat/ghost-store";
import { appLog } from "@/core/diagnostics/app-log";
import { tapToCopyWord } from "@/core/platform/copy-feedback";
import { layout, setA11yOverride, useScreenFocused, useTheme } from "@/design";
import { getLaunchState } from "@/dev/launch-route";
import { getLinkState, subscribeLinkState } from "@/dev/link-state";
import { TasksButton } from "@/features/background/TasksButton";
import { useAsksElsewhere } from "@/features/chat/approval/source";
import { arrivedAtEnd, isHistoryLanding, writtenHere } from "@/features/chat/arrivals";
import { askFromAddress, framedPage } from "@/features/chat/ask-param";
import { ASK_FOLLOW_MS, askArrived } from "@/features/chat/asks";
import { AskPreviewSheet } from "@/features/chat/asks/AskPreviewSheet";
import { ChatAsks } from "@/features/chat/asks/ChatAsks";
import { KeptReceipts } from "@/features/chat/asks/KeptReceipts";
import { ChatBones } from "@/features/chat/ChatBones";
import { ChatHeader, PILL_EDGE, PILL_TOP, TOP_PAD, useHeaderGeometry } from "@/features/chat/ChatHeader";
import { Composer, type ComposerPort } from "@/features/chat/Composer";
import { ConnectionBar } from "@/features/chat/ConnectionBar";
import { ReaderFrame } from "@/features/chat/cards/artifacts/ReaderDock";
import { setFlightStyle } from "@/features/chat/cards/flight/style";
import { DeleteMessageDialog } from "@/features/chat/DeleteMessageDialog";
import { setDraft } from "@/features/chat/draft";
import { EmptyState, type Starter, Starters } from "@/features/chat/EmptyState";
import { emptyBody } from "@/features/chat/empty-body";
import { emptyDrawnAfter } from "@/features/chat/empty-drawn";
import type { ChatListHandle } from "@/features/chat/follow-pin";
import { GhostIntro } from "@/features/chat/ghost/GhostIntro";
import { GhostRow } from "@/features/chat/ghost/GhostRow";
import { GHOST_WORDS } from "@/features/chat/ghost/ghost-words";
import { hatAction } from "@/features/chat/ghost/hat";
import { ghostItems } from "@/features/chat/ghost/items";
import { useGhostLifetime } from "@/features/chat/ghost/lifetime";
import { pretendGhostPort } from "@/features/chat/ghost/pretend";
import { useTakesGhost } from "@/features/chat/ghost/use-takes-ghost";
import { useGreetingHold } from "@/features/chat/greeting-hold";
import { HomeStrip } from "@/features/chat/HomeStrip";
import { tellMainHeader } from "@/features/chat/header-line";
import { useHeldRows } from "@/features/chat/held-rows";
import { useChatHistory } from "@/features/chat/history";
import { useHistoryView } from "@/features/chat/history-view";
import { homeHeader, homeStrip } from "@/features/chat/home-chat";
import { type LightOwner, LightOwnerContext, pickLightOwner } from "@/features/chat/light";
import { listedItems } from "@/features/chat/list-items";
import { liveChat } from "@/features/chat/live-chat";
import { LoopOwnerProvider } from "@/features/chat/loop-owner";
import { copyWordsAgain } from "@/features/chat/MessageMenu";
import { AssistantTurn, HeroInSight, UserBubble } from "@/features/chat/Messages";
import { useHasNeed, useNeedAudit } from "@/features/chat/needs";
import { useNoteInChat } from "@/features/chat/note-in-chat";
import { NotifyDock } from "@/features/chat/notice/NotifyDock";
import { OpenMessagePage } from "@/features/chat/OpenMessagePage";
import { useOpenMessageHost } from "@/features/chat/open-message-host";
import { RowStamp, stampOver, topOf } from "@/features/chat/RowStamp";
import { notePlace, startAt as placeAt, SETTLE_MS, type StartAt } from "@/features/chat/retain-place";
import { KeepEndContext, keepAtEnd } from "@/features/chat/reveal";
import { chatTotals, rowFacts } from "@/features/chat/row-facts";
import { rowGap } from "@/features/chat/row-gap";
import { SignedOutPage, SignedOutStrip } from "@/features/chat/SignedOut";
import { useKeepPlace, useNewerAfterTouch, useScrollHistory } from "@/features/chat/scroll-history";
import { useSearchOpen } from "@/features/chat/search/open-search";
import { mover } from "@/features/chat/send-probe";
import { type AssistantItem, type ChatItem, playScenario, setDevPace, useChat } from "@/features/chat/store";
import { Transcript } from "@/features/chat/Transcript";
import type { ThreadStore } from "@/features/chat/thread-scope";
import { expectedHeaderFoot, restingTop } from "@/features/chat/top-edge";
import { turnStatus, turnWorks, WORKING_ON_IT } from "@/features/chat/turn-status";
import { useHeaderDoing } from "@/features/chat/use-doing";
import { useComputerName } from "@/features/chat/use-home-chat";
import { useSelectingEnds } from "@/features/chat/use-selecting-ends";
import { useColumnEdge } from "@/features/chat/useChatColumn";
import { useVisibleRead, visibleRows } from "@/features/chat/visible-rows";
import { ledgerDev } from "@/features/chat/WorkLedger";
import { RequestSheets } from "@/features/people/requests/RequestSheets";
import { LoneRequests, RowRequests } from "@/features/people/requests/RowRequests";
import { CardPlacesContext } from "@/features/people/requests/request-places.context";
import {
  useCardIds,
  useCardPlaces,
  useCardsAtEnd,
  useKnownSize,
  useLeavesCards,
  useOlderCards,
  useRequestedCard,
} from "@/features/people/requests/use-card-places";
import { usePeopleUnread } from "@/features/people-chats/use-people-unread";
import { useCurrentSideChat, useSideChatsUnread } from "@/features/sidechats/store";
import { ThreadMenu } from "@/features/sidechats/ThreadMenu";
import { threadTitle } from "@/features/sidechats/title";
import { toggleSidebar, useSidebarOpen } from "@/features/sidechats/toggle";
import { uncensoredFeature } from "@/features/uncensored/gate";
import { Sky } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { lateComponent } from "@/lazy";
import { useShell } from "@/nav/accessory/store";
import { useAppKey } from "@/nav/app-keys";
import { useBesideShown } from "@/nav/chat-beside";
import { chatHeaderHasMenu } from "@/nav/dock";
import { NATIVE_TABS } from "@/nav/native-tabs";
import { dropOrigin, takeOrigin } from "@/nav/origin";
import { resumePlace } from "@/nav/resume-place";
import { NavAura } from "@/nav/sylonav/NavAura";
import { BAR_BOTTOM_KEY, systemBarBottom } from "@/nav/system-bar-bottom";
import { chatBarBottom } from "@/nav/systemBar";
import { TitleRowEnd } from "@/nav/TitleRow";
import { HAS_TAB_BAR } from "@/nav/tabs";
import { useTitleRow } from "@/nav/title-row";
import { useBarClaim } from "@/nav/under-bar";
import { useLateOnReturn } from "@/nav/use-late-on-return";
import { useWideShell } from "@/nav/use-wide";
import { useChatBack } from "@/nav/useChatBack";
import { useWebsiteWide } from "@/nav/website";
import { moodFor, useCoverEyes, usePresence, usePresenceMood } from "@/presence";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { useAgentName } from "@/state/onboarding";
import { kv } from "@/state/storage";
import type { TextInputInstance } from "@/ui/rn-refs";
import { Toast } from "@/ui/Toast";

/** The rows a root mounted again has not drawn yet: the composer and the bones stand alone for the first commit. */
const NO_ROWS: never[] = [];

// the docks and the deal layer start empty: the web draws them once the page has settled (src/lazy)
const DealLayer = lateComponent("DealLayer");
const SavedDock = lateComponent("SavedDock");
const AudioDock = lateComponent("AudioDock");
// a dump of facts from another app is a message of its own kind, rare: it draws a moment after the chunk arrives
const ImportBubble = lateComponent("ImportBubble", "now");

/** The dev states and the pretend Sylo (features/chat/dev/entry.ts): read only in a dev build, so a production one carries none of them. */
const devEntry = __DEV__ ? (require("@/features/chat/dev/entry") as typeof import("@/features/chat/dev/entry")) : undefined;
/** Every dev gate of this screen reads this one line, which the stress builds (scripts/chat-stress) turn on: a gate written any other way is one they miss. */
const DEV_STATES = __DEV__;

const GREETED = "sylo.chat.greeted";
/** The window's own bottom inset (the home indicator), under any bar: see `barBottom` in Chat. */
const WINDOW_BOTTOM = initialWindowMetrics?.insets.bottom ?? 0;
/**
 * The system tab bar's inset as last measured on this device (see `chatBarBottom` in nav/systemBar.ts). The other tabs stand on it too until UIKit has
 * told them theirs (nav/system-bar-bottom.ts keeps the key, and why it is `.v2`).
 */
const BAR_BOTTOM = BAR_BOTTOM_KEY;
/** An iPhone on iOS 26+: Chat sits on UIKit's tab bar (nav/native-tabs.ts), whose inset comes late, so the composer takes the bar's floor until it does. */
const ON_SYSTEM_BAR = NATIVE_TABS;
/** pt between the composer capsule and the tab bar (or the keyboard). */
const ABOVE_BAR = 8;
// why 600: a follow's animated scroll lands in ~350 ms on device, more in a dev build
const RISE_MS = 600;

/** Resolves after `n` frames. */
/** Uncensored mode's side-chat hook and words, from the feature's gate: a build without the feature gets a hook that offers nothing. */
const useUncensoredChat =
  uncensoredFeature()?.useUncensoredChat ??
  ((): { shown: false; on: false; fixed: false; toggle: undefined; beforeSend: () => void } => ({
    shown: false,
    on: false,
    fixed: false,
    toggle: undefined,
    beforeSend: () => {},
  }));
const UncensoredToggle = uncensoredFeature()?.UncensoredToggle;
const uncensoredAccent = uncensoredFeature()?.uncensoredAccent;
/** The glyph of the note a locked toggle shows: a choice that no longer changes. */
const LOCK_SYMBOL = { ios: "lock.fill", android: "lock", web: "lock" } as const;

function frames(n: number) {
  return new Promise<void>((resolve) => {
    const step = (k: number) => (k > 0 ? requestAnimationFrame(() => step(k - 1)) : resolve());
    step(n);
  });
}

export default function Chat() {
  // ⌘K: the app's one search, over every chat (nav/app-keys.ts)
  useAppKey("chat", "search", () => useSearchOpen.getState().show());
  useLanguageUpdates();
  // the list and the composer end above the bar: nothing of the chat is under it, so the bar needs no live blur (nav/under-bar.ts); a sheet over it that scrolls says otherwise itself
  useBarClaim(false);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const columnEdge = useColumnEdge();
  // The bar-only bottom inset. Chat never shows the presence accessory, but entering from a tab that
  // does, the safe area still includes it until UIKit's hide lands (83 → 139 → 83 pt, ~300 ms in a
  // dev build): the composer drew 56 pt high, then dropped (filmed). Portrait only, so the
  // smallest inset seen once the bar is there is the bar's; a larger one is clamped to it. Values at
  // or under the window's own inset (the home indicator: a cold launch, before the bar lays out) are
  // never taken as the floor, or the composer would sit behind the bar
  const [barBottom, setBarBottom] = useState<number | null>(null);
  if (ON_SYSTEM_BAR && insets.bottom > WINDOW_BOTTOM && (barBottom === null || insets.bottom < barBottom)) setBarBottom(insets.bottom);
  // until the safe area has the system bar at all (Chat opened for the first time from another tab), the bar's inset as last measured here
  const [remembered] = useState(() => (ON_SYSTEM_BAR ? (kv.getNumber(BAR_BOTTOM) ?? null) : null));
  const bottom = chatBarBottom({ safeBottom: insets.bottom, windowBottom: WINDOW_BOTTOM, measured: barBottom, remembered, onSystemBar: ON_SYSTEM_BAR });
  useEffect(() => {
    if (!ON_SYSTEM_BAR || barBottom === null) return;
    kv.set(BAR_BOTTOM, barBottom);
    // the tabs not shown yet stand on what Chat measured, so their first frame is already above the bar (nav/tab-bottom.ts)
    systemBarBottom.saw(barBottom);
  }, [barBottom]);
  const params = useLocalSearchParams<{
    state?: string;
    autoplay?: string;
    paste?: string;
    rm?: string;
    rise?: string;
    follow?: string;
    lead?: string;
    pace?: string;
    flightcard?: string;
    flightstack?: string;
    strip?: string;
    ledger?: string;
    y?: string;
    onboarding?: string;
    helpers?: string;
    side?: string;
    ghost?: string;
    ask?: string;
  }>();
  // dev: the flight card design under review (cards/flight/style.ts), read before the first card draws
  useState(() =>
    setFlightStyle(
      params.flightcard,
      params.flightstack === undefined ? undefined : params.flightstack === "1",
      params.strip === undefined ? undefined : Number(params.strip) || 0,
    ),
  );
  const name = useAgentName();
  // the thread's rows, but not each word of a reply being written: that row draws itself (features/chat/list-items.ts), so a streamed word draws this
  // screen, the list and the other rows no more
  const chatItems = useChat(listedItems);
  // a temporary chat is this screen in a temporary state: its words are the list's rows while it lasts, held in `useGhost` and in no chat record (features/chat/ghost)
  const ghostOpen = useGhost((state) => state.id !== null);
  const ghostMessages = useGhost((state) => state.messages);
  const allItems = useMemo(() => (ghostOpen ? ghostItems(ghostMessages) : chatItems), [ghostOpen, ghostMessages, chatItems]);
  const activeTurnId = useChat((s) => s.activeTurnId);
  const synced = useChat((s) => s.synced);
  const signedOut = useChat((s) => s.signedOut);
  const mood = usePresenceMood();
  const headerGeo = useHeaderGeometry();
  // the header's own first foot (features/chat/top-edge.ts): the list rests where it stays, and the measured one moves nothing
  const [headerH, setHeaderH] = useState(() => expectedHeaderFoot(insets.top, TOP_PAD, headerGeo));
  // The rows on screen change with every row a scroll brings in; held in this screen's state, each change drew the whole screen again (four times a
  // second while the thread scrolled). They are held apart, and each reader takes only what it makes of them (features/chat/visible-rows.ts), a beat late.
  const [visible] = useState(() => visibleRows(VISIBLE_BEAT_MS));
  useEffect(() => () => visible.stop(), [visible]);
  // New chat is reversible for a moment: the old conversation is kept until the Undo window closes
  const [undo, setUndo] = useState<ChatItem[] | null>(null);
  // the web's "Copied" (a phone buzzes or speaks it instead)
  const chatNote = useShell((s) => s.chatNote);
  const chatNoteAgain = useShell((s) => s.chatNoteAgain);
  const inputRef = useRef<TextInputInstance>(null);
  const listRef = useRef<ChatListHandle>(null);
  // dev: a seeded conversation is landing (it doesn't settle like a live one; see settling below)
  const seedingRef = useRef(false);
  // a starter fills the composer (never sends) and focuses it; declared before the dev entry below uses it
  const onStarter = useCallback(
    (s: Starter) => {
      setDraft(s.prompt);
      inputRef.current?.focus();
    },
    [setDraft],
  );

  // A question HQ handed over in the address (`?ask=`): on the web, while HQ frames the app, it goes in the composer for the person to send, never sent
  // from here; unframed it is dropped. Either way it leaves the address, so a reload doesn't put it back
  const askParam = params.ask;
  useEffect(() => {
    if (askParam === undefined) return;
    const asked = askFromAddress(askParam, { platform: Platform.OS, framed: framedPage() });
    if (asked !== undefined) setDraft(asked, { focus: true });
    router.setParams({ ask: undefined });
  }, [askParam]);

  // Ask from another tab (the accessory): the composer takes focus once Chat is on screen
  const composerFocus = useShell((s) => s.composerFocus);
  const seenFocus = useRef(composerFocus);
  useEffect(() => {
    if (composerFocus === seenFocus.current) return;
    seenFocus.current = composerFocus;
    // why a frame: the tab switch commits first, so the keyboard rises over Chat, not over the old tab
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [composerFocus]);

  // Select (a message's words selectable in place) also ends with Android's back and the web's Escape, here, not in
  // the row: the transcript virtualises its rows. Escape typed in the composer stays the composer's (@/ui/escape)
  useSelectingEnds(useChat as unknown as ThreadStore);

  // Android's Back from Chat after a button in another tab sent the person here (a to-do's starter): back to the page the button was on,
  // not out of the app or to whichever tab comes first. The origin is only for this visit: it goes as Chat leaves the front.
  const onChat = useScreenFocused();
  useEffect(() => {
    if (!onChat || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      const origin = takeOrigin(Date.now(), "chat");
      if (origin === undefined) return false;
      router.navigate(origin as Href);
      return true;
    });
    return () => {
      sub.remove();
      dropOrigin("chat");
    };
  }, [onChat]);
  useChatBack(onChat);

  // the presence speaks with the name you gave it
  useEffect(() => {
    usePresence.getState().setSnapshot({ agentName: name });
  }, [name]);

  const history = useChatHistory();
  // side chats (release.ts): the one on screen (null on the main chat), the dot on ≡, the ⋯ menu
  const side = useCurrentSideChat();
  const thread = side?.id ?? null;
  // a page read from further back is held off the list until each of its rows is measured (features/chat/held-rows.ts)
  const { shown: items, held, measure, onMeasured } = useHeldRows(allItems, thread);
  // The empty chat leaving as rows arrive (Transcript holds it over the list while the list lays out) must be the one that was on screen: a
  // chat that was still loading its history has none, or a long history's first draw would flash "What can I take off your plate?" over it.
  const emptyDrawn = useRef(false);
  emptyDrawn.current = emptyDrawnAfter(emptyDrawn.current, items.length, side !== null, synced);
  const threadsUnread = useSideChatsUnread();
  const sideUnread = usePeopleUnread() || threadsUnread;
  // a temporary chat (client protocol rules 1127 to 1134; lab only): offered in a new side chat until its first message, then this same screen in a temporary state
  // (`?ghost=1`, dev on sample data: a pretend connection stands in, features/chat/ghost/pretend.ts)
  const pretendGhost = DEV_STATES && MOCK && params.ghost === "1";
  const takesGhost = useTakesGhost() || pretendGhost;
  // Uncensored mode (lab only, behind its gate): a new side chat may be made an Uncensored chat while the Settings switch is on, by the header's toggle left of the hat; the chat that is one keeps it
  const uncensored = useUncensoredChat(thread, items.length > 0);
  const ghostOffered = takesGhost && side !== null && items.length === 0 && !ghostOpen;
  const ghostStarted = useGhost((state) => state.started);
  const onHat = () => {
    if (hatAction({ offered: ghostOffered, open: ghostOpen, started: ghostStarted }) === "end") {
      useGhost.getState().close();
      return;
    }
    if (pretendGhost) bindGhostPort(pretendGhostPort());
    useGhost.getState().begin();
  };
  const hat = hatAction({ offered: ghostOffered, open: ghostOpen, started: ghostStarted });
  // it lasts across tabs and ends on another chat (the main chat or a side chat) or on quitting
  useGhostLifetime(thread);
  // an approval card waiting in a chat that isn't on screen lights the same dot
  const asksElsewhere = useAsksElsewhere();
  // ≡ at the leading edge opens the sidebar (the shell's bar carries ☰ only for an app with no header of its own); a wide window's rail has it at its foot
  const railShown = useWideShell();
  const websiteWide = useWebsiteWide();
  // the chat standing beside a page (nav/chat-beside.ts; the website's and the desktop app's): its header button lists the chats over that page
  const besidePage = useBesideShown();
  // the website's header (≡ as a pill, or the sidebar beside the page): its circles stand at the page's own edges, not the column's
  const menuPill = websiteWide || besidePage ? t`Chats` : undefined;
  const sidebarOpen = useSidebarOpen();
  // the desktop window's sidebar beside Chat: ≡ Chats would open what's already there (it comes back while the sidebar is away)
  const [sideMenu, setSideMenu] = useState(false);
  // New chat keeps the old conversation's server id for the Undo window: Undo puts back the same conversation
  const undoConversation = useRef<string | null>(null);
  const newChat = () => {
    // v1: a conversation you leave stays in your chats (the history list), so there is nothing to undo
    if (RELEASE.chat.history) return history.startNew();
    undoConversation.current = useChat.getState().conversationId;
    setUndo(useChat.getState().items);
    useChat.getState().reset();
  };
  const restore = useCallback(() => {
    if (undo) useChat.setState({ items: undo, conversationId: undoConversation.current });
    setUndo(null);
  }, [undo]);

  // dev: the guided start played by a pretend Sylo over the real chat store (features/chat/onboarding/dev.ts)
  useState(() => devEntry?.standInOnboarding(params.onboarding));
  // dev: helpers working in the background, played by a pretend Sylo over the real chat store (features/background/dev.ts)
  useState(() => devEntry?.standInHelpers(params.helpers, { side: params.side === "1", still: params.pace === "0" }));
  // dev (Android): a state carried by a deep link, which can arrive after this screen mounted
  const link = useSyncExternalStore(subscribeLinkState, getLinkState);
  const linkState = link.state;
  // entry: dev states (the first message after onboarding waits for Chat's first focus, below)
  useEffect(() => {
    const pace = Number(params.pace) || 1;
    if (DEV_STATES) setDevPace(pace);
    if (DEV_STATES && params.rm === "1") setA11yOverride({ reduceMotion: true });
    // `&rm=0`: motion on, whatever the phone's animation scale says (a phone with animations at 0 reads as Reduce Motion)
    if (DEV_STATES && params.rm === "0") setA11yOverride({ reduceMotion: false });
    if (DEV_STATES && devEntry && params.lead) devEntry.lead.ms = Number(params.lead) || 400;
    const dev = DEV_STATES
      ? (params.state ??
        linkState ??
        getLaunchState() ??
        (params.autoplay ? `autoplay-${params.autoplay}` : params.paste ? `paste-${params.paste}` : undefined))
      : undefined;
    if (dev) {
      useChat.getState().reset();
      // a seeded conversation lands where the dev state puts it, not by settling (an autoplay plays live)
      seedingRef.current = !dev.startsWith("autoplay");
      devEntry?.runDevState(dev, name, pace, (s) => onStarter(s));
      if (dev === "composing") setTimeout(() => inputRef.current?.focus(), 900);
      // seeded (not live) states land all at once; the list's first anchor pass can race the
      // receipt's measure, so settle on the end once rows have laid out (dev only)
      if (!dev.startsWith("autoplay")) setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 700);
      // the end out of view: you've scrolled back to the top, and the jump-to-latest circle offers the way down
      if (dev === "jump") setTimeout(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }), 1400);
      // reactions: from the top, so Sylo's answer (your reaction under it) and your thanks (Sylo's) both show
      if (dev === "reactions" || dev === "react-bar") setTimeout(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }), 1400);
      // New chat pressed: the empty chat, with the toast's Undo
      if (dev === "new-chat") setTimeout(newChat, 1400);
      // `&ledger=open` on any seeded state: the newest ledger's record opened again (its steps under the pill)
      if (params.ledger === "open") setTimeout(() => ledgerDev.toggle(), 1100);
      // `&y=<offset>` on any seeded state: the transcript scrolled there (a row that isn't at the end)
      if (params.y) setTimeout(() => listRef.current?.scrollToOffset({ offset: Number(params.y), animated: false }), 1700);
      return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.state, link.seq]);

  // the first message after onboarding plays on Chat's first focus, never on mount: tabs mount hidden
  // before they're seen (iOS at launch, nav/TabScreens at idle), and a greeting played unseen is lost
  const focused = useScreenFocused();
  const seeded = DEV_STATES && !!(params.state || linkState || params.autoplay || params.paste || params.onboarding || params.helpers);
  // a message another screen asked to open in context (a fact's source): scrolled to and marked here, or read in place when it is older
  const opening = useOpenMessageHost({ listRef, items, synced, thread, focused, topInset: headerH });
  // further back as the first rows come into view, and, in a window around an old message, further on at its last
  const windowed = useHistoryView((s) => s.windowed);
  // native: the rows after a window wait for the first touch of the list after an opening (the web's list does not drift: it reads them as it did)
  const afterTouch = useNewerAfterTouch(windowed, opening.placing);
  // where this chat was left, when it was left part way up (./features/chat/retain-place.ts): its list starts there, and each scroll keeps where it is
  // after a restart the rows come a moment after the screen mounts: the place is looked for again when the first rows arrive, before the list is drawn
  const placed = useRef<{ thread: string | null; at: StartAt | undefined; since: number; rows: number } | null>(null);
  if (placed.current === null || placed.current.thread !== thread || (placed.current.rows === 0 && items.length > 0))
    placed.current = { thread, at: placeAt(thread, items), since: Date.now(), rows: items.length };
  useScrollHistory(items, visible, thread, opening.placing || held > 0, Platform.OS === "web" || afterTouch.newerOk, placed.current.at !== undefined, synced);
  // another person's requests and questions stand among the main chat's rows alone, never in a side chat or a temporary one (features/people/requests)
  const requests = useSession((s) => s.requests);
  const onMain = thread === null && !ghostOpen;
  const cardPlaces = useCardPlaces(requests, items, { on: onMain, windowed });
  // rows held back while they are measured are drawn with the cards they will have in the list
  const heldPlaces = useCardPlaces(requests, allItems, { on: onMain && held > 0, windowed });
  const knownSize = useKnownSize(cardPlaces);
  const endCards = useCardsAtEnd(requests, cardPlaces, items.at(-1)?.id);
  const loneCards = useCardIds(onMain && items.length === 0 ? requests : undefined);
  useOlderCards(requests, items, onMain);
  useLeavesCards(requests, { on: onMain, focused });
  useRequestedCard(requests, cardPlaces, { ready: focused && onMain && synced, rows: items.length });
  const keepPlace = useKeepPlace(useHistoryView((s) => s.reading) || held > 0 || windowed);
  const backToLatest = () => {
    liveChat()?.chat.closeHistoryWindow();
    // the latest was asked for: pinned again, and the transcript's follower takes the thread there as the newest rows are measured
    requestAnimationFrame(() => {
      mover("screen backToLatest");
      listRef.current?.toLatest?.();
    });
  };
  useEffect(() => {
    if (!focused || seeded) return;
    // sample data has no Sylo to greet: where the walk ended with the greeting due, a pretend one opens the guided start, as a real one does
    if (MOCK && devEntry?.standInOpening()) {
      kv.set(GREETED, true);
      return;
    }
    // the scripted greeting is the prototype's: a live Sylo greets nobody with words it didn't write
    if (!MOCK) return;
    if (!useChat.getState().items.length && !kv.getBoolean(GREETED)) {
      kv.set(GREETED, true);
      if (devEntry) playScenario(devEntry.scenarios.first(name));
    }
  }, [focused, seeded, name]);

  // counted once for each list of items, with what each row reads of its neighbours (features/chat/row-facts.ts)
  const { users: userCount, answers: answerCount, turns: turnCount } = chatTotals(items);
  // every turn (turnCount), for the seeded check: a dev state that plays Sylo's first-run greeting live (no
  // message, no answer) must end the seeding too, or your first message counts as seeded
  const seenUsers = useRef(userCount);
  const seenAnswers = useRef(answerCount);
  const seenTurns = useRef(turnCount);
  // the last row at the last look: what comes after it is new at the end, where rows read further back (./features/chat/scroll-history.ts) are not
  const seenEnd = useRef<string | undefined>(undefined);
  const threadRef = useRef(thread);
  // you scrolled away from the end yourself (the list's own follows don't count)
  const awayRef = useRef(false);
  // the dev states of long chats seed a chat that was opened, not a turn
  const longHistory = DEV_STATES && !!params.state?.startsWith("long-history");
  // A chat log: a message of yours lands at the end and the list goes there with it, from wherever you were reading, as in any messages app;
  // Sylo's reply grows under it and the list follows it while you stay at the end (features/chat/Transcript.tsx). Nothing else moves the list.
  useEffect(() => {
    // another thread's messages are not a send: its list mounts afresh at its end
    if (threadRef.current !== thread) {
      threadRef.current = thread;
      seenUsers.current = userCount;
      seenAnswers.current = answerCount;
      seenTurns.current = turnCount;
      seenEnd.current = items.at(-1)?.id;
      return;
    }
    const arrived = arrivedAtEnd(items, seenEnd.current);
    const landing = isHistoryLanding(arrived, seenEnd.current);
    seenEnd.current = items.at(-1)?.id;
    const seeded = seedingRef.current && (userCount > seenUsers.current || answerCount > seenAnswers.current || turnCount > seenTurns.current);
    if (seeded) seedingRef.current = false;
    seenUsers.current = userCount;
    seenAnswers.current = answerCount;
    seenTurns.current = turnCount;
    // a chat's history landing in one piece on a list that held nothing is the chat opening, not a message of yours
    if (seeded || (landing && (!seedingRef.current || longHistory))) return;
    const live = liveChat() !== null;
    // not if a finger has landed by the time the frame comes: this thread is late while a reply streams, and an animated scroll to the end then takes the list
    // from under it (./features/chat/follow-pin.ts)
    if (arrived.some((it) => writtenHere(it, live)))
      requestAnimationFrame(() => {
        mover("screen sent", `animated=${Platform.OS !== "web"}`);
        // the list's handle hands this to the follower when the pin holds, and does nothing when it does not (./features/chat/follow-pin.ts)
        listRef.current?.scrollToEnd({ animated: Platform.OS !== "web" });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userCount, answerCount, turnCount, thread]);

  // a row growing by itself at the end (a reaction's room): followed when the list has no room to spare under it, and the growth
  // wouldn't end up under the header
  // one function while the header's height holds: it is a context value, and every row's reaction room would render again with a new one
  const keepEnd = useCallback(
    (forMs: number, top: number | undefined) => {
      if (top !== undefined && top >= headerH) keepAtEnd(listRef.current, 0, forMs);
    },
    [headerH],
  );
  // the header's and the composer's handlers keep their identity, so a streamed word that renders this screen leaves both alone
  const openSettings = useCallback(() => router.push("/settings"), []);
  const openHistory = useCallback(() => router.push("/history" as Href), []);
  const openSideMenu = useCallback(() => setSideMenu(true), []);
  const onHeaderLayout = useCallback((e: LayoutChangeEvent) => setHeaderH(e.nativeEvent.layout.height), []);
  // the Mac window's title row: Background tasks is the row's, at its end, while Chat is the app in front, and the body's header keeps none
  const titleRow = useTitleRow();
  // only the Mac window's row asks, and only whether it is Chat: read as the tab itself, every switch between any two tabs drew this whole screen again
  const chatInFront = useShell((s) => titleRow && s.tab === "chat");
  // beside a page the column is the chat's whole frame (the row's end is the page's then): its header keeps Background tasks, as the website's does
  // a new, empty side chat has none; elsewhere it stands top right, unless the Uncensored toggle already makes two circles there: then it steps to ≡'s side (the right never holds more than two)
  const helpersNode = useMemo(() => (titleRow && !besidePage ? undefined : <TasksButton />), [titleRow, besidePage]);

  // an approval card arriving above the composer takes room from the conversation's end: at the end, the end stays in view above it
  const followDock = useCallback(() => {
    if (awayRef.current) return;
    // two frames for the new room to reach the list; then once more when that scroll has landed, for a card that grew
    // again as it laid out (its Show all), unless you've scrolled away meanwhile
    void frames(2)
      .then(() => {
        mover("screen dock1");
        listRef.current?.scrollToEnd({ animated: true });
      })
      .then(() => new Promise<void>((resolve) => setTimeout(resolve, RISE_MS)))
      .then(() => {
        mover("screen dock2");
        if (!awayRef.current) listRef.current?.scrollToEnd({ animated: true });
      });
  }, []);

  // ── derived state
  const active = (activeTurnId === null ? undefined : rowFacts(items, activeTurnId).item) as AssistantItem | undefined;
  const working = !!active && active.trigger !== "first-run";
  // Sylo's turn still growing at the end (dots, ledger steps, words): the transcript follows it while you're at the end
  const turnLive = !!active && (!active.textDone || active.phase === "waiting" || active.phase === "working");
  // a sticker's card never covers a reply on its way: it waits for the turn to end (the queue keeps it)
  useHoldCelebrations("reply", turnLive || items.some((it) => it.kind === "user" && it.delivery === "sending"));
  // anything that waits on you: an approval, a request card, a draft that goes out only with your yes
  const openAsks = useChat((s) => s.asks) + endCards.count;
  // a card that waits on you arriving at the end is followed as a reply is, so it comes into view and does not sit under the fold
  const [askComing, setAskComing] = useState(false);
  const asksSeen = useRef<number | undefined>(undefined);
  // the follow ends ASK_FOLLOW_MS after the last arrival: only an arrival restarts the clock (the count moving again for any other reason, an ask
  // answered within the follow, cleared it with nothing left to end it, and the transcript stayed live)
  const askFollow = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const arrived = askArrived(asksSeen.current, openAsks);
    asksSeen.current = openAsks;
    if (!arrived) return;
    setAskComing(true);
    clearTimeout(askFollow.current);
    askFollow.current = setTimeout(() => setAskComing(false), ASK_FOLLOW_MS);
  }, [openAsks]);
  useEffect(() => () => clearTimeout(askFollow.current), []);
  const live = turnLive || askComing;
  // "Needs you" only while an ask or a wheel in your hands is there to go to (features/chat/needs.ts): never a status with nothing behind it
  const hasNeed = useHasNeed();
  useNeedAudit(mood === "needsYou" || mood === "guard", hasNeed);
  // what the turn says it is doing, then, once it has handed the work on, what this chat's tasks are doing (features/chat/doing.ts)
  const ownStep = usePresence((s) => s.snapshot.activity?.step);
  // the turn's own work, not work the presence shows for a background task: that one is the task's line to say (doing.ts)
  const turnWorking = usePresence((s) => turnWorks(moodFor(s.snapshot, s.ui), s.snapshot.activity));
  // work the presence shows with no turn behind it (a command still running): the line says so, and no typing dots stand for it
  const workElsewhere = usePresence((s) => moodFor(s.snapshot, s.ui) === "working" && s.snapshot.activity?.turn !== true);
  const { status, taskOf } = useHeaderDoing(useStatus(active, hasNeed, items, mood === "offline", turnWorking, workElsewhere, ownStep));
  // ambient priority: the ledger's live line owns the loop while it's on screen; else the header does
  const ledgerOnScreen = useVisibleRead(visible, (ids) => !activeTurnId || ids === null || ids.includes(activeTurnId));
  // the light arbiter: needs-you > pick > working, on screen only; one light moves (its readers, the cards in the rows, render again only when it does)
  const lightOwner = useVisibleRead(visible, (ids) => pickLightOwner(items, ids), sameLight);
  const headerShimmer = !!active && active.phase === "working" && !ledgerOnScreen;
  // every tab's top on a phone is this header too (nav/TabHeader.tsx): the main chat tells it its words, a side chat keeps its own
  const turnAtWork = !!active && active.phase === "working";
  useEffect(() => {
    if (side === null) tellMainHeader({ status, taskOf, working: turnAtWork });
  }, [side, status, taskOf, turnAtWork]);
  const lastItem = items[items.length - 1];
  const onlyGreeting = items.length === 1 && lastItem?.kind === "assistant" && lastItem.trigger === "first-run" && lastItem.phase === "done";
  // Sylo's first-run hero is Sylo while it's on screen: the header's bust waits until it has scrolled
  // under the header (a large title collapsing into the bar), so two Sylos never show at once
  const firstItem = items[0];
  const firstRun = firstItem?.kind === "assistant" && firstItem.trigger === "first-run";
  const [heroBottom, setHeroBottom] = useState<number | null>(null);
  const [pastHero, setPastHero] = useState(false);
  const heroOnScreen = firstRun && !pastHero;

  const renderItem = (item: ChatItem, index: number) => renderRow(item, items[index - 1], index);
  // a held row is drawn as the list will draw it, under the row above it (the oldest read has none)
  const renderHeld = (item: ChatItem, prev: ChatItem | undefined) => <CardPlacesContext value={heldPlaces}>{renderRow(item, prev, -1)}</CardPlacesContext>;
  const renderRow = (item: ChatItem, prev: ChatItem | undefined, index: number) => {
    const gap = rowGap(prev, item);
    // a temporary chat's rows carry no time and no menu: the chat's bubbles with their one dashed mark (features/chat/ghost/GhostRow.tsx)
    if (ghostOpen)
      return (
        <View style={{ marginTop: topOf(gap, null, prev) }}>
          <GhostRow item={item} />
        </View>
      );
    // a time over the chat's first message and after a pause, as a messages app shows it (features/chat/RowStamp.tsx)
    const stamp = stampOver(prev, item, Date.now());
    return (
      <View style={{ marginTop: topOf(gap, stamp, prev) }}>
        <RowRequests row={item.id} at="above" />
        {stamp ? <RowStamp label={stamp} /> : null}
        {item.kind === "user" ? (
          item.pasted || item.importing || item.importSource !== undefined ? (
            <ImportBubble item={item} />
          ) : (
            <UserBubble item={item} />
          )
        ) : (
          <AssistantTurn id={item.id} onHeroLayout={setHeroBottom} />
        )}
        {/* what became of the asks answered while this was the newest row: they stay where they were answered (features/chat/asks/kept.ts) */}
        <KeptReceipts after={item.id} />
        <RowRequests row={item.id} at="below" />
        {onlyGreeting && index === 0 ? <Starters onStarter={onStarter} style={styles.greetingStarters} /> : null}
      </View>
    );
  };

  // A streamed word does not draw this screen: `items` keeps its array while only a reply's words grow (features/chat/list-items.ts), and the
  // growing row draws itself. Anything else that changes a row (a step, a status, a new message) does, so each part below is made again only when
  // what it shows changes: the composer, its docks, the toasts and the empty state are not drawn with the list.
  // Uncensored: the header's toggle says the mode (coloured when on, plain when off) and the capsule's rim takes the mode's colour while it is on
  const uncensoredOn = RELEASE.uncensored && side !== null && uncensored.on;
  // a temporary chat answers from the model its header toggle shows: the choice goes with the ghost's messages (it is no chat to fix on the server) until the first one fixes it
  useEffect(() => {
    if (ghostOpen) useGhost.getState().setUncensored(uncensoredOn);
  }, [ghostOpen, uncensoredOn]);
  const placeholder = ghostOpen ? GHOST_WORDS.title() : side ? t`Message in ${{ title: threadTitle(side.title) }}` : undefined;
  const { shown: toggleShown, on: toggleOn, toggle: toggleChoice } = uncensored;
  // a started chat's toggle is locked: a press says the choice is set for this chat, as a note over the composer that goes when another chat opens
  const [lockedNote, setLockedNote] = useNoteInChat(thread);
  const uncensoredToggle = useMemo(
    () =>
      RELEASE.uncensored && UncensoredToggle !== undefined && side !== null && toggleShown ? (
        <UncensoredToggle on={toggleOn} locked={toggleChoice === undefined} onPress={toggleChoice} onLocked={setLockedNote} />
      ) : undefined,
    [side !== null, toggleShown, toggleOn, toggleChoice, setLockedNote],
  );
  const hasItems = items.length > 0;
  const newSideChat = side !== null && !hasItems;
  const helpers = newSideChat ? undefined : uncensoredToggle ? undefined : helpersNode;
  const leadHelpers = !newSideChat && uncensoredToggle ? helpersNode : undefined;
  // signed out at your Sylo's end: the way back in is the start, as after Log out (this device's session is already gone over there)
  const signInAgain = useCallback(() => void endSession({ again: true }), []);
  // a Sylo on the person's computer: the strip over the composer while it is away, and the header's line (features/chat/home-chat.ts)
  const home = useChat((s) => s.home);
  const computer = useComputerName();
  // the store's `home` changes only when what it shows does, so the strip (and the composer below that holds it) is made again only then
  const awayStrip = useMemo(() => homeStrip(home, computer), [home, computer]);
  const homeLine = homeHeader(home, computer);
  // the Sylo covers its eyes the whole time a temporary chat is the screen in front: the header's avatar plays its covering loop
  useCoverEyes(ghostOpen && focused);
  const ghostPort = useMemo<ComposerPort | undefined>(
    () =>
      ghostOpen
        ? {
            send: (text) => {
              useGhost.getState().say(text);
            },
            stop: () => {},
            canStop: false,
            attachOff: GHOST_WORDS.noFiles(),
          }
        : undefined,
    [ghostOpen],
  );
  const composer = useMemo(
    () => (
      <>
        {/* an empty chat has no list to stand in: what waits on you stands over the composer until the conversation has a row (features/chat/asks) */}
        {hasItems ? null : <ChatAsks name={name} onGrow={followDock} overComposer />}
        {/* a download your Sylo just kept, as one quiet line that opens it in the Library */}
        <SavedDock onGrow={followDock} />
        {/* the one card that offers notifications, at the first moment they matter: the system's prompt shows only from its button */}
        <NotifyDock onGrow={followDock} answered={!working} />
        {signedOut && hasItems ? (
          <SignedOutStrip onSignIn={signInAgain} />
        ) : awayStrip ? (
          // never a gate: the thread above stays readable and the composer under it works; what is written waits for the computer
          <HomeStrip strip={awayStrip} onSignIn={signInAgain} />
        ) : null}
        {/* what plays, wherever it started: one surface with the composer (src/audio) */}
        <AudioDock fused />
        <Composer
          name={name}
          working={working}
          inputRef={inputRef}
          placeholder={placeholder}
          port={ghostPort}
          beforeSend={uncensored.beforeSend}
          {...(uncensoredOn && uncensoredAccent !== undefined ? { accent: uncensoredAccent } : {})}
        />
      </>
    ),
    [name, followDock, working, placeholder, signedOut, hasItems, awayStrip, signInAgain, ghostPort, uncensored.beforeSend, uncensoredOn],
  );
  // what waits on you, at the conversation's end in the list (features/chat/asks/ChatAsks.tsx): one element for the list's life
  const asks = useMemo(() => <ChatAsks name={name} onGrow={followDock} />, [name, followDock]);
  const backdrop = useMemo(
    () => (
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Sky intensity="section" moving={false} fade={0.62} />
        {/* Android/web: the same still wash beneath the composer and the nav, so their glass isn't dead */}
        <NavAura height={bottom + 140} />
      </View>
    ),
    [bottom],
  );
  // an empty chat draws bones until its own newest page was read (or cannot be asked for): the first-run page for the main chat, nothing for a side chat (./features/chat/empty-body.ts)
  const read = useHistoryView((s) => s.opened.has(thread ?? "")) || liveChat() === null;
  const isSide = side !== null;
  // a person who has just set their Sylo up: its greeting is coming, so the first-run page would only flash before it (features/chat/greeting-hold.ts)
  const greeting = useGreetingHold();
  // an empty chat's page begins at the status bar, and cards in its place under the header
  const loneTop = loneCards.length > 0 ? Math.max(0, headerH - insets.top) : 0;
  const emptyKind = emptyBody({ signedOut, side: isSide, read, synced, emptyDrawn: emptyDrawn.current, greeting });
  const empty = useMemo(
    () =>
      ghostOpen ? (
        <GhostIntro />
      ) : emptyKind === "signed-out" ? (
        <SignedOutPage onSignIn={signInAgain} />
      ) : loneCards.length > 0 && (emptyKind === "first-run" || emptyKind === "blank") ? (
        <LoneRequests ids={loneCards} top={loneTop} />
      ) : emptyKind === "first-run" ? (
        <EmptyState onStarter={onStarter} />
      ) : emptyKind === "blank" ? (
        <View />
      ) : (
        <ChatBones />
      ),
    [emptyKind, signInAgain, onStarter, ghostOpen, loneCards, loneTop],
  );
  // a root mounted again draws the header, the composer and the bones first, and the rows in a transition after them: typing and Send are not behind the
  // transcript (nav/use-late-on-return.ts). The mark says how long the composer took, from the root's mounting
  const rowsNow = useLateOnReturn();
  useEffect(() => {
    const ms = resumePlace.sinceMount();
    if (ms === undefined) return;
    appLog.record("composer.mounted", { ms });
    liveTrace(`composer:mounted ms=${ms}`);
  }, []);
  const undoToast = useMemo(
    () => (
      <Toast message={undo ? t`Started a new chat` : null} action={{ label: t`Undo`, onPress: restore }} onDone={() => setUndo(null)} bottom={bottom + 72} />
    ),
    [undo, bottom, restore],
  );
  const lockedToast = useMemo(
    () => <Toast message={lockedNote} symbol={LOCK_SYMBOL} onDone={() => setLockedNote(null)} bottom={bottom + 72} />,
    [lockedNote, bottom],
  );
  const noteToast = useMemo(
    () => (
      <Toast
        message={chatNote}
        // a copy that did not land is no checkmark: it offers the tap a web page's clipboard needs
        {...(chatNoteAgain === null
          ? { symbol: { ios: "checkmark", android: "check", web: "check" } as const }
          : { action: { label: tapToCopyWord(), onPress: () => void copyWordsAgain(chatNoteAgain) } })}
        onDone={() => useShell.setState({ chatNote: null, chatNoteAgain: null })}
        bottom={bottom + 72}
      />
    ),
    [chatNote, chatNoteAgain, bottom],
  );
  return (
    <ReaderFrame>
      <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
        <Owners light={lightOwner} loop={ledgerOnScreen ? activeTurnId : null} keepEnd={keepEnd} pastHero={pastHero}>
          <CardPlacesContext value={cardPlaces}>
            <Transcript
              onTouched={afterTouch.touch}
              items={rowsNow ? items : NO_ROWS}
              renderItem={renderItem}
              extraData={onlyGreeting}
              topCut={firstRun && heroBottom !== null ? heroBottom : undefined}
              onPastTopCut={setPastHero}
              // the empty chat hides the header's identity, so its group is centred in the room from the
              // status bar down (under a header-height inset it sat ~43 pt low). With the keyboard up (a
              // starter focuses the composer) the room is shorter than the group: this way its top sits under
              // the island (51 pt, clear of the clock) instead of "More ideas" going under the composer.
              // A thread that opens with Sylo's first-run hero starts there too: at its top the hero is Sylo and the header's bust is hidden, so
              // under a header-height inset the hero sat ~100 pt low and the list scrolled it up when the starters came in. Kept for the thread's
              // life (never switched on a send or a scroll), so nothing moves when the starters arrive or the first message goes
              topInset={!side && (!items.length || firstRun) ? insets.top : headerH}
              keepPlace={keepPlace}
              held={held > 0 ? { rows: measure, render: renderHeld, onSize: onMeasured } : undefined}
              knownSize={knownSize}
              startAt={placed.current.at}
              onScrolled={() => {
                if (placed.current !== null && Date.now() - placed.current.since > SETTLE_MS)
                  notePlace(thread, listRef.current, items, 0, windowed, restingTop(headerH));
              }}
              windowed={windowed}
              onLatest={backToLatest}
              live={live}
              // the safe area inside a tab includes the bar, so this is "8 pt above the glass" (and, with the
              // keyboard up, 8 pt above the keyboard: Transcript subtracts the same gap)
              bottomInset={bottom + ABOVE_BAR}
              onVisibleIdsChange={visible.see}
              onAwayChange={(away) => {
                awayRef.current = away;
              }}
              listRef={listRef}
              listKey={thread ?? "main"}
              // the one faint wash chat allows: the empty state only (the transcript shows it while
              // the chat is empty, and fades it out with the empty state); still, so the hedgehog’s idle life
              // stays the one loop. Drawn inside the transcript's backdrop, so Android's composer frosts it
              backdrop={backdrop}
              // a new side chat is a blank page: only its name above and the composer below
              // while the history is on its way, its bones: the first-run invitation is for a chat that really is empty
              empty={rowsNow ? empty : <ChatBones />}
              // a page of older messages on screen is no place for what waits now: the jump circle's dot says it waits at the end
              footer={hasItems && !windowed ? asks : undefined}
              waitsBelow={hasNeed || endCards.waits}
              composer={composer}
            />
          </CardPlacesContext>
        </Owners>
        {/* Delete in a message's long-press menu asks here, once */}
        {DELETE_DIALOG}
        {REQUEST_SHEETS}
        <StillHeader
          name={name}
          status={status}
          taskOf={taskOf}
          shimmer={headerShimmer}
          // a side chat is the main chat's screen, bust and all, even before its first message
          identity={(side !== null || items.length > 0 || !synced) && !heroOnScreen}
          veil={items.length > 0}
          // never mid-errand: a running turn or a waiting approval can't be swept away; and
          // not over Sylo's greeting alone, which is the empty chat's place (nothing to leave yet)
          // no compose glyph at the top right: Background tasks stands there alone, and a new side chat starts from the sidebar's own "+"
          // one tab = no bar or sidebar to carry Settings: the gear is Chat's own (with side chats, the sidebar's)
          onSettings={HAS_TAB_BAR || RELEASE.chat.sideChats ? undefined : openSettings}
          onHistory={RELEASE.chat.history && !side ? openHistory : undefined}
          // the website's pill goes while the sidebar it opens is open beside the page: the sidebar puts itself away from its own header
          onMenu={
            chatHeaderHasMenu(RELEASE.chat.sideChats, railShown) || (RELEASE.chat.sideChats && ((websiteWide && !sidebarOpen) || besidePage))
              ? toggleSidebar
              : undefined
          }
          // the website beside the rail: ≡ is the header's circle, called by what it opens (nav/website.web.ts); beside a page it lists the chats
          // over that page, so it draws three lines there and the sidebar's own glyph on Chat itself
          menuPill={menuPill}
          menuPillShows={besidePage ? "lines" : "sidebar"}
          menuDot={sideUnread}
          menuNeedsYou={asksElsewhere}
          onMore={side ? openSideMenu : undefined}
          onGhost={hat === undefined ? undefined : onHat}
          ghostOn={ghostOpen}
          helpers={helpers}
          leadHelpers={leadHelpers}
          uncensored={uncensoredToggle}
          home={homeLine}
          onLayout={onHeaderLayout}
        />
        {titleRow && chatInFront ? (
          <TitleRowEnd>
            <TasksButton row />
          </TitleRowEnd>
        ) : null}
        {/* the phone can't reach its Sylo: one calm line under the header, gone the moment it can (features/chat/connection-bar.ts) */}
        <ConnectionBar top={headerH + 6} />
        {undoToast}
        {noteToast}
        {lockedToast}
        {/* what an answered ask showed, opened from its receipt (features/chat/asks/AskPreviewSheet.tsx) */}
        <AskPreviewSheet />
        {/* the deal: cards in the air fly above the header, from the bust to their slots */}
        {DEAL_LAYER}
        {opening.page ? (
          <OpenMessagePage
            state={opening.page.state}
            target={opening.page.target}
            bottomInset={bottom}
            onClose={opening.close}
            onBack={opening.back}
            onRetry={opening.retry}
          />
        ) : null}
        {sideMenu ? (
          <ThreadMenu
            thread={side}
            // hangs from the ⋯ of the header, the last of its trailing circles
            anchor={
              menuPill
                ? { top: insets.top + PILL_TOP + layout.hit, end: PILL_EDGE }
                : { top: insets.top + TOP_PAD + headerGeo.buttonTop + layout.hit, end: Math.max(columnEdge, insets.right) }
            }
            // Search is a row of this menu, not a circle: it opens the same search as the main chat's magnifier
            onSearch={() => useSearchOpen.getState().show()}
            onClose={() => setSideMenu(false)}
          />
        ) : null}
      </View>
    </ReaderFrame>
  );
}

/** The header renders again only when what it shows changes, not with each word of a reply the screen draws. */
const StillHeader = memo(ChatHeader);
const VISIBLE_BEAT_MS = 250;
// take no props: one element each, so the screen drawing again leaves them be
const DELETE_DIALOG = <DeleteMessageDialog />;
const REQUEST_SHEETS = <RequestSheets />;
const DEAL_LAYER = <DealLayer />;

/** Whether two owners name the same light. */
const sameLight = (a: LightOwner, b: LightOwner): boolean => a.kind === b.kind && a.id === b.id && a.card === b.card;

/**
 * What the chat hands the rows under it: its two ambient owners (the one light that moves, and the ledger that runs the one working loop),
 * a way to keep the list at its end while a row grows by itself, and whether the first-run hero has gone under the header (its face then plays nothing).
 */
function Owners({
  light,
  loop,
  keepEnd,
  pastHero,
  children,
}: {
  light: LightOwner;
  loop: string | null;
  keepEnd: (forMs: number, top: number | undefined) => void;
  pastHero: boolean;
  children: ReactNode;
}) {
  return (
    <LightOwnerContext value={light}>
      <LoopOwnerProvider owner={loop}>
        <KeepEndContext value={keepEnd}>
          <HeroInSight value={!pastHero}>{children}</HeroInSight>
        </KeepEndContext>
      </LoopOwnerProvider>
    </LightOwnerContext>
  );
}

/**
 * The header's status line: what Sylo is doing right now, in words (never a tool name). It follows the bust: while the bust still works, the
 * pill still says what it was doing (the presence holds work a beat after a turn ends, so back-to-back turns never blink it idle), and "Done"
 * comes when the bust leaves its laptop, so the two never disagree. `working` is the turn's own work (./features/chat/turn-status.ts).
 */
function useStatus(
  active: AssistantItem | undefined,
  needsYou: boolean,
  items: readonly { id: string; kind: string }[],
  offline: boolean,
  working: boolean,
  elsewhere: boolean,
  step?: string,
) {
  const [turnEnded, setTurnEnded] = useState(false);
  const was = useRef<string | null>(null);
  // the last words of work, held for the beat the presence keeps working after the turn
  const lastWork = useRef(WORKING_ON_IT());
  useEffect(() => {
    const busy = active?.id ?? null;
    if (was.current && !busy) {
      // "Done" is for a turn that finished; a turn that was stopped or failed is simply idle again,
      // the same "Ready" on every platform (it used to flash "Done" over a turn that read "Stopped")
      const ended = items.find((it) => it.id === was.current) as AssistantItem | undefined;
      was.current = busy;
      if (ended?.phase === "done") setTurnEnded(true);
      return;
    }
    was.current = busy;
    if (busy) setTurnEnded(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  // the Done beat lasts 2.6 s from the moment the bust stops working, not from the turn's end
  useEffect(() => {
    if (!turnEnded || working) return;
    const t = setTimeout(() => setTurnEnded(false), 2600);
    return () => clearTimeout(t);
  }, [turnEnded, working]);
  const next = turnStatus({ offline, needsYou, active, working, elsewhere, step, turnEnded, lastWork: lastWork.current });
  lastWork.current = next.lastWork;
  return next.status;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  greetingStarters: { marginTop: 20, alignSelf: "stretch" },
});
