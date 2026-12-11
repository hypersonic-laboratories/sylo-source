/**
 * Composer: a glass capsule (functional chrome) with a growing multiline field and ONE
 * trailing slot that is always the next thing to do (KyKu state machine):
 *
 *   empty, idle   → the mic (tap to record a voice message, ../voice/VoiceRow.tsx; in Remote it writes the words down) beside the quiet send circle, which is dimmed and not pressable
 *   text, or staged pictures and files (where the thread sends them with no words) → the same two circles, send now in the chat theme's colour (your bubbles')
 *   working       → the mic beside stop (pressed: the quiet send circle at once; the square again if the stop hasn't landed in 4 s). Only while there is a turn to stop:
 *                    with a background run alone going, the circle stays the quiet send (the run's Stop is in Things)
 *
 * The mic is always drawn, in every mode, and the two circles always stand side by side in the same places, so the field never changes its width when words appear
 * or a turn starts (the only exception: a coding session's dictation on a connection that cannot write a take down, where the send circle has the row alone).
 * Staged pictures with no words, in a thread that needs words with them, leave send dimmed and say so in one line under the chips.
 *
 * Icon swap: both glyphs stay mounted and what is drawn is a function of the mode (./slot-look.ts), as style props the views ease with CSS
 * transitions: the incoming glyph scales .5 → 1 and fades in `quick`, the outgoing one fades out (Reduce Motion: no motion, the swap is cut). On send the
 * arrow lifts away −14 pt over 160 ms, like the message it just sent, and its lift ends by the clock (160 ms with words still there, 600 ms
 * otherwise, unless stop takes the slot first), never by a later change of mode: a send that keeps its words (held, refused) brings it back too. While
 * Sylo works the capsule looks just as it does at rest: you can always add a follow-up, or another errand (the founder: a light lapping the capsule
 * read as "busy, wait"). The work shows in the ledger and the header's status line. Typing itself never animates.
 * The capsule's corner is concentric with the send circle (r 17 + 5 inset = 22).
 *
 * What the message is about shows over the field as one line with × (./ReferenceChip.tsx, ./reference.ts): a message you reply to, a fact, a
 * routine, a post, an idea, a task, a document.
 *
 * Aimed at a background run (Things → Reply to it, ./run-aim.ts), the capsule carries "Replying to: <title>" over the field, with × to
 * drop it: your next message goes to that run, once. It stays while you type, and goes with the send, with a switch of chats, or when
 * the run ends, which the same place then says in words until you send or dismiss it.
 *
 * Web: a textarea rests at two rows by default, which made the capsule 60 px with the placeholder at
 * its top. It rests at one row and grows with what you type (CSS `field-sizing`, where the browser
 * has it; elsewhere it scrolls inside one row), up to the same six lines. Focused however it got there, the capsule
 * and the field draw no ring, as on a phone: the caret is where you type. The buttons in it keep theirs for the keyboard
 * (`:focus-visible`, ../../ui/PressableScale.tsx). Pictures and files pasted or dropped on it are staged as the "+" stages
 * them (./attachments/use-drop-in.ts).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { memo, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, type LayoutChangeEvent, Platform, Text as RNText, StyleSheet, TextInput, type TextInputKeyPressEvent, View } from "react-native";
import { onSend as onPaintSend, SEND_LAPSE_MS } from "@/boot/paint/link";
import { concentric, haptic, layout, typeScale, useReducedMotion, useScreenFocused, useTheme, withAlpha } from "@/design";
import { VoiceRow } from "@/features/voice/VoiceRow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { NavGlass } from "@/nav/sylonav";
import { Glass, Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { AddAttachment } from "./attachments/AddAttachment";
import { REMOTE_THREAD_ROUTE } from "./attachments/drop-stage";
import { StagedChips } from "./attachments/StagedChips";
import { canSend, carried, chipsHeldBack, chipsHeldWords, type Uploading } from "./attachments/staging";
import { type AttachPut, type AttachRoute, holdAttachments, staging, useStaged } from "./attachments/state";
import { useDropIn } from "./attachments/use-drop-in";
import { buttonLift, fieldBox, fieldMaxHeight, fieldStart, HINT_LINES, oneLineRow } from "./composer-field";
import { CHIPS_NEED_WORDS, chipsNeedWords, type FieldKey, fieldKey, type Mode, plusDrawn, slotMode, withWords } from "./composer-rules";
import { DISC } from "./composer-targets";
import { chatDraft, useDraftFact } from "./draft";
import { SendHostContext } from "./follow-pin";
import { typingLive } from "./live-chat";
import { useMessageThread } from "./message-thread";
import { PasteStrip } from "./paste/PasteStrip";
import { portSendable, sendOverPort } from "./port-send";
import { ComposerReference, ReferenceLine } from "./ReferenceChip";
import { clearReference } from "./reference-actions";
import { dropAim, useRunAim } from "./run-aim";
import { SelectingDone } from "./SelectingDone";
import { useChat } from "./store";
import { Trailing } from "./Trailing";
import { useThread, useThreadDraft, useThreadStore } from "./thread-scope";
import { useFieldText } from "./use-field-text";
import { useComposerCatch } from "./useComposerCatch";
import { useDraftLinkPaint } from "./useDraftLinkPaint";

const WEB = Platform.OS === "web";
/** A mouse-and-keyboard device (not a phone's browser): where Enter is "send". */
export const finePointer = () => typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;

/** Dev only: lets a headless autoplay script press the trailing button (the real path, motion included). */
export const composerDev = { press: () => {} };

/** How long a stop may take to land before the square comes back. */
const STOP_WAIT = 4000;

const SLOT = DISC; // why: 34 pt ink circle inset 5 pt in a 44 pt capsule (KyKu); the press box is 44 (./composer-targets.ts)
const FIELD_MIN = layout.hit;
const MAX_LINES = 6;
// concentric: the 34 pt send circle (r 17) sits 5 pt in, so the capsule's corner is 22,
// i.e. a single-line capsule is a full pill; it stays 22 as the field grows (a soft rounded panel)
const CAPSULE_R = concentric(SLOT / 2, -(FIELD_MIN - SLOT) / 2);

/**
 * Where a message goes when it is not to your Sylo (a coding session in Remote): the composer is the same capsule over the same draft, and the
 * words, the stop and whether there is a turn to stop are this thread's. What a message is about (a reply's quote) is this thread's own store's, and goes with
 * the words as it does in Chat. A thread with a port carries no pictures or files (the host takes words alone), and its microphone writes the words down
 * into the field: a voice message is never made, and so never goes to your Sylo.
 */
export type ComposerPort = {
  /**
   * `text` is what goes (a reply's quote above the person's words); `typed` is the person's own words, for a thread that puts them back when it could not send.
   * `attachments`: the pictures and files staged on the composer, kept by your Sylo and ready, in chip order (only from a port that says `attach`).
   */
  send: (text: string, typed: string, attachments?: readonly AttachmentRef[], uploading?: Uploading) => void;
  /** The thread takes pictures and files with its words (a run of a coding session on a connection that says so, `remote_attach`): the "+", the chips and the paste are offered. */
  attach?: boolean;
  /** The most it takes with one message (fewer than the chat's). */
  attachMax?: number;
  /** Pictures and files staged are sent with no words (a session of Remote on a connection that says `remote_attach_alone`); never a new session, whose first words need words. */
  attachAlone?: boolean;
  /** The "+" is drawn dimmed, with this said as its reason, where the thread takes none now (never removed: it must not come and go). Ignored where `attach` is true. */
  attachOff?: string;
  /**
   * Where a chip goes up when the thread has no chat connection of its own to send it over (the scripted host): the part, and the way to tell what became of
   * it. Absent on a real Remote thread, whose chips go up the chat's signed-in connection as ever.
   */
  attachPut?: AttachPut;
  /** The thread cannot take a send now (a computer that must be updated): Send changes nothing, so the words and the staged chips stay where they are. */
  holds?: boolean;
  stop: () => void;
  canStop: boolean;
  /** Chips over the field (Remote: where it runs, the model, how careful), as Sylo RS lays its composer out. */
  tools?: ReactNode;
  /**
   * A "+" of the thread's own in the chat's "+" place (Code on a wide window: a menu of files, a folder and slash commands), given the route staged chips go up
   * (undefined where the port takes none). It stands there whatever `attach` says.
   */
  lead?: (route: AttachRoute | undefined) => ReactNode;
};

export type ComposerProps = {
  name: string;
  working: boolean;
  inputRef?: { current: TextInputInstance | null };
  onLayout?: (e: LayoutChangeEvent) => void;
  onSend?: () => void;
  /** Where your message goes, when it isn't the main chat ("Message in New Side Chat"). */
  placeholder?: string;
  port?: ComposerPort;
  /** Called right before a message of the chat itself goes (not a port's): Uncensored mode fixes a chat chosen as one ahead of its first message. */
  beforeSend?: () => void;
  /** The capsule's rim takes this colour while a mode is on: given the scheme, the colour. */
  accent?: (isDark: boolean) => string;
};

// memo: the chat screen renders with each draw of a streaming reply, and the composer has nothing of the reply in it
export const Composer = memo(function Composer({ name, working, inputRef, onSend, placeholder, port, beforeSend, accent }: ComposerProps) {
  const { colors, isDark } = useTheme();
  // the words in this composer: Chat's own, or the thread's when it is not Chat (./thread-scope)
  const draft = useThreadDraft();
  const { get: getDraft, set: setDraft } = draft;
  const chatSend = useChat((s) => s.send);
  const chatStop = useChat((s) => s.stop);
  const threadStore = useThreadStore();
  const messageThread = useMessageThread();
  // a port that takes pictures and files (Remote's run): the "+", the chips and the paste are the chat's own, over the staging they share
  const attaches = port?.attach === true;
  // the "+" is in the row for the main chat, a thread that takes them and one that shows it off with its reason
  const plus = plusDrawn(port);
  const send = port
    ? () =>
        sendOverPort({
          port,
          attaches,
          staging,
          draft: { get: getDraft, set: setDraft },
          reference: { get: () => threadStore.getState().reference, clear: () => threadStore.getState().setReference(null) },
        })
    : chatSend;
  const stop = port ? port.stop : chatStop;
  const reference = useThread((s) => s.reference);
  // the background run this message goes to, or the word that the one it was aimed at has ended (./run-aim.ts)
  const aim = useRunAim((s) => s.aim);
  const aimEnded = useRunAim((s) => s.ended);
  const localRef = useRef<TextInputInstance>(null);
  // web: the field holds focus for a dictation tool's paste, and takes one that landed on nothing (./composerCatch.ts)
  const screenFocused = useScreenFocused();
  useComposerCatch({ field: localRef, getDraft, setDraft, ready: screenFocused });
  const field = useFieldText(localRef, draft);
  // web: an address in the words is coloured as a link in the field itself (./useDraftLinkPaint.web.ts)
  useDraftLinkPaint({ field: localRef, draft, linkColor: colors.text.link });
  const capsuleRef = useRef<View>(null);
  const reduced = useReducedMotion();
  // web: a picture or a file pasted into the field, or dropped on the capsule, is staged as the "+" stages it
  const noFrame = useRef(null);
  const attachPut = port?.attachPut;
  // what the port says of attachments (a port that takes none has no route: the main chat's, unchanged)
  const route = useMemo<AttachRoute | undefined>(() => (attaches ? (attachPut === undefined ? {} : { put: attachPut }) : undefined), [attaches, attachPut]);
  useDropIn(port && !attaches ? noFrame : capsuleRef, attaches ? REMOTE_THREAD_ROUTE : undefined, route);
  // the staging sends its chips up where the port on screen says, and takes no more than it does, for as long as this composer is the one shown
  const attachMax = port?.attachMax;
  useEffect(() => holdAttachments(route, attachMax, screenFocused), [route, attachMax, screenFocused]);
  // attachments staged on the composer (./attachments): with some, send is offered without words, and not while one has failed
  const staged = useStaged();
  // the one fact about the words the capsule draws from: a keystroke that leaves it as it was is no commit here
  const hasText = useDraftFact((text) => text.trim().length > 0, draft);
  // the hint below stands while the field holds nothing at all (a lone space or line break takes it away, as the platform's own does)
  const blank = useDraftFact((text) => text.length === 0, draft);
  // the field's one-line height, read from a hidden one-line probe in the field's own type style (never from the field's own box, which holds a stale tall layout for a
  // frame when it is cleared, and the buttons stayed lifted): the text size sets it (44 at 100%, taller at 200%), and the buttons centre on it
  const [row, setRow] = useState<number>(FIELD_MIN);
  const lift = buttonLift(row, FIELD_MIN);
  // Remote's words are required, but for a thread that takes pictures alone (`attachAlone`); never gated on an upload: a message goes to the thread's outbox at the tap
  const sendable = port ? portSendable(port, hasText, attaches, staged) : canSend(staged, hasText);
  // chips staged that this port cannot carry now: Send is not offered, whatever the words (see `chipsHeldBack`)
  const heldBack = port !== undefined && chipsHeldBack(attaches, staged);
  // pictures staged alone in a thread that needs words with them (its connection does not say `remote_attach_alone`): send stays dimmed, and this says why
  const needsWords = port !== undefined && chipsNeedWords(port, attaches, carried(staged).length, hasText);
  // stop is offered only for a turn: a background run alone shows as work, and this stop would leave it running (its own is in Things)
  const chatCanStop = useChat((s) => s.canStop);
  const stoppable = (port ? port.canStop : chatCanStop) && working;
  // stop answers on the press: the square gives way while the stop travels to your Sylo
  const [stopAsked, setStopAsked] = useState(false);
  if (stopAsked && !stoppable) setStopAsked(false);
  const mode: Mode = slotMode(sendable && !heldBack, stoppable, stopAsked);

  useEffect(() => {
    if (!stopAsked) return;
    // a stop that never lands brings the square back
    const t = setTimeout(() => setStopAsked(false), STOP_WAIT);
    return () => clearTimeout(t);
  }, [stopAsked]);

  // Leaving the app lets go of the field, so coming back finds the keyboard down: a field left focused has Android raise the keyboard on its own at the resume (the draft stays)
  useEffect(() => {
    if (WEB) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") localRef.current?.blur();
    });
    return () => sub.remove();
  }, []);

  const fieldRef = (node: TextInputInstance | null) => {
    localRef.current = node;
    if (inputRef) inputRef.current = node;
  };

  // the arrow's send lift, registered by Trailing (a ref the child fills: its name says ref, so the
  // compiler knows an effect may set `.current`)
  const liftRef = useRef<() => void>(() => {});
  // the transcript this composer is in takes the thread to its end at a send
  const sendHost = useContext(SendHostContext);
  const onPress = () => {
    if (mode === "stop") {
      haptic("commit");
      setStopAsked(true);
      stop();
      // a keyboard press leaves focus on Stop, which is gone with the turn: the field takes it, as after a send
      if (WEB) localRef.current?.focus();
      return;
    }
    if (!sendable || heldBack) {
      localRef.current?.focus();
      return;
    }
    haptic("commit");
    liftRef.current();
    // a new message means work again: the slot offers stop for it, whatever an earlier stop asked
    setStopAsked(false);
    sendHost?.(reduced);
    if (!port) beforeSend?.();
    send();
    onSend?.();
    // a click or a tap on the circle moved focus to it: the field takes it back at once, in the same gesture, so the keyboard stays up for
    // the next message on a phone's browser too (native never moves focus off the field: the keyboard stays up there by itself)
    if (WEB) localRef.current?.focus();
  };

  useEffect(() => {
    if (__DEV__) composerDev.press = onPress;
  });

  // A send pressed in the painted chat (src/boot/paint) is performed here, once, by the same press a tap on the arrow makes: the words came to the draft with the handoff,
  // and the press waits for the field to be sendable. The main chat's composer only.
  const [, setPaintSend] = useState(0);
  const sendDue = useRef(0);
  useEffect(() => {
    // Chat's own composer: a side chat or a Remote thread keeps another draft, and a press made in the painted main chat is not theirs
    if (port || draft !== chatDraft) return;
    return onPaintSend(() => {
      sendDue.current = Date.now() + SEND_LAPSE_MS;
      setPaintSend((n) => n + 1);
    }, Date.now());
  }, [port, draft]);
  useEffect(() => {
    if (sendDue.current === 0) return;
    // a press that waited too long for its words is let go, never performed late
    if (Date.now() > sendDue.current || !sendable) {
      if (Date.now() > sendDue.current) sendDue.current = 0;
      return;
    }
    sendDue.current = 0;
    onPress();
  });

  // a recording written down: its words join what is already in the field, ready to edit, and the field takes focus with the cursor at their end.
  // Focus goes with the words (the field takes them one microtask later, ./use-field-text.ts); with no new words nothing is put in and the field is
  // focused as it stands.
  const addWords = (text: string) => {
    const was = getDraft();
    setDraft(withWords(was, text), { focus: true });
    if (getDraft() === was) localRef.current?.focus();
  };

  const onWebKey = (e: TextInputKeyPressEvent) => {
    const k = e.nativeEvent as typeof e.nativeEvent & Omit<FieldKey, "key">;
    const act = fieldKey(k, { replying: !!reference || (!port && (!!aim || !!aimEnded)), finePointer });
    if (!act) return;
    e.preventDefault(); // never a stray newline, with text or without
    // Esc lets go of one thing at a time: what the message is about first, then the run you reply to
    if (act === "cancel-reply") {
      if (reference) clearReference(messageThread.reference());
      else dropAim();
    } else if (sendable && !heldBack) onPress();
  };

  const lh = typeScale.input.lineHeight;
  // the field's words start after the "+" when there is one, else at the edge the chips over it share (./composer-field.ts)
  const start = fieldStart(plus);
  // where your message goes, said in the field while it is empty ("Message in New Side Chat" for a side chat)
  const hint = working ? t`Add a follow-up` : (placeholder ?? t`Message ${name}`);
  // Select is on (a message's menu): the capsule is one Done bar, its field and buttons unseen and out of reach beneath it, nothing moved
  const selecting = useThread((s) => s.selecting !== null);
  return (
    <Material rim={accent?.(isDark)}>
      <View
        ref={capsuleRef}
        style={[styles.column, selecting ? styles.unseen : null]}
        pointerEvents={selecting ? "none" : "auto"}
        importantForAccessibility={selecting ? "no-hide-descendants" : "auto"}
        aria-hidden={selecting}
      >
        {port?.tools}
        {port ? null : <PasteStrip />}
        <ComposerReference name={name} />
        {/* a port that takes none now draws the line alone, where a press on its dimmed "+" says why (chips it holds back are drawn below, with theirs) */}
        {port && !attaches && (heldBack || port.attachOff === undefined) ? null : <StagedChips />}
        {heldBack ? (
          // chips are never hidden while staged: shown here with why they are not sent (the one staging outlives what the port says of attachments)
          <>
            <StagedChips />
            <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.heldWords} testID="chips-held">
              {chipsHeldWords()}
            </Text>
          </>
        ) : null}
        {needsWords ? (
          <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.heldWords} testID="chips-need-words">
            {CHIPS_NEED_WORDS()}
          </Text>
        ) : null}
        {port ? null : aim ? <AimedAt key={aim.runId} title={aim.title} /> : aimEnded ? <AimedAt key="ended" title={aimEnded.title} ended /> : null}
        <VoiceRow
          mode={mode}
          dictation={!!port}
          lift={lift}
          trailing={
            <View style={{ marginBottom: lift }} {...(WEB ? ({ dataSet: { paint: "send" } } as object) : null)}>
              <Trailing mode={mode} onPress={onPress} liftRef={liftRef} name={name} />
            </View>
          }
          onWords={addWords}
        >
          {plus ? (
            <View style={{ marginBottom: lift }}>
              {port?.lead ? (
                port.lead(route)
              ) : (
                <AddAttachment frame={capsuleRef} own={route} {...(!attaches && port?.attachOff !== undefined ? { off: port.attachOff } : {})} />
              )}
            </View>
          ) : null}
          <View style={styles.inputBox}>
            <RNText
              // the one-line row's height: the probe's line plus the field's own padding (./composer-field.ts `oneLineRow`). Out of the layout, unseen, unread, never touched
              numberOfLines={1}
              maxFontSizeMultiplier={2}
              pointerEvents="none"
              importantForAccessibility="no-hide-descendants"
              aria-hidden
              style={[styles.probe, { fontSize: typeScale.input.fontSize, lineHeight: lh }]}
              onLayout={(e) => setRow(oneLineRow(e.nativeEvent.layout.height, FIELD_MIN, lh))}
            >
              <Trans>M</Trans>
            </RNText>
            <TextInput
              ref={fieldRef}
              defaultValue={field.defaultValue}
              value={field.value}
              onChangeText={(text) => {
                field.typed(text);
                if (!port && text.trim() !== "") typingLive();
              }}
              multiline
              onContentSizeChange={field.sized}
              // Android paints the highlight exactly as given: a tint keeps the selected words legible; caret and handles stay solid
              selectionColor={Platform.OS === "android" ? withAlpha(colors.accent.solid, 0.3) : colors.accent.solid}
              cursorColor={colors.accent.solid}
              selectionHandleColor={colors.accent.solid}
              keyboardAppearance={isDark ? "dark" : "light"}
              accessibilityLabel={hint}
              // why 2×: past it, the empty field measured its hint as two lines and the capsule stood
              // ~140 pt tall at AX5 with "Message…" cut; at 2× the hint fits and what you type is still large
              maxFontSizeMultiplier={2}
              style={[
                styles.input,
                {
                  color: colors.text.primary,
                  fontSize: typeScale.input.fontSize,
                  paddingStart: start,
                  ...fieldBox(FIELD_MIN, lh),
                  maxHeight: fieldMaxHeight(MAX_LINES, lh, FIELD_MIN, field.relayouts),
                },
              ]}
              submitBehavior="newline"
              // web: one row at rest, as the native field is (see the header note)
              {...(WEB ? ({ rows: 1 } as object) : null)}
              // web: the field the painted chat's copy of it stands for (src/boot/paint): its words are carried here, never kept in the snapshot
              {...(WEB ? ({ dataSet: { paint: "composer" } } as object) : null)}
              // desktop web: Enter sends, Shift+Enter is a new line. A touch device keeps Enter as a new line (its
              // keyboard has a send button of its own), and so does every native build
              onKeyPress={WEB ? onWebKey : undefined}
            />
            {blank ? (
              // the hint is drawn here, not by the field: the platform's own wraps a long one onto a second line, and sits on the field's line box, which is
              // not the capsule's; this one is one line that ends in an ellipsis, centred in the capsule's row whatever the platform's line metrics
              <View
                pointerEvents="none"
                style={[styles.hint, { start }]}
                importantForAccessibility="no-hide-descendants"
                aria-hidden
                // web: the painted chat's copy of the hint goes while words are typed into its copy of the field (src/boot/paint/stage.ts), as this one does
                {...(WEB ? ({ dataSet: { paint: "hint" } } as object) : null)}
              >
                <Text variant="input" color="tertiary" numberOfLines={HINT_LINES} ellipsizeMode="tail" maxFontSizeMultiplier={2} style={styles.hintWords}>
                  {hint}
                </Text>
              </View>
            ) : null}
          </View>
        </VoiceRow>
      </View>
      {selecting ? <SelectingDone /> : null}
    </Material>
  );
});

/**
 * The background run your next message goes to, at the top of the composer, and × to send a plain message after all. `ended`: that run
 * ended before you sent, so the same place says your message is a plain one now.
 */
function AimedAt({ title, ended = false }: { title: string; ended?: boolean }) {
  useLanguageUpdates();
  const head = ended ? t`No longer replying to: ${title}` : t`Replying to: ${title}`;
  const note = ended ? t`It ended, so your next message goes to the chat.` : t`Your next message goes to it, once.`;
  return (
    <ReferenceLine
      lead={ended ? t`No longer replying to` : t`Replying to`}
      words={title}
      spoken={`${head}. ${note}`}
      announced={`${head}. ${note}`}
      wordsLabel={`${head}. ${note}`}
      note={note}
      closeLabel={ended ? "Dismiss" : t`Stop replying to it`}
      closeHint={ended ? undefined : t`Your next message goes to the chat instead`}
      onRemove={dropAim}
    />
  );
}

/**
 * The capsule's material. iOS/web: Glass (Liquid Glass / CSS frost). Android: the SyloNav TONAL
 * surface (opaque, inner light, the same rim), so the composer and the bar 8 below it read as one
 * family instead of a see-through bg.chrome over an un-blurred transcript. Not frost: glass can't
 * sample the tab it sits in (a cycle), and a nearer recorder around the transcript drew an empty
 * (grey) backdrop on the emulator.
 */
function Material({ children, rim }: { children: ReactNode; rim?: string | undefined }) {
  const style = rim === undefined ? styles.capsule : [styles.capsule, { borderWidth: 1.5, borderColor: rim }];
  if (Platform.OS !== "android") return <Glass style={style}>{children}</Glass>;
  return (
    <NavGlass tier="tonal" radius={CAPSULE_R} style={style}>
      {children}
    </NavGlass>
  );
}

const styles = StyleSheet.create({
  heldWords: { paddingHorizontal: 16, paddingTop: 4 },
  capsule: {
    flexDirection: "row",
    alignItems: "flex-end",
    minHeight: FIELD_MIN,
    borderRadius: CAPSULE_R,
    borderCurve: "continuous",
  },
  column: { flex: 1 },
  unseen: { opacity: 0 },
  // web: the textarea grows with its words and draws no outline of its own
  // the field's box is the capsule's row at least (44), its text centred in it: a line shorter than the row's padding assumes would sit low in a field that
  // hugs its words, and the capsule lays it out at the foot
  input: {
    paddingEnd: 8,
    textAlignVertical: "center",
    includeFontPadding: false,
    ...(WEB ? ({ fieldSizing: "content", outlineStyle: "none" } as object) : null),
  },
  inputBox: { flex: 1, minWidth: 0, justifyContent: "flex-end" },
  // the one-line probe: in the field's own type style, out of the layout, never seen
  probe: { position: "absolute", top: 0, opacity: 0, includeFontPadding: false, ...(WEB ? ({ userSelect: "none" } as object) : null) },
  hint: { position: "absolute", end: 8, top: 0, bottom: 0, justifyContent: "center" },
  hintWords: { includeFontPadding: false },
});
