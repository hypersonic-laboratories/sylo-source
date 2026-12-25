/**
 * Transcript rows. Each row subscribes to its own item, so only the turn that changed re-renders.
 *
 * - UserBubble: blue is you (bubble.me), body 17/22, radius 20 with a 6 pt tail corner, ≤ 84% wide.
 *   A message that was just sent rises 8 pt and fades in (250 ms `out`). A reply shows the words it
 *   answers above it, in a faint bubble tucked under yours, with "You replied to …" over them. Sylo's reaction to it stands on its
 *   top far corner (./reactions.tsx), drawn over the row above, or in room the row opens when it would touch what is there.
 * - AssistantTurn: Sylo's words in a faint grey bubble (bubble.them), body 17/22, its tail corner
 *   toward Sylo, ≤ 88% wide, as a message from someone you text. The ledger and the cards stay outside
 *   it, as the work around the words. Nothing sits under a bubble: hold it (a computer: its actions beside it on hover, ./HoverActions.tsx)
 *   for reactions, Reply, Copy, Select, Share and Report (./MessageMenu.tsx); your reaction stands on its
 *   top far corner. The typing dots wait in a small bubble of their own.
 *   Order: typing dots (before the first event) → Work Ledger → the live browser (while it's
 *   there) → streamed words → [wave-2 slots: option cards, an approval, request and artifact cards
 *   in arrival order, a kept line's receipt].
 * - First run: the hedgehog (96, the `making` milestone beat once) heads Sylo's first message; with
 *   four starters under it, the whole first frame fits above the composer on a 402×874 phone.
 */

import { t } from "@lingui/core/macro";
import { attachmentsLine } from "@sylo/protocol/client/attachments";
import { crossNoteOf } from "@sylo/protocol/cross-note";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, createContext, memo, type ReactNode, type RefObject, use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { isDeadWebLink } from "@/core/links/new-tab";
import {
  announce,
  cssEase,
  duration,
  haptic,
  ms,
  radius,
  ScreenGate,
  type Style,
  springs,
  tween,
  typeScale,
  useReducedMotion,
  useTheme,
  type ViewStyleProp,
} from "@/design";
import { askFoldKey, foldOfKey } from "@/features/call/ask-fold";
import { useCall } from "@/features/call/store";
import { useModel } from "@/features/settings/model-store";
import { voiceSaid } from "@/features/voice/bubble-model";
import { elapsedLabel } from "@/features/voice/level";
import { VoiceFailure, VoiceHeader, VoiceNotKept, voiceActions } from "@/features/voice/VoiceBubble";
import { LinkOpen, StreamingText, TypingWave, wholeAtMount } from "@/fx";
import { linksIn } from "@/fx/markdown";
import { deadAppLink } from "@/fx/message-link";
import { useLanguageUpdates } from "@/i18n/Provider";
import { SyloPresence, useAgentName } from "@/presence";
import { RestingIdleProvider } from "@/presence/media/surface";
import { RELEASE } from "@/release";
import { FINE_POINTER, PressableScale, Text } from "@/ui";
import { AppCard } from "./AppCard";
import { ApprovalCard } from "./approval/ApprovalCard";
import { SampleApproval } from "./approval/SampleApproval";
import { AttachmentsBlock } from "./attachments/AttachmentsBlock";
import { BubbleFace, BubbleWords } from "./BubbleParts";
import { bubbleCapFor, bubbleFace, bubbleFill, bubbleInk, bubbleRound, MORE_GAP, MORE_SIZE, MORE_TOP } from "./bubble-style";
import { cardHold } from "./card-hold";
import { requestCards } from "./cards/browser/standing";
import { CardsStrip } from "./cards/CardsStrip";
import { unbroken } from "./cards/parts";
import { CallAskBlock } from "./cards/phone/CallAskBlock";
import { LiveCallCard } from "./cards/phone/LiveCallCard";
import { TurnCards } from "./cards/TurnCards";
import { useDrawsOverRowAbove } from "./cell-overflow";
import { DELETED_QUOTE, deletedHead, quoteGone, replyTargetGone, useDeletedMessages } from "./deleted-quote";
import { HoverActions, type HoverActionsHandle } from "./HoverActions";
import { homeFootLine } from "./home-chat";
import { hoverRow } from "./hover-row";
import { TurnReceipts } from "./KeptCapsule";
import { discardLive, isLive, reachLive, resendLive } from "./live-chat";
import { useOwnsLoop } from "./loop-owner";
import { type HeldMessage, MessageMenu, messageActions, replyTo } from "./MessageMenu";
import { ModelNoticeLink } from "./ModelNoticeLink";
import { type MessageThread, useMessageThread } from "./message-thread";
import { wordFor } from "./message-words";
import { linksToModelSettings, modelNoticeOf } from "./model-notice";
import { appearStyle } from "./motion";
import { NoteLine, TaskCaption } from "./needs/TaskCaption";
import { hasReceipts } from "./noted/use-receipts";
import { MarkedWords, MarkOverlay, useMarkedQuote } from "./OpenMessageMark";
import { ForgottenLater, useForgottenLater } from "./paste/ForgottenLater";
import { ReceiptLine } from "./ReceiptLine";
import { ReferenceIcon } from "./ReferenceChip";
import { useSaidAt } from "./RowStamp";
import { asEmoji, useReactions } from "./reaction";
import type { Extent } from "./reaction-chip";
import { ReactionChip, ReactionRoom, reactDev, useReactionChip } from "./reactions";
import { readReferenceQuote, referenceAbout } from "./reference";
import { messageIdOf, plainText, quotedHead, quoteFor, splitReply, syloBubbleLabel, wordlessQuote } from "./reply";
import { endsIn, setFoot, useExtent } from "./row-foot";
import { type Edge, gapBetween } from "./row-gap";
import { useSyloBubbleReads, useTurnPlace, useUserRowReads } from "./row-reads";
import { BubbleBox, FrozenWords, SelectableWords, useWordSelectedAt } from "./SelectableWords";
import { StatusText } from "./StatusText";
import { SwipeBox, type SwipeReply, useSwipeReply } from "./SwipeReply";
import { SwipeSlide } from "./SwipeSlide";
import { SyloParts } from "./SyloParts";
import { openSyloSent, SyloSentFace } from "./SyloSentBubble";
import { sayFoot } from "./say-foot";
import { dropTouchSelection, holdIsSelection } from "./select-by-mouse";
import { offerSelected, selectionIn } from "./selected-words";
import { dropFor, NOT_SENT_AFTER_MS, pressFor, SENDING_SHOWN_MS, STILL_SENDING_MS, sendFoot, TRYING_MS, type Tried } from "./send-foot";
import { SIGNED_OUT_NOT_SENT } from "./signed-out";
import type { AssistantItem, UserItem } from "./store";
import { yourBubbleLabel } from "./sylo-reaction";
import { SYLO_SENT_HINT, syloSentLabel, syloSentTarget } from "./sylo-sent";
import { TaskCard } from "./TaskCard";
import { useIsChat, useThreadScope } from "./thread-scope";
import { useComputerName } from "./use-home-chat";
import { useStillSending, useUnconfirmed } from "./use-still-sending";
import { useTurnRow } from "./use-turn-row";
import { PILL_H, WorkLedger } from "./WorkLedger";
import { wideBubble, wordsKind } from "./words-kind";
import { YourWords } from "./YourWords";

const FRESH = 900;
/** How far the words a reply answers reach under your bubble's top edge, and what a reaction's chip keeps clear of them. */
const QUOTE_TUCK = 10;
const QUOTE_CLEAR = 3;
const NOT_SENT_SAID = (): string => t`Your message wasn’t sent.`;
/** What a press under your message does in Chat itself (a coding session's thread supplies its own: ./send-foot.ts `pressFor`). */
const CHAT_PRESS = { resend: resendLive, reach: reachLive };
const CHAT_DROP = { discard: discardLive };

/** Who writes the replies in this thread, as the rows name them: your Sylo in Chat, the program in a coding session (./thread-scope.ts `agent`). */
function useSpeaker(): string {
  const sylo = useAgentName();
  return useThreadScope().agent ?? sylo;
}

/**
 * Your message. One you just sent from the composer is the real row from its first frame: the store puts it in the commit that empties the field, and
 * it appears in place, as a row of history does (nothing rises out of the composer, nothing waits for a clock).
 */
const PersonBubble = memo(function PersonBubble({ item, thumbs }: { item: UserItem; thumbs: boolean }) {
  const { colors } = useTheme();
  const name = useSpeaker();
  // a thread of another kind (a coding session) is held, replied to and selected through its own store and says who writes in it (./thread-scope.ts)
  const scope = useThreadScope();
  const thread = useMessageThread();
  const { quote, body } = splitReply(item.text);
  // everything this row reads of the chat, in ONE subscription: every change of the chat (a streamed word included) asks each mounted row's
  // selectors once, so a row reading eight values with eight subscriptions cost eight asks
  // (the connection only for a message on its way, refused or in doubt: ./row-reads.ts)
  const waits = item.delivery !== undefined || item.doubt !== undefined;
  const { tail, connecting, signedOut, connected, link, home, selecting, selectAt, loading, whoseYours } = useUserRowReads(item.id, quote, waits);
  const sending = item.delivery === "sending";
  const [slow, setSlow] = useState(false);
  // a message that has not been taken in a while says so, and offers another try (./send-foot.ts), counted from when it was written (./still-sending.ts)
  const stuck = useStillSending(item.at, sending, connecting);
  // words in doubt in a Remote thread are not left "Checking": past NOT_SENT_AFTER_MS they say "Not sent", and a Retry counts the time again. A send the computer has not answered yet
  // is not in doubt: it is on its way, and its answer (taken, held for Allow, refused) is what the row then says
  const [pressedAt, setPressedAt] = useState(0);
  const unconfirmed = useUnconfirmed(item.doubt?.since ?? item.at, item.doubt?.how === "checking", pressedAt);
  useEffect(() => {
    if (!sending) {
      setSlow(false);
      return;
    }
    const t = setTimeout(() => setSlow(true), SENDING_SHOWN_MS);
    return () => clearTimeout(t);
  }, [sending]);
  const refused = item.delivery === "not_sent";
  // written while signed out: it can't reach your Sylo, so it says so instead of waiting dimmed for ever
  const unsent = sending && signedOut;
  // what a press of Try now found: it answers at once, and then follows the connection
  const [tried, setTried] = useState<Tried>("none");
  const triedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(triedTimer.current), []);
  if (!sending && tried !== "none") setTried("none");
  const foot = sendFoot({
    delivery: item.delivery,
    doubt: item.doubt,
    passive: scope.passive === true,
    signedOut,
    sendingFor: unconfirmed ? NOT_SENT_AFTER_MS : stuck ? STILL_SENDING_MS : slow ? SENDING_SHOWN_MS : 0,
    tried,
    connected,
    home,
    link,
  });
  const stuckFoot = foot !== null && foot.kind !== "again" && foot.kind !== "signed_out";
  // "Sent", "Delivered" or "Read" under the newest message of each (./message-words.ts); a message with something to press has that line instead
  const said = foot === null ? wordFor(item.receipt) : undefined;
  // when it was said, for the time beside the bubble on hover and in its menu
  const saidAt = useSaidAt(item);
  const tryNow = () => {
    haptic("commit");
    pressFor(scope, CHAT_PRESS, "try_now", item.id);
    setTried("trying");
    clearTimeout(triedTimer.current);
    triedTimer.current = setTimeout(() => setTried("done"), TRYING_MS);
  };
  // each change of the foot's words is said once, as it happens; never for a row that mounts with them
  // (a home line says itself: ./HomeFoot below)
  const footWords =
    foot === null || foot.kind === "signed_out" || foot.kind === "home" || foot.kind === "sending" || foot.kind === "waiting" || foot.kind === "checking"
      ? undefined
      : foot.words;
  const [footAtMount] = useState(footWords);
  const saidFoot = useRef(footAtMount);
  useEffect(() => {
    if (footWords === undefined || footWords === saidFoot.current) return;
    saidFoot.current = footWords;
    sayFoot(footWords);
  }, [footWords]);
  // Select, from this bubble's menu: its words selectable in place (./SelectableWords)
  useWordSelectedAt(selectAt, selecting);
  const [refusedAtMount] = useState(refused);
  // said and felt once, when it happens; never for a message that mounts already refused, nor for words that may have gone (`doubt`: they are not "not sent")
  const doubted = item.doubt !== undefined;
  useEffect(() => {
    if (!refused || refusedAtMount || doubted) return;
    haptic("error");
    announce(NOT_SENT_SAID(), { assertive: true });
  }, [refused, refusedAtMount, doubted]);
  // a voice message reads its length before its words
  const spoken = item.voice ? voiceSaid(t`Voice message, ${{ length: elapsedLabel(item.voice.ms) }}`, body) : body;
  // the words an opened message rests on (features/chat/open-message-mark.ts)
  const marked = useMarkedQuote(item.id, body);
  const rowRef = useRef<ComponentRef<typeof View>>(null);
  const holdRef = useRef<ComponentRef<typeof View>>(null);
  // what ends this row, for a chip on the row under it: your bubble, or "Not sent" under it
  const footOf = (extent: Extent | null) => (refused || unsent || stuckFoot || extent === null ? "wide" : extent);
  const reaction = RELEASE.chat.reactions ? item.reaction || undefined : undefined;
  const [own, measure, seen] = useExtent(rowRef, holdRef, (extent) => setFoot(item.id, footOf(extent)), reaction !== undefined);
  // the words a reply answers stand right over your bubble: its chip always gets room under them
  const chip = useReactionChip({ id: item.id, reaction, corner: "start", isLoading: loading, own, isUnder: !!quote });
  useDrawsOverRowAbove(rowRef, chip.emoji !== undefined);
  // "Not sent" can come without the bubble's layout changing
  useLayoutEffect(() => {
    const extent = seen.current;
    if (extent !== undefined) setFoot(item.id, refused || unsent || stuckFoot || extent === null ? "wide" : extent);
  }, [item.id, own, seen, refused, unsent, stuckFoot]);
  const words = (
    <BubbleFace side="me" tail={tail}>
      <MarkOverlay id={item.id} side="you" pointed={tail} />
      {item.voice ? <VoiceHeader id={item.id} voice={item.voice} /> : null}
      {item.voice && body === "" ? null : selecting ? (
        <View style={item.voice ? styles.transcript : null}>
          <SelectableWords text={body} at={selectAt} color={bubbleInk(colors)} />
        </View>
      ) : marked ? (
        <BubbleWords side="me" style={item.voice ? styles.transcript : null}>
          <MarkedWords words={body} quote={marked} side="you" />
        </BubbleWords>
      ) : (
        <YourWords text={body} style={item.voice ? styles.transcript : null} />
      )}
    </BubbleFace>
  );
  // the pictures and files it carries stand over its words, and are the whole bubble when there are no words (./attachments)
  const attached = item.attachments?.length ? item.attachments : undefined;
  // swiped right, the row answers itself: a voice message or a picture with no words is quoted as what it is
  const yours = {
    id: item.id,
    who: "you" as const,
    text: body,
    quoteAs: wordlessQuote({ voice: item.voice, attachments: attached }),
    seq: item.seq,
    ...saidAt,
    ...(attached ? { attached: attached.length } : {}),
  };
  const swipe = useSwipeReply({ id: item.id, enabled: thread.can.hold && quoteFor(yours) !== "" && !selecting, onReply: () => replyTo(yours, thread) });
  const whole = attached ? (
    <View style={styles.attachedStack}>
      <AttachmentsBlock refs={attached} thumbs={thumbs} />
      {body.trim() === "" ? null : words}
    </View>
  ) : (
    words
  );
  return (
    <View ref={rowRef} style={styles.userRow}>
      {swipe?.mark}
      {/* the row's own slide is a view of its own: the send's rise holds its transform. The swipe is on the bubble and its quote, not the row. */}
      <SwipeSlide swipe={swipe} said={saidAt.said} style={styles.userSwipe}>
        {quote ? (
          <QuotedAbove
            quote={quote}
            head={quotedHead("you", name, whoseYours)}
            whose={whoseYours}
            {...(item.replyToId === undefined ? null : { answers: item.replyToId })}
            name={name}
            side="you"
            swipe={swipe}
            onPress={() => thread.jump(item.id)}
          />
        ) : null}
        {/* the words you answered reach under your bubble's top: the chip's room starts below them */}
        <ReactionRoom chip={chip} extra={quote ? QUOTE_TUCK + QUOTE_CLEAR : 0} />
        <Holdable
          message={yours}
          name={name}
          label={yourBubbleLabel({
            name,
            body: body.trim() === "" && attached ? attachmentsLine(attached) : spoken,
            quote,
            notSent: refused || unsent,
            receipt: foot?.kind === "sending" || foot?.kind === "waiting" || foot?.kind === "checking" ? foot.words : said,
            reaction: reaction === undefined ? undefined : asEmoji(reaction),
          })}
          bubble={whole}
          enabled={thread.can.hold && !selecting}
          selecting={selecting}
          extraActions={[...(voiceActions(item.id, item.voice) ?? []), ...(quote && !readReferenceQuote(quote) ? [goToOriginal(item.id, thread)] : [])]}
          rootRef={holdRef}
          onRootLayout={measure}
          style={styles.userHold}
          swipe={swipe}
        >
          <ReactionChip chip={chip} />
        </Holdable>
        {item.voice?.local?.phase === "failed" ? (
          <VoiceFailure id={item.id} voice={item.voice} />
        ) : item.voice !== undefined && item.voice.local === undefined && item.voice.clip === undefined && item.delivery !== "not_sent" ? (
          <VoiceNotKept voice={item.voice} />
        ) : foot?.kind === "signed_out" ? (
          <Text variant="footnote" color="danger" style={styles.notSent}>
            {SIGNED_OUT_NOT_SENT()}
          </Text>
        ) : foot?.kind === "home" ? (
          <HomeFoot mark={foot.mark} />
        ) : foot !== null && foot !== undefined ? (
          <View style={styles.notSentRow}>
            <StatusText words={foot.words} variant="footnote" color={foot.kind === "again" ? "danger" : "secondary"} testID={`send-${foot.kind}`} />
            {foot.kind === "again" && item.voice === undefined ? (
              <Text variant="footnote" color="secondary" accessible={false} aria-hidden>
                ·
              </Text>
            ) : null}
            {foot.kind === "trying" || foot.kind === "sending" || foot.kind === "checking" || (foot.kind === "again" && item.voice !== undefined) ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={foot.action}
                accessibilityHint={foot.hint}
                onPress={() => {
                  if (foot.kind === "again") {
                    haptic("commit");
                    setPressedAt(Date.now());
                    pressFor(scope, CHAT_PRESS, "retry", item.id);
                  } else tryNow();
                }}
                style={styles.footAction}
                hitSlop={FOOT_SLOP}
                testID="send-again"
              >
                <Text variant="footnote" color="link" style={styles.sendAgain}>
                  {foot.action}
                </Text>
              </Pressable>
            )}
            {foot.kind === "again" && item.voice === undefined ? (
              <>
                <Text variant="footnote" color="secondary" accessible={false} aria-hidden>
                  ·
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={foot.drop}
                  accessibilityHint={foot.dropHint}
                  onPress={() => {
                    haptic("commit");
                    dropFor(scope, CHAT_DROP, item.id);
                  }}
                  style={styles.footAction}
                  hitSlop={FOOT_SLOP}
                  testID="send-delete"
                >
                  <Text variant="footnote" color="link" style={styles.sendAgain}>
                    {foot.drop}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </View>
        ) : (
          <ReceiptLine word={said} />
        )}
      </SwipeSlide>
    </View>
  );
});

/**
 * Words your Sylo sent into a coding session (`bySylo`, ./SyloSentBubble): held like any bubble (its menu, Select), and a tap opens the message or task that asked
 * for them. It has no delivery foot, reaction or swipe: the session took the words, and they are not the person's own.
 */
const SyloSentRow = memo(function SyloSentRow({ item }: { item: UserItem }) {
  const name = useSpeaker();
  const sylo = useAgentName();
  const thread = useMessageThread();
  const saidAt = useSaidAt(item);
  const { selecting, selectAt } = useUserRowReads(item.id, null);
  useWordSelectedAt(selectAt, selecting);
  const target = syloSentTarget(item.bySylo?.from);
  const words = selecting ? (
    <SelectableWords text={item.text} at={selectAt} />
  ) : (
    <Text variant="body" color="primary">
      {item.text}
    </Text>
  );
  return (
    <View style={styles.userRow}>
      <Holdable
        message={{ id: item.id, who: "you", text: item.text, quoteAs: "", seq: item.seq, ...saidAt }}
        name={name}
        label={syloSentLabel(sylo, item.text)}
        bubble={
          <SyloSentFace name={sylo} linked={target !== undefined}>
            {words}
          </SyloSentFace>
        }
        enabled={thread.can.hold && !selecting}
        selecting={selecting}
        press={target === undefined ? undefined : { run: () => openSyloSent(target), hint: SYLO_SENT_HINT() }}
        style={styles.userHold}
      />
    </View>
  );
});

/**
 * A message of yours as a row draws it: the person's own bubble, or your Sylo's when it sent the words into a coding session (`bySylo`, ./SyloSentBubble).
 * The choice holds no hooks, so a mark that arrives later never changes a row's hook order.
 */
/** `thumbs`: a coding session's bubble draws its pictures as small whole thumbnails, not the chat's cropped tiles. */
export const UserBubble = memo(function UserBubble({ item, thumbs = false }: { item: UserItem; thumbs?: boolean }) {
  return item.bySylo ? <SyloSentRow item={item} /> : <PersonBubble item={item} thumbs={thumbs} />;
});

/**
 * Under a message your Sylo's computer hasn't taken yet (./home-chat.ts): "Waiting for MacBook Air" while the relay holds it, "Kept here
 * until MacBook Air is back" once refused there. Nothing to press: it goes by itself. Said when it changes while shown (the strip over the
 * composer, a live region, says the computer is away).
 */
function HomeFoot({ mark }: { mark: "waiting" | "kept" }) {
  const words = homeFootLine(mark, useComputerName());
  const said = useRef(words);
  useEffect(() => {
    if (words === said.current) return;
    said.current = words;
    sayFoot(words);
  }, [words]);
  return (
    <View style={styles.notSentRow}>
      <Text variant="footnote" color="secondary">
        {words}
      </Text>
    </View>
  );
}

/** The Retry link is one line tall: 14 over and under it make the 44 pt target (the gap under the row is 16, so it reaches no row). */
const FOOT_SLOP = { top: 14, bottom: 14, left: 8, right: 8 };

/** How long a bubble is held before its menu opens: quick, as a messages app's. */
const HOLD_MS = 250;
const WEB = Platform.OS === "web";

/** A phone browser clicks where the finger lifts; after a hold, that click would land on the menu now under it. */
function swallowLiftClick() {
  const stop = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  document.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => document.removeEventListener("click", stop, { capture: true }), 400);
}

/**
 * A bubble you can hold: one firm tap, then its menu (./MessageMenu.tsx), the bubble lifted in place. A computer: its actions beside it on hover
 * (./HoverActions.tsx). A touch screen's browser: the hold, and a ⋯ on
 * keyboard focus. VoiceOver and TalkBack: the menu's actions are the bubble's own.
 */
export function Holdable({
  message,
  name,
  label,
  bubble,
  menuBubble,
  enabled = true,
  extraActions,
  hasChipAtEnd = false,
  isGroup = false,
  selecting = false,
  rootRef,
  onRootLayout,
  style,
  swipe = null,
  press,
  children,
}: {
  message: Omit<HeldMessage, "frame">;
  name: string;
  label: string;
  bubble: ReactNode;
  /** The bubble as it lifts in the menu (Sylo's: its words settled); the bubble itself by default. */
  menuBubble?: ReactNode;
  enabled?: boolean;
  /** More of the bubble's own actions for VoiceOver and TalkBack (a link in its words), after the menu's. */
  extraActions?: { key: string; label: string; run: () => void }[];
  /** A reaction's chip stands on the bubble's top end corner: the web's ⋯ sits under it. */
  hasChipAtEnd?: boolean;
  /**
   * The bubble holds controls of its own (a laid-out reply's buttons, a table read row by row): screen readers reach each of them, so the
   * holder is no single element. Its menu stays a hold (or the web's ⋯) away.
   */
  isGroup?: boolean;
  /** Its words are selected (Select): no press on them, so a hold, a drag and a tap on the words are the system's own (./SelectableWords). */
  selecting?: boolean;
  /** The bubble's own box (this view), and when its layout changes: the row measures it for its reaction's chip. */
  rootRef?: RefObject<ComponentRef<typeof View> | null>;
  onRootLayout?: () => void;
  style?: ViewStyleProp;
  /** The row's swipe to reply, on this bubble's box alone: a swipe that starts beside it is the chat's (the sidebar's). */
  swipe?: SwipeReply | null;
  /** A tap on the bubble opens something (words your Sylo sent lead to the message that asked for them); with none, a tap does nothing. */
  press?: { readonly run: () => void; readonly hint: string } | undefined;
  children?: ReactNode;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const thread = useMessageThread();
  const box = useRef<ComponentRef<typeof View>>(null);
  const [held, setHeld] = useState<HeldMessage | null>(null);
  // the menu is on screen: the bubble hides under its lifted copy, so its words never show twice. Its opacity is the UI thread's, set by the menu in
  // the frame the copy covers it and the frame the copy lands back on it (./MessageMenu.tsx `veil`)
  const veil = useSharedValue(1);
  const veiled = useAnimatedStyle(() => ({ opacity: veil.get() }));
  const [focusMore, setFocusMore] = useState(false);
  // a computer's row of actions beside the bubble (./HoverActions.tsx): a right-click opens its menu at the pointer
  const bar = useRef<HoverActionsHandle>(null);
  const open = (at?: { x: number; y: number }) => {
    // holding a bubble ends Select on another; its Done pill goes first, so this one is measured where it then sits
    const selecting = !!thread.store.getState().selecting;
    if (selecting) thread.store.getState().setSelecting(null);
    const measure = () =>
      box.current?.measureInWindow((x, y, width, height) => {
        haptic("heavy");
        const keyboard = !WEB && KeyboardController.isVisible() ? KeyboardController.state().height : 0;
        setHeld({ ...message, frame: { x, y, width, height }, keyboard, at });
      });
    if (selecting) requestAnimationFrame(measure);
    else measure();
  };
  // the desktop: a right-click opens the message's menu at the pointer (a touch screen's browser: the hold's); with words selected, the
  // browser's own menu (its Copy) stays
  const onContextMenu = (e: { preventDefault: () => void; clientX?: number; clientY?: number }) => {
    if (!(window.getSelection()?.isCollapsed ?? true)) return;
    e.preventDefault();
    if (FINE_POINTER && bar.current && typeof e.clientX === "number" && typeof e.clientY === "number") bar.current.openMenuAt(e.clientX, e.clientY);
    else if (!held) open();
  };
  useEffect(() => {
    if (__DEV__ && enabled) reactDev.open = open;
  });
  // the web selects in the page itself, across the bubble's own blocks: what Select's Reply reads (iOS's field says its own, ./SelectableWords.tsx)
  useEffect(() => (WEB && selecting ? offerSelected(() => selectionIn(box.current)) : undefined), [selecting]);
  const actions = enabled ? messageActions(message, thread) : [];
  const more = enabled ? (extraActions ?? []) : [];
  const root = (
    // why the row, not the bubble: the actions are the bubble's sibling, so the bubble's hover ended as the pointer reached them;
    // kept while the words stream too, so a pointer resting on a reply as it lands shows its ⋯
    <Animated.View
      // never flattened away: the veil would otherwise make this a native view of its own mid-hold, and moving the menu's Modal into it
      // dismisses the menu the moment it shows
      collapsable={false}
      ref={rootRef}
      onLayout={onRootLayout}
      style={[style, veiled]}
      {...(WEB && FINE_POINTER && enabled
        ? ({ onPointerEnter: () => hoverRow.enter(message.id), onPointerLeave: () => hoverRow.leave(message.id) } as object)
        : null)}
    >
      {selecting ? (
        <View ref={box} collapsable={false}>
          <BubbleBox.Provider value={box}>{bubble}</BubbleBox.Provider>
        </View>
      ) : (
        <Pressable
          // the pressable is the bubble's measured box itself (it is never flattened away), not a view inside it
          ref={box}
          onLongPress={
            enabled
              ? (e) => {
                  const startedBy = (e.nativeEvent as { type?: string }).type;
                  // a mouse held down is the start of a selection (./select-by-mouse.ts): its menu is the right click and the ⋯
                  if (holdIsSelection(WEB, startedBy)) return;
                  dropTouchSelection(WEB, startedBy);
                  if (WEB && startedBy === "touchstart") swallowLiftClick();
                  // where the finger is held, on the screen: the menu's Select starts on the word under it
                  const { pageX, pageY } = e.nativeEvent;
                  open(typeof pageX === "number" && typeof pageY === "number" ? { x: pageX, y: pageY } : undefined);
                }
              : undefined
          }
          onPress={press?.run}
          delayLongPress={HOLD_MS}
          // the web: a click does nothing unless the bubble leads somewhere, so no hand and no Tab stop; the ⋯ is each message's keyboard path
          tabIndex={WEB ? (press ? 0 : -1) : undefined}
          style={WEB ? ({ cursor: press ? "pointer" : "default" } as unknown as Style) : undefined}
          {...(WEB && enabled ? ({ onContextMenu } as object) : null)}
          accessible={!isGroup}
          accessibilityRole={press ? "button" : undefined}
          accessibilityHint={press?.hint}
          accessibilityLabel={isGroup ? undefined : label}
          accessibilityActions={
            enabled && !isGroup
              ? [
                  ...actions.map((a) => ({ name: a.key, label: a.label })),
                  ...more.map((a) => ({ name: a.key, label: a.label })),
                  { name: "menu", label: t`More options` },
                ]
              : undefined
          }
          onAccessibilityAction={(e) =>
            e.nativeEvent.actionName === "menu" ? open() : [...actions, ...more].find((a) => a.key === e.nativeEvent.actionName)?.run()
          }
        >
          {bubble}
        </Pressable>
      )}
      {children}
      {/* a computer: the message's actions beside it while the pointer is on it, its time at the head of their menu */}
      {WEB && FINE_POINTER && enabled ? <HoverActions ref={bar} message={message} bubble={box} hasChipAtEnd={hasChipAtEnd} /> : null}
      {/* a touch screen's browser: the ⋯ is the keyboard's way to the hold's menu (a finger holds the bubble) */}
      {WEB && !FINE_POINTER && enabled ? (
        <PressableScale
          onPress={() => open()}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Message options`}
          focusRing
          // keyboard focus shows it; the focus the menu hands back after a click doesn't keep it showing
          onFocus={(e) => setFocusMore((e.nativeEvent.target as unknown as HTMLElement).matches?.(":focus-visible") ?? true)}
          onBlur={() => setFocusMore(false)}
          // unseen, it takes no pointer: a touch browser never hovers, so a tap on a bubble's top corner opened the menu through it (Tab still reaches it)
          containerStyle={[
            message.who === "you" ? styles.moreYou : hasChipAtEnd ? styles.moreSyloChip : styles.moreSylo,
            focusMore || held ? null : NO_POINTER,
          ]}
          style={[styles.more, { backgroundColor: colors.bg.surfaceRaised, opacity: focusMore || held ? 1 : 0 }, styles.fade]}
        >
          <SymbolView name={{ ios: "ellipsis", android: "more_horiz", web: "more_horiz" }} size={16} tintColor={colors.text.secondary} />
        </PressableScale>
      ) : null}
      {held ? (
        <MessageMenu
          held={held}
          name={name}
          veil={veil}
          onShow={() => undefined}
          onRestore={() => undefined}
          onClose={() => {
            veil.set(1);
            setHeld(null);
          }}
          bubble={menuBubble ?? bubble}
        />
      ) : null}
    </Animated.View>
  );
  return <SwipeBox swipe={swipe}>{root}</SwipeBox>;
}

/** Sylo's words in their bubble: holdable once whole, your reaction on its corner, and selectable in place after Select. */
function SyloBubble({
  turn,
  name,
  tail,
  isTop,
  onFoot,
}: {
  turn: AssistantItem;
  name: string;
  tail: boolean;
  /** Nothing of its turn stands over the bubble (no ledger, no browser): a chip on it may be drawn over the row above. */
  isTop: boolean;
  /** The bubble across the row, and whether it is the last thing here (nothing under it but room): told after each layout. */
  onFoot: (extent: Extent | null, isLast: boolean) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const kept = useReactions((s) => s.byMessage[messageIdOf(turn)]);
  // live: your Sylo's, or this device's until your Sylo shows it back; one only an earlier build kept here shows until it goes up (./link.ts)
  const reaction = RELEASE.chat.reactions ? (turn.seq === undefined ? (kept ?? turn.reaction) : (turn.reaction ?? kept)) : undefined;
  const outerRef = useRef<ComponentRef<typeof View>>(null);
  const holdRef = useRef<ComponentRef<typeof View>>(null);
  const tellFoot = (extent: Extent | null) => onFoot(extent, endsIn(outerRef.current, holdRef.current));
  const [own, measure] = useExtent(outerRef, holdRef, tellFoot, reaction !== undefined);
  // a reply of your Sylo's that quotes a message (client protocol, rule 261): the quote over the bubble, as yours stands over yours
  const { quote, body } = splitReply(turn.text);
  // what this bubble reads of the chat, in one subscription (see UserBubble)
  const { loading, whose, selecting, selectAt } = useSyloBubbleReads(turn.id, quote);
  const { trusted } = useThreadScope();
  const thread = useMessageThread();
  const isChat = useIsChat();
  const openFromWords = use(LinkOpen);
  const saidAt = useSaidAt(turn);
  const chip = useReactionChip({ id: turn.id, reaction, corner: "end", isLoading: loading, own, isUnder: !isTop || !!quote });
  useDrawsOverRowAbove(outerRef, chip.emoji !== undefined);
  // what sits under the bubble (Done, while its words are selected; a quote or a reaction on it) can change without the bubble's own layout
  // changing; the bubble's own layout is told by `measure`. Not every render: a reply that streams renders on each draw, and this reads the layout.
  // The list is the dependencies, not every value the effect reads: `measure` only reads the refs and is made again each render
  const hasQuote = quote !== null;
  const reactionShown = chip.emoji !== undefined;
  const measuredOnce = useRef(false);
  useLayoutEffect(() => {
    // the first reading is the mount's own (`useExtent`)
    if (measuredOnce.current) measure();
    measuredOnce.current = true;
  }, [selecting, hasQuote, reactionShown, turn.textDone]);
  useWordSelectedAt(selectAt, selecting);
  const face = [styles.them, { backgroundColor: bubbleFill(colors, "them") }, tail ? null : styles.roundThem];
  // a reply with no steps before it grows out of the typing dots' bubble, in place, once they've shown; one that takes
  // over dots that never showed (they wait a beat under Sylo's own bubble) comes in as a new bubble does
  const dots = typingSizes.get(turn.id);
  const [from] = useState(() => (!turn.textDone && !turn.steps.length && dots && Date.now() >= dots.seenAt ? dots : undefined));
  const [rise] = useState(() => !turn.textDone && !!dots && !from);
  // only a bubble that comes in new animates its box
  const OuterView = (rise ? Animated.View : View) as typeof Animated.View;
  // decided once, as the bubble first shows: the copy lifted out of it when it's held wraps its words the same way
  const [keepLastWords] = useState(() => wholeAtMount(!turn.textDone, turn.textAt));
  // a literal line (rule 982, such as a held call's) draws its characters as they are, never Markdown, a link or a block; a reply that lays something
  // out (a `sylo-ui` block, ./ui) draws its words and its block inside the one bubble, in the order written; a held call's line from before nothing waited for a yes is no longer drawn
  // (the card is gone), and any other literal line stays the plain bubble. None of the three is read out of a thread that is not trusted (./words-kind): its words stay words
  const { literal, held, laidOut } = wordsKind(body, turn.textDone, trusted);
  const spans = laidOut || held !== undefined;
  // `replaced` remounts the words when the server's safety pass swaps the whole reply: one frame, already settled. Every reply is drawn
  // through SyloParts, laid out or not, so a reply whose block begins mid-stream keeps its first bubble (the same tree), never re-veils it
  const words = (streaming: boolean) => (
    <SyloParts
      key={turn.replaced ?? 0}
      body={body}
      literal={literal}
      held={held}
      laidOut={laidOut}
      streaming={streaming}
      updatedAt={turn.textAt}
      from={streaming ? from : undefined}
      tail={tail}
      keepLastWords={keepLastWords}
      messageKey={messageIdOf(turn)}
      markId={turn.id}
      selectWhileStreaming={!isChat}
    />
  );
  // swiped right, the row answers itself, once its words are done (the menu's Reply is the same)
  const swipe = useSwipeReply({
    id: turn.id,
    enabled: thread.can.hold && turn.textDone && !selecting && quoteFor({ text: body }) !== "",
    onReply: () => replyTo({ id: turn.id, ...(turn.serverId === undefined ? null : { serverId: turn.serverId }), who: "sylo", text: body }, thread),
  });
  return (
    <OuterView ref={outerRef} style={rise ? appearStyle(reduced) : null}>
      {swipe?.mark}
      <SwipeSlide swipe={swipe} said={saidAt.said}>
        {quote ? (
          <QuotedAbove
            quote={quote}
            head={quotedHead("sylo", name, whose)}
            whose={whose}
            name={name}
            side="sylo"
            swipe={swipe}
            onPress={() => thread.jump(turn.id)}
          />
        ) : null}
        <ReactionRoom chip={chip} />
        <Holdable
          message={{
            id: turn.id,
            ...(turn.serverId === undefined ? null : { serverId: turn.serverId }),
            who: "sylo",
            text: body,
            seq: turn.seq,
            ...(turn.seqs === undefined ? null : { seqs: turn.seqs }),
            reaction,
            // Chat's go to your Sylo once the message has a place in its record; a thread of another kind keeps them in its own store (its `react`)
            reactable: turn.seq !== undefined || !isLive() || !isChat,
            reportable: thread.can.report && turn.trigger !== "first-run" && (turn.phase === "done" || turn.phase === "stopped"),
            ...saidAt,
          }}
          name={name}
          // while it streams, the words are read out once whole (./link.ts): a label of the whole reply, redone every draw, said nothing more
          label={turn.textDone ? syloBubbleLabel(name, turn.text) : t`${name} is writing`}
          isGroup={spans}
          bubble={
            selecting ? (
              <View style={face}>
                {/* the web selects across the bubble's own blocks, so its words keep their look; Android can't select across Texts */}
                {WEB && !spans ? (
                  <StreamingText text={body} streaming={false} veil={bubbleFill(colors, "them")} variant="body" keepLastWords={keepLastWords} />
                ) : (
                  <FrozenWords text={plainText(body)} at={selectAt} />
                )}
              </View>
            ) : (
              words(!turn.textDone)
            )
          }
          // a laid-out reply lifts into the menu as it looks, but nothing in the copy answers a tap
          menuBubble={turn.textDone ? spans ? <View pointerEvents="none">{words(false)}</View> : words(false) : undefined}
          enabled={thread.can.hold && turn.textDone && !selecting}
          selecting={selecting}
          // each link in the words, for VoiceOver and TalkBack (the bubble is one element to them)
          extraActions={
            turn.textDone
              ? [
                  ...linksIn(body)
                    .filter((l) => !deadAppLink(l.href) && !isDeadWebLink(l.href))
                    .map((l, i) => ({
                      key: `link-${i}`,
                      label: l.href.startsWith("tel:")
                        ? t`Call ${{ link: l.text }}`
                        : l.href.startsWith("sylo://")
                          ? t`Go to ${{ link: l.text }}`
                          : t`Open ${{ link: l.text }}`,
                      run: () => openFromWords(l.href),
                    })),
                  ...(quote && !readReferenceQuote(quote) ? [goToOriginal(turn.id, thread)] : []),
                ]
              : undefined
          }
          hasChipAtEnd={chip.emoji !== undefined}
          rootRef={holdRef}
          // while the reply is written its bubble's extent is nobody's: it is read once the words are done (below)
          onRootLayout={turn.textDone ? measure : undefined}
          style={held !== undefined || laidOut ? styles.partsHold : wideBubble(body, laidOut) ? styles.themHoldWide : styles.themHold}
          swipe={swipe}
        >
          <ReactionChip chip={chip} label={t`Your reaction`} onPress={() => thread.store.getState().react(turn.id, null)} />
        </Holdable>
      </SwipeSlide>
    </OuterView>
  );
}

/** The typing dots' bubble's size, by turn, and when the dots show: the reply's bubble grows out of it when no step came between. */
const typingSizes = new Map<string, { width: number; height: number; seenAt: number }>();
const DOTS_HUSH = 450; // ms the dots wait under Sylo's own bubble: its next paragraph lands well inside it, so they show only for a real pause

/** The bubble's action that goes to the message a reply answers: the quote over it is a tap for the eye, this is the same for VoiceOver and TalkBack. */
function goToOriginal(id: string, thread: MessageThread): { key: string; label: string; run: () => void } {
  return { key: "go-to-original", label: t`Go to the message it answers`, run: () => thread.jump(id) };
}

/**
 * The words a reply answers, over its bubble: who replied to whom, then them in a faint bubble. Yours tucks under your bubble; your Sylo's
 * stands just over its own, outlined, since the two share a colour.
 */
function QuotedAbove({
  quote,
  head,
  whose,
  answers,
  name,
  side,
  swipe,
  onPress,
}: {
  quote: string;
  head: string;
  whose: "you" | "sylo" | null;
  /** The id of the message it answers, when the reply names it: the quote may be a part of its words. */
  answers?: string;
  name: string;
  side: "you" | "sylo";
  swipe: SwipeReply | null;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const sylos = side === "sylo";
  // a message about a fact, a routine, a post…: the thing, with its own icon, in place of the words of a reply
  const about = readReferenceQuote(quote);
  // the words of a message that was deleted: the chip says so instead (./deleted-quote.ts)
  const gone = useDeletedMessages((s) => quoteGone(quote, whose, s.list) || replyTargetGone({ messageId: answers, quote }, s.list, whose));
  return (
    <SwipeBox swipe={swipe} part="quote">
      <View style={sylos ? styles.quotedSylo : styles.quoted} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={sylos ? styles.quotedHeadSylo : styles.quotedHead}>
          {about ? (
            <ReferenceIcon kind={about.kind} color={colors.text.tertiary} size={14} />
          ) : (
            <SymbolView name={{ ios: "arrowshape.turn.up.left.fill", android: "reply", web: "reply" }} size={13} tintColor={colors.text.tertiary} />
          )}
          <Text variant="footnote" color="tertiary">
            {about ? referenceAbout(about.kind) : gone ? deletedHead(side, name) : head}
          </Text>
        </View>
        {/* a tap goes to the message it answers; VoiceOver and TalkBack have it as the bubble's action (goToOriginal), the quote itself is hidden to them */}
        <Pressable
          onPress={about || gone ? undefined : onPress}
          disabled={about !== null || gone}
          style={[styles.quote, { backgroundColor: bubbleFill(colors, "them") }, sylos ? [styles.quoteSylo, { borderColor: colors.border.default }] : null]}
        >
          <Text variant="subheadline" color="secondary" numberOfLines={3}>
            {about ? about.label : gone ? DELETED_QUOTE() : quote}
          </Text>
        </Pressable>
      </View>
    </SwipeBox>
  );
}

const TAIL_H = 4; // the end's own breath under its last line (it goes when the turn stops being the end)

/** No message ids: the turn is not there. */

export const AssistantTurn = memo(function AssistantTurn({
  id,
  onHeroLayout,
}: {
  id: string;
  /** The first-run hero's bottom, from the turn's top (pt). */
  onHeroLayout?: (bottom: number) => void;
}) {
  useLanguageUpdates();
  // the row, where it ends a run, and whether it is the last: one subscription (see UserBubble). Not the item: the row's words come
  // from `useTurnRow`, which holds still while a draw only wrote more of them (./stable-turn), and an item here would draw the row on each word
  const { tail, isLast } = useTurnPlace(id);
  // the turn as it was while a draw only wrote more of its words: those reach the screen through `Words` (./stable-turn)
  const turn = useTurnRow(id);
  // a call's ask is drawn once, as its block at the foot of the chat: the same question's words and choice card aren't (features/call/ask-fold.ts)
  const askFold = foldOfKey(useCall((s) => (turn ? askFoldKey(turn, s.calls, s.asked) : "")));
  // read from the screen's loop owner, not a prop: the list re-renders a row only when its own item changes, so a prop went stale on scroll.
  // A boolean of its own, so the row draws only when it gains or loses the loop (a context value drew every row on screen at each message)
  const ownsLoop = useOwnsLoop(id);
  // whether the person's own key answers: a model-trouble line leads to Model settings only then, or when it names their model (./model-notice.ts)
  const ownModel = useModel((s) => s.flow.held?.use === "key");
  // under Sylo's end message of an import that was forgotten since, the quiet line that says so (./paste/ForgottenLater); the message itself is never changed
  const forgottenLater = useForgottenLater(turn?.importSource);
  // the end of the chat, read where it's true (`isLast` above): the list re-renders a row only when its own item
  // changes, so an index-based prop stays stale on the row above a new message (the tail kept its space over Sylo's next words)
  useEffect(
    () => () => {
      typingSizes.delete(id);
    },
    [id],
  );
  // What ends this row, for a chip on the row under it: Sylo's bubble when its words are whole and nothing is laid out under them
  // (a card, a receipt, Done), else something wide. Read from the layout, so whatever comes to sit under the words counts.
  const wordsRef = useRef<ComponentRef<typeof View>>(null);
  const flipRef = useRef<ComponentRef<typeof View>>(null);
  const bubbleFoot = useRef<{ extent: Extent | null; isLast: boolean } | null>(null);
  const isWhole = !!turn?.text && turn.textDone;
  const tellFoot = () => {
    const bubble = bubbleFoot.current;
    setFoot(id, isWhole && bubble?.extent && bubble.isLast && endsIn(flipRef.current, wordsRef.current) ? bubble.extent : "wide");
  };
  useLayoutEffect(tellFoot);
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  // the parts of one reply sit apart by the row gap between their edges, as its rows do (./row-gap)
  const name = useSpeaker();
  const [fresh] = useState(() => !!turn && Date.now() - turn.startedAt < FRESH);
  // a turn that is over when its row first draws (all of a thread's history) has nothing to fold or glide, and a plain view costs less than an animated one
  const [still] = useState(() => !!turn && isOver(turn) && !turn.steps.length);
  const TurnView = (fresh ? Animated.View : View) as typeof Animated.View;
  // the ledger's live heights (its steps while they run, and the pill), written by its layout: a
  // ref, so a growing ledger never re-renders the turn (a re-render per layout jolted the list)
  const measuredRef = useRef({ steps: 0, pill: PILL_H });
  // a call's card and its ask block (drawn in the row that holds the ask's choice card) cast their shadow past the row's box: on the web the list
  // clips a row to it (a grey slab under the card in light), so while the turn has one of them its cell lets the shadow out (./cell-overflow.web.ts)
  const callRef = useRef<ComponentRef<typeof View>>(null);
  useDrawsOverRowAbove(callRef, !!turn?.phoneCall || !!askFold?.block);
  const [flip, setFlip] = useState({ id: 0, from: 0 });
  // The fold. `fold` = how far the content below glides up while the ledger folds: pt, or
  // 'measured' (the ledger's own heights, read by the glide's layout effect: a render never reads a
  // ref); `gen` keys the content below so the commit that swaps to the folded layout also hands it a
  // fresh, un-moved transform: layout and transform change in ONE commit, so nothing flashes. The
  // fold starts in the render where the turn ends (state set during render), so the ledger is
  // `folding` in the very commit that finishes it: a commit later, its steps would already be gone.
  const over = !!turn && isOver(turn);
  const [fold, setFold] = useState<Fold>(0);
  // how far the fold will glide, known before it starts (the ledger reports it once its steps are all done), so the glide can be a CSS
  // animation that starts in the very commit the steps leave in
  const [settledBy, setSettledBy] = useState(0);
  const [gen, setGen] = useState(0);
  const [wasOver, setWasOver] = useState(over);
  const [initiallyOver] = useState(over);
  if (wasOver !== over) {
    setWasOver(over);
    if (over && turn?.steps.length) setFold(settledBy > 0 ? settledBy : "measured");
  }
  const landed = () => {
    setFold(0);
    setGen((g) => g + 1);
  };
  // a picture the turn is making holds its place as a card before the turn is over (thread-map's `withMaking`); once one has, the row's cards stay drawn, so the
  // picture that takes the place lands in the same card and never mounts anew between the place going and the turn ending
  const making = !!turn?.artifacts?.some((a) => a.artifact.kind === "picture" && a.artifact.state === "making");
  const [madeHere, setMadeHere] = useState(making);
  if (making && !madeHere) setMadeHere(true);

  if (!turn) return null;
  const shownRequests = requestCards(askFold?.hideCard ? turn.requests?.filter((entry) => entry.request.id !== askFold.hideCard) : turn.requests);
  const cardsTurn = shownRequests.length === (turn.requests?.length ?? 0) ? turn : { ...turn, requests: [...shownRequests] };
  const waiting = turn.phase === "waiting";
  const note = turn.serverId === undefined ? undefined : crossNoteOf(turn.serverId, turn.text);
  // cards and approvals wait for the ledger's fold to land (one spell at a time): they
  // mount in the commit that hands the content its folded layout, so the fold never remounts them
  const extras = over && (initiallyOver || gen > 0 || !turn.steps.length);
  const cardsNow = extras || madeHere;
  const writing = !turn.textDone;
  // what stands over a part of the reply: its ledger, its task chip or its call before the words, and the words themselves after (the parts sit one row gap apart: ./row-gap)
  const pictured = !!turn.pictures?.length || !!turn.galleries?.length;
  const beforeWords = turn.steps.length > 0 || pictured || !!turn.started || !!turn.phoneCall;
  const above = !!turn.text || beforeWords;
  // each part's room above it is the row gap between its own edge and the nearest part above it (words, or a card: the call, the chip, the cards, the receipts), ./row-gap
  const cardAbove = !!turn.started || !!turn.phoneCall;
  const wordsShown = !!turn.text && !askFold?.hideText;
  const cardsDrawn =
    !!askFold?.block ||
    (extras && (!!turn.cards?.length || (!!turn.approval && RELEASE.chat.approvals) || hasReceipts(turn))) ||
    (cardsNow && (!!turn.artifacts?.length || !!cardsTurn.requests?.length));
  const edgeBeforeCards: Edge = wordsShown ? "words" : cardAbove ? "card" : "words";
  const toCard = { marginTop: gapBetween("words", "card") };
  const toWords = (over: Edge) => ({ marginTop: gapBetween(over, "words") });

  return (
    <TurnView
      style={[styles.turn, fresh ? appearStyle(reduced) : null]}
      // only while it truly works: a finished reply must not announce "working" (an empty label clears a stale one on Android)
      accessibilityLabel={
        writing && !turn.text && (turn.phase === "waiting" || turn.phase === "working" || turn.phase === "writing") ? t`${name} is working` : ""
      }
    >
      {turn.trigger === "first-run" ? <FirstRunHero name={name} onLayout={onHeroLayout} /> : null}

      {/* before the first event, the typing wave is the screen’s one loop; a picture being made is its own sign of work, and the one loop then */}
      {waiting && !making ? (
        <Animated.View
          style={[styles.typing, { backgroundColor: bubbleFill(colors, "them") }, turn.afterSylo ? appearStyle(reduced, DOTS_HUSH) : null]}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            typingSizes.set(id, { width, height, seenAt: typingSizes.get(id)?.seenAt ?? Date.now() + (turn.afterSylo ? DOTS_HUSH : 0) });
          }}
        >
          <TypingWave style={styles.wave} />
        </Animated.View>
      ) : null}

      {turn.steps.length ? (
        <WorkLedger
          turn={turn}
          ownsLoop={ownsLoop}
          folding={fold !== 0}
          measuredRef={measuredRef}
          onSettled={(dy) => setSettledBy((was) => (Math.abs(was - dy) < 0.5 ? was : dy))}
          onFoldRequest={(dy) => setFold(dy)}
          onUnfold={(dy) => setFlip((f) => ({ id: f.id + 1, from: -dy }))}
        />
      ) : null}

      <Glide key={gen} by={fold} measuredRef={measuredRef} onLanded={landed} fadeIn={reduced && gen > 0} plain={still}>
        {/* a phone call your Sylo makes for you: one card that changes with the call (features/call) */}
        {turn.phoneCall ? (
          <View ref={callRef}>
            <LiveCallCard callId={turn.phoneCall.callId} turnId={turn.id} name={name} />
          </View>
        ) : null}
        <FlipHome flip={flip} ref={flipRef} plain={still}>
          {/* the pictures its tools gave back (a Remote thread), under the ledger and over the words, whatever the ledger shows */}
          {turn.pictures?.length || turn.galleries?.length ? (
            <View style={turn.steps.length ? toCard : null}>
              {turn.pictures?.length ? <AttachmentsBlock refs={turn.pictures} side="them" /> : null}
              {/* what a SendUserFile call handed over: its grid with its caption under it, the viewer paging across just those pictures */}
              {turn.galleries?.map((gallery, i) => (
                <View key={gallery.key} style={turn.pictures?.length || i > 0 ? styles.galleryGap : null}>
                  <AttachmentsBlock refs={gallery.pictures} side="them" caption={gallery.caption} threeUp />
                </View>
              ))}
            </View>
          ) : null}
          {/* a task this turn started: one card, never its steps (./started.ts) */}
          {turn.started ? (
            // a task making an app is drawn as the app (rule 172, `run_app`): its tile and name, never the task's name
            turn.started.app ? (
              <View style={cardHold}>
                <AppCard started={{ ...turn.started, app: turn.started.app }} />
              </View>
            ) : (
              <View style={cardHold}>
                <TaskCard runId={turn.started.runId} title={turn.started.title} emoji={turn.started.emoji} />
              </View>
            )
          ) : null}
          {turn.text && !askFold?.hideText ? (
            <View ref={wordsRef} style={beforeWords ? toWords(cardAbove ? "card" : "words") : null}>
              {/* a note from another chat or task says whom it is from; a task's message in another chat, or its question, names the task (lab, ./needs) */}
              {note ? <NoteLine from={note.from} /> : null}
              {turn.runId !== undefined ? <TaskCaption runId={turn.runId} asking={(turn.requests?.length ?? 0) > 0} /> : null}
              {/* a failed turn's words have its failure line's bubble under them */}
              <SyloBubble
                turn={note ? { ...turn, text: note.words } : turn}
                name={name}
                tail={tail && turn.phase !== "failed"}
                isTop={turn.trigger !== "first-run" && !turn.steps.length}
                onFoot={(extent, isLast) => {
                  bubbleFoot.current = { extent, isLast };
                  tellFoot();
                }}
              />
            </View>
          ) : null}

          {forgottenLater !== undefined && turn.text ? (
            <View style={toWords("words")}>
              <ForgottenLater note={forgottenLater} />
            </View>
          ) : null}

          {/* a line that says the person's model couldn't be reached: the way to Model settings, to switch provider or model (./model-notice.ts) */}
          {linksToModelSettings(modelNoticeOf(turn.text), ownModel) ? (
            <View style={toWords(edgeBeforeCards)}>
              <ModelNoticeLink />
            </View>
          ) : null}

          {extras && turn.cards?.length ? (
            <View style={[cardHold, above ? toCard : null]}>
              <CardsStrip turn={turn} name={name} />
            </View>
          ) : null}
          {/* the sample chat's approvals: only its scripted turns carry one (a real approval docks above the composer: approval/ApprovalDock) */}
          {extras && turn.approval && RELEASE.chat.approvals ? (
            <View style={[cardHold, above ? toCard : null]}>
              {/* money is a slide and Face ID; every other yes is a tap on its own card */}
              {turn.approval.kind === "money" ? <ApprovalCard turn={turn} name={name} /> : <SampleApproval turn={turn} name={name} />}
            </View>
          ) : null}
          {cardsNow && (turn.artifacts?.length || cardsTurn.requests?.length) ? (
            <View style={[cardHold, above ? toCard : null]}>
              <TurnCards turn={cardsTurn} name={name} />
            </View>
          ) : null}
          {askFold?.block ? (
            <View ref={callRef} style={[cardHold, (turn.text && !askFold.hideText) || beforeWords ? toCard : null]}>
              <CallAskBlock callId={askFold.callId} turnId={turn.id} name={name} />
            </View>
          ) : null}
          {/* what your Sylo noted, changed or forgot in this reply, each with its way back (the sample chat: the line it kept) */}
          {extras && hasReceipts(turn) ? (
            <Animated.View style={[above ? toCard : null, initiallyOver ? null : appearStyle(reduced)]}>
              <TurnReceipts turn={turn} />
            </Animated.View>
          ) : null}

          {turn.phase === "stopped" && !turn.moved ? (
            // the turn's own 16 under the ledger, as Sylo's words and its failure line keep
            <Animated.View style={[toWords(cardsDrawn ? "card" : edgeBeforeCards), gen === 0 ? appearStyle(reduced) : null]}>
              <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
                {unbroken(t`Stopped. I haven’t done anything else.`, true)}
              </Text>
            </Animated.View>
          ) : null}
          {turn.phase === "failed" ? (
            // the failure line is Sylo's reply, so it keeps prose's 16 under the ledger
            <Animated.View style={[above ? toWords(cardsDrawn ? "card" : edgeBeforeCards) : null, gen === 0 ? appearStyle(reduced) : null]}>
              <View style={[styles.them, { backgroundColor: bubbleFill(colors, "them") }, tail ? null : styles.roundThem]}>
                <Text variant="body" lineBreakStrategyIOS="push-out">
                  {/* the last two words together: push-out alone doesn't always take */}
                  {unbroken(failureLine(turn.failure), true)}
                </Text>
              </View>
            </Animated.View>
          ) : null}
        </FlipHome>
      </Glide>
      {isLast ? <View style={styles.tail} /> : null}
    </TurnView>
  );
});

/** How far the content below glides: pt, or the ledger's measured fold (its steps' height less the pill's). */
type Fold = number | "measured";

/** How long the fold's glide takes (CSS, `out`), and how long past it the swap to the folded layout waits. */
const GLIDE_MS = duration.medium;
const GLIDE_SLACK = 40;
/** The glide as a CSS animation: it starts in the commit that has it, with the steps' leave and the pill's rise. */
const glideStyle = (by: number) => ({
  animationName: { from: { transform: [{ translateY: 0 }] }, to: { transform: [{ translateY: -by }] } },
  animationDuration: ms(GLIDE_MS),
  animationFillMode: "forwards" as const,
  animationTimingFunction: cssEase.out,
});

/**
 * Glides its content up by `by` pt as the ledger folds, then reports it has landed. A distance known when the fold starts is a CSS
 * animation, like the steps' leave and the pill's rise: all three begin in the same commit, so the prose follows the ledger into its
 * pill instead of waiting for it. (A spring set from a layout effect began 4 to 5 frames after the steps had begun to fade: a blank gap, then
 * the prose swooping up.) A distance only measured at the fold (`measured`) is a spring started from the effect. RM: a fade, not a slide:
 * it fades out with the steps (150 ms) and, remounted at its folded place (`fadeIn`), fades back in (250 ms).
 */
function Glide(props: {
  by: Fold;
  measuredRef: RefObject<{ steps: number; pill: number }>;
  onLanded: () => void;
  fadeIn: boolean;
  /** A turn that was over as it first drew: it never glides, so its two views are plain (decided once, with the row). */
  plain: boolean;
  children: ReactNode;
}) {
  return props.plain ? <PlainGlide by={props.by} onLanded={props.onLanded} children={props.children} /> : <SpringGlide {...props} />;
}

/** The glide of a turn that has nothing to fold: a fold that comes anyway lands at once. */
function PlainGlide({ by, onLanded, children }: { by: Fold; onLanded: () => void; children: ReactNode }) {
  useLayoutEffect(() => {
    if (by !== 0) onLanded();
  }, [by, onLanded]);
  return (
    <View>
      <View>{children}</View>
    </View>
  );
}

function SpringGlide({
  by: fold,
  measuredRef,
  onLanded,
  fadeIn,
  children,
}: {
  by: Fold;
  measuredRef: RefObject<{ steps: number; pill: number }>;
  onLanded: () => void;
  fadeIn: boolean;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const y = useSharedValue(0);
  const o = useSharedValue(fadeIn ? 0 : 1);
  const css = typeof fold === "number" && fold > 0 && !reduced;
  useLayoutEffect(() => {
    if (fadeIn) o.set(withTiming(1, tween(duration.fast)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    if (css) {
      // a CSS animation has no end callback: the swap waits for it by the clock (the content holds its last frame until then)
      const t = setTimeout(onLanded, GLIDE_MS + GLIDE_SLACK);
      return () => clearTimeout(t);
    }
    const by = fold === "measured" ? Math.max(1, measuredRef.current.steps - measuredRef.current.pill) : fold;
    if (by <= 0) return;
    const done = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(onLanded);
    };
    if (reduced) o.set(withTiming(0, tween(duration.quick), done));
    else y.set(withSpring(-by, springs.settle, done));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fold]);
  const style = useAnimatedStyle(() => ({ opacity: o.get(), transform: [{ translateY: y.get() }] }));
  return (
    <Animated.View style={style}>
      <Animated.View style={css ? glideStyle(fold) : undefined}>{children}</Animated.View>
    </Animated.View>
  );
}

/**
 * Content that just moved up in layout by `flip.from` starts where it was, in the very commit that
 * moved it (no transition), and a frame later eases home; Reduce Motion: a 150 ms fade at its new place.
 */
function FlipHome({
  flip,
  children,
  ref,
  plain,
}: {
  flip: { id: number; from: number };
  children: ReactNode;
  ref?: RefObject<ComponentRef<typeof View> | null>;
  /** The turn was over as it first drew, with nothing that folds or closes: nothing flips, so this is a plain view. */
  plain: boolean;
}) {
  return plain ? (
    <View ref={ref}>{children}</View>
  ) : (
    <FlipView flip={flip} ref={ref}>
      {children}
    </FlipView>
  );
}

function FlipView({ flip, children, ref }: { flip: { id: number; from: number }; children: ReactNode; ref?: RefObject<ComponentRef<typeof View> | null> }) {
  const reduced = useReducedMotion();
  const [home, setHome] = useState(flip.id);
  const away = flip.id !== home;
  useEffect(() => {
    if (!away) return;
    const raf = requestAnimationFrame(() => setHome(flip.id));
    return () => cancelAnimationFrame(raf);
  }, [away, flip.id]);
  const style = away
    ? reduced
      ? { opacity: 0 }
      : { transform: [{ translateY: flip.from }] }
    : ({
        opacity: 1,
        transform: [{ translateY: 0 }],
        transitionProperty: reduced ? "opacity" : "transform",
        transitionDuration: ms(reduced ? duration.quick : duration.medium),
        transitionTimingFunction: cssEase.out,
      } as unknown as Style);
  return (
    <Animated.View ref={ref} style={style}>
      {children}
    </Animated.View>
  );
}

function isOver(t: AssistantItem) {
  return t.phase === "done" || t.phase === "stopped" || t.phase === "failed";
}

/** Whether the first-run hero is in sight: false once the chat has scrolled it under the header (the chat says so, from the list's `onPastTopCut`). */
export const HeroInSight = createContext(true);

function FirstRunHero({ name, onLayout }: { name: string; onLayout?: (bottom: number) => void }) {
  useLanguageUpdates();
  // under the header its face plays nothing; in sight it breathes and then rests, as the header's does (presence/media/surface.ts)
  const seen = use(HeroInSight) && use(ScreenGate);
  return (
    <View style={styles.hero} onLayout={(e) => onLayout?.(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}>
      {/* no ring, no halo: the picture fills the circle, as in the header */}
      <ScreenGate value={seen}>
        <RestingIdleProvider value>
          <SyloPresence size={96} ring="none" glow={false} />
        </RestingIdleProvider>
      </ScreenGate>
      <Text variant="title.1" align="center" style={styles.heroTitle} accessibilityRole="header" lineBreakStrategyIOS="push-out">
        {t`${name}’s ready.`}
      </Text>
    </View>
  );
}

function failureLine(f: AssistantItem["failure"]) {
  switch (f) {
    case "unavailable":
      return t`I can’t reply right now. Try again in a few minutes.`;
    case "tookTooLong":
      return t`That took too long. Try again, or ask for a smaller piece.`;
    case "daily_limit":
      return t`That’s all I can do for today. Ask me again tomorrow.`;
    default:
      return t`I hit a snag and couldn’t finish that. Try again?`;
  }
}

// the holder's cap: where a bubble's actions show beside it on hover (the web with a mouse) it leaves room for them (./bubble-style `bubbleCapFor`)
/** A control drawn unseen for now takes no pointer (the web: CSS pointer-events). */
const NO_POINTER = { pointerEvents: "none" } as unknown as Style;
const holderCap = { me: bubbleCapFor("me", WEB && FINE_POINTER), them: bubbleCapFor("them", WEB && FINE_POINTER) } as const;

const styles = StyleSheet.create({
  galleryGap: { marginTop: 8 },
  userRow: { alignItems: "flex-end" },
  // inside the rising row (a flex-end parent) the row is still the column's whole width: the bubble's 84% is of that, not of its own words
  // the row rises out of the composer growing from its own corner (the old send's scale)
  // the slide of the row: the row's whole width, so the bubble and its quote slide together; the swipe itself is on them alone (SwipeBox)
  userSwipe: { alignItems: "flex-end", alignSelf: "stretch" },
  notSent: { marginTop: 4, marginRight: 6 },
  // under the bubble, on its right edge, as the foot is
  notSentRow: { flexDirection: "row", alignItems: "center", gap: 2, marginTop: 0, marginRight: 6 },
  // the 44 pt target is the Pressable's hitSlop (FOOT_SLOP), not layout, so the foot takes the room of its line and the row under it keeps the one gap (./row-gap)
  footAction: { minWidth: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 8 },
  sendAgain: { textDecorationLine: "underline" },
  transcript: { marginTop: 6 },
  // the numbers are the bubble's, written once (./bubble-style): ≤ 84% of the column for yours (its holder's cap): 640 pt, 768 beside the web's sidebar (./column.ts)
  // Sylo's words: the faint bubble, its tail corner toward Sylo, the same size as yours
  them: bubbleFace.them,
  // a bubble with another of its speaker's right under it: the run's tail corner is the last bubble's alone, as in Messages
  roundThem: bubbleRound.them,
  themHold: { alignSelf: "flex-start", ...holderCap.them },
  // a reply with a table or a block: the column's width, so it has a width to share or scroll in (./words-kind `wideBubble`)
  themHoldWide: { alignSelf: "stretch", ...holderCap.them },
  // a held call's line that is no longer drawn: nothing in it to cap
  partsHold: { alignSelf: "stretch" },
  userHold: { alignSelf: "flex-end", ...holderCap.me },
  attachedStack: { alignItems: "flex-end", gap: 4 },
  quoted: { alignSelf: "flex-end", maxWidth: "80%", alignItems: "flex-end" },
  quotedHead: { flexDirection: "row", alignItems: "center", gap: 5, marginBottom: 4, marginEnd: 6 },
  quote: { paddingHorizontal: 14, paddingTop: 9, paddingBottom: 18, borderRadius: radius.bubble, borderCurve: "continuous", marginBottom: -QUOTE_TUCK },
  quotedSylo: { alignSelf: "flex-start", maxWidth: "80%", alignItems: "flex-start" },
  quotedHeadSylo: { flexDirection: "row", alignItems: "center", gap: 5, marginBottom: 4, marginStart: 6 },
  // over a bubble of its own colour: outlined, and clear of it rather than tucked under
  quoteSylo: { paddingBottom: 9, marginBottom: 4, borderWidth: StyleSheet.hairlineWidth * 2 },
  // the hit area on the bubble's top corner (the face alone placed it at the row's foot, which the list's cell clips);
  // 4 pt over the top: a cell clips what overflows it, and the rows are a row gap apart, so the ⋯ stays inside it
  // the ⋯ stands beside the bubble on its outer side, level with its first line: never over a word of any bubble, nor a neighbour's
  moreYou: { position: "absolute", top: MORE_TOP, right: "100%", marginRight: MORE_GAP },
  moreSylo: { position: "absolute", top: MORE_TOP, left: "100%", marginLeft: MORE_GAP },
  // clear of the chip's circle, which stands out of the bubble's end corner
  moreSyloChip: { position: "absolute", top: MORE_TOP, left: "100%", marginLeft: MORE_GAP + 8 },
  more: { width: MORE_SIZE, height: MORE_SIZE, borderRadius: MORE_SIZE / 2, alignItems: "center", justifyContent: "center" },
  fade: { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
  turn: { alignSelf: "stretch" },
  // the dots' bubble is a one-line bubble's height, so the reply only widens out of it
  typing: { alignSelf: "flex-start", ...bubbleFace.them },
  wave: { height: typeScale.body.lineHeight },
  hero: { alignItems: "center", paddingTop: 4, paddingBottom: 16 },
  heroTitle: { marginTop: 16 },
  tail: { height: TAIL_H },
});

/** The holders the chat's own rows draw a reply in, for another thread (Remote) to draw its replies in the same width and with the ⋯ on the same corner. */
export const replyHolds = { words: styles.themHold, wide: styles.themHoldWide } as const;
