/**
 * CallScreen: a call your Sylo is making for you, full screen (/call). Watch it live as it is said, answer what your Sylo asks you, tell it
 * something only it hears, listen in, end it, or minimize it and keep using the app while it runs (the call nav takes the tab bar's place,
 * or a card floats over every screen: CallDock).
 *
 *   ┌──────────────────────────────────────┐
 *   │ (⌄)        Pool cleaning         (⤓) │  minimize · what the call is about · save the transcript so far
 *   │      BlueWave Pool Service · 1:24    │  Calling… · BlueWave · 1:24 · Call ended · 3:42
 *   │ ──────────────────────────────────── │
 *   │               ( orb )                │  your Sylo on the phone, big: it talks into it while its words are said
 *   │           Sylo is talking            │
 *   │   Dana                               │  the caption: the latest line, large, whoever said it
 *   │   Let me look… I can do Thursday…    │
 *   │      Read the whole conversation     │  the transcript, live: older lines quieter, the newest bright
 *   │ ╭ Sylo needs you · 1:06  [Type an answer] │  an ask: the question, one reply to a line, full width, and the way to answer in your own words
 *   │ │ [ Thursday 9 AM ]                 │ │
 *   │ │ [ Friday 2 PM ]                   │ │
 *   │ │ [ Either works ]                  │ │
 *   │ ╰──────────────────────────────────╯ │
 *   │ ( Tell Sylo privately          ↑) (🔈) (☎ red) │  one box for your words: a private note only Sylo hears, unless you tap
 *   └──────────────────────────────────────┘                "Type an answer" on a question (then it is that answer) · Listen in · End
 *
 * Ended: your Sylo rests small, how it went leads (the title, the summary, the facts, each ask and its answer), the whole transcript
 * follows, then Save transcript and Done (Done puts the call away; the call in the nav goes with it).
 *
 * - The call is the store's current one (./store.ts), fed by your Sylo's own frames (./link.ts); `?id=` puts that call on screen.
 * - Honest: your Sylo says first that it is an AI and how the call is captured; a note you send is marked as heard by your Sylo alone;
 *   "Placed under Transcendence" shows on a call the envelope placed; a dev build's sample says no one is being called.
 * - The transcript follows the live line while you're at its end; scroll up to read back and it stays put, with "Jump to live" to return.
 * - Accessibility: every finished line is announced politely, once (the caption changes word by word and is not a live region); the orb is decorative and the status line says who is talking; each control
 *   is a labelled button with its state.
 *
 * Dev (headless): /call?start=pool (dials the sample; &pace=0.5 plays it at half speed) · ?state=<live|asking|booked|…> (the sample laid
 * out at that moment and held, ./sample.ts SAMPLE_STATES) · &tell=1 (the box for your words focused, in any build).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { CallLine } from "@sylo/protocol/client/call-held";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, face, haptic, layout, mixOklab, typeScale, withAlpha } from "@/design";
import { Sky } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import { HIT_TARGET } from "@/ui/hit-area";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { useFontScale } from "@/ui/useFontScale";
import { CallAvatar, type VoiceMode } from "./CallVoice";
import { answering, type Box, cueOf, EMPTY, heardOf, noteAgain, type Place, route, saying, send as sendBox, settle, textOf, typing } from "./composer";
import { useKeyboardRoom } from "./keyboard-room";
import { askLeft, type CallCard, callCard, caption, clock, lineText, speakerName, speaking, statusOf } from "./model";
import { placeSample, SAMPLE_STATES, type SampleState, setCallPace, startSample } from "./sample";
import { CAPTION_LINES, type CallMeasured, fitCallScreen, fitStage, stageWant } from "./stage";
import { useCall, useCurrentCall, useIsSample } from "./store";
import { TranscriptLines } from "./TranscriptLines";
import { type CallTheme, useCallTheme } from "./theme";
import { saveTranscript } from "./transcript";
import { transcriptRows } from "./transcript-rows";
import { useCallClock } from "./useCallClock";

const COLUMN = 560;
/** The gap between the caption's speaker and its words, and under the question's panel. */
const CAPTION_GAP = 8;
const ASK_GAP = 12;
const DEMO = "A sample call from a dev build. No one is being called.";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

export function CallScreen() {
  useLanguageUpdates();
  const c = useCallTheme();
  const styles = useCallStyles();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string; start?: string; pace?: string; state?: string; tell?: string; kb?: string }>();
  const current = useCurrentCall();
  // Done ends the call and leaves: the call stays drawn while the screen slides away, never "No call right now." for the whole dismiss
  const last = useRef(current);
  const ending = useRef(false);
  if (current) last.current = current;
  const held = current ?? (ending.current ? last.current : undefined);
  const sample = useIsSample();
  const listening = useCall((s) => s.listening);
  const listenProblem = useCall((s) => s.listenProblem);
  const sylo = sentenceCase(useAgentName());
  const elapsed = useCallClock();
  // live, the screen is one sound and one line (the caption); the whole conversation is a tap away
  const [reading, setReading] = useState(false);
  // the box as last changed; `settle` below is the box for the call and question on screen (./composer.ts)
  const [typed, setBox] = useState<Box>(EMPTY);
  const input = useRef<TextInput>(null);
  // the keyboard's part of the room (./keyboard-room.ts) and what the screen measured of its own parts, which fitCallScreen (./stage.ts) fits to the room
  const room = useKeyboardRoom(insets, __DEV__ ? Number(params.kb) || 0 : 0);
  const [roomH, setRoomH] = useMeasure();
  const [headerH, setHeaderH] = useMeasure();
  const [dockH, setDockH] = useMeasure();
  const [dockPadH, setDockPadH] = useMeasure();
  const [linkH, setLinkH] = useMeasure();
  const [demoH, setDemoH] = useMeasure();
  const [capM, setCapM] = useState<CaptionMeasured>({ fixed: 0, line: 0, lines: 0 });
  const [askM, setAskM] = useState<AskMeasured | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  // the call the address names; in a dev build, the sample dialled or laid out at a moment for a headless shot
  useEffect(() => {
    if (params.id) useCall.getState().open(params.id);
    if (!__DEV__) return;
    if (params.pace) setCallPace(Number(params.pace));
    if (params.state && (SAMPLE_STATES as readonly string[]).includes(params.state)) placeSample(params.state as SampleState);
    else if (params.start) startSample(params.start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a finished line is read out (politely, queued behind what's being read)
  const lines = held?.lines ?? [];
  const heard = useRef(new Set<number>());
  useEffect(() => {
    if (!held) return;
    for (const line of held.lines) {
      if (!line.final || heard.current.has(line.id)) continue;
      heard.current.add(line.id);
      if (line.kind === "said") announce(`${speakerName(line.speaker, held.call, sylo)}: ${lineText(line)}`);
    }
  }, [held, sylo]);

  const navigation = useNavigation();
  const minimize = () => {
    if (router.canGoBack()) return router.back();
    // the call was the first screen (a link on a cold start): nothing under it to go back to. Reset the
    // stack to the app; replacing the call in place would leave the app inside the call's modal, over
    // the call nav, with the tab bar stepped aside for it
    const state = navigation.getState();
    if (!state) return router.replace("/chat");
    // a complete state (React Navigation no longer fills in a partial one): this stack, the app alone in it
    navigation.reset({ ...state, index: 0, routes: [{ key: `(app):reset-${Date.now()}`, name: "(app)" }] } as never);
  };
  const done = () => {
    if (ending.current) return;
    ending.current = true;
    useCall.getState().clear();
    minimize();
  };
  const save = async () => {
    if (!held) return;
    const r = await saveTranscript(held, { sylo, sample });
    if (r !== "dismissed") setSaved(r === "downloaded" ? t`Transcript downloaded` : t`Transcript shared`);
  };
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(null), 2400);
    return () => clearTimeout(t);
  }, [saved]);

  if (!held) {
    // no call: nothing to show (a stale link, or Done from another copy of this view)
    return (
      <View style={[styles.fill, styles.center, { backgroundColor: c.canvas }]}>
        <Text variant="title.3" style={styles.ink}>
          <Trans>No call right now.</Trans>
        </Text>
        <PressableScale onPress={minimize} accessibilityRole="button" style={styles.textButton}>
          <Text variant="subheadline.strong" style={styles.ink}>
            <Trans>Back</Trans>
          </Text>
        </PressableScale>
      </View>
    );
  }

  const status = statusOf(held);
  const card = callCard(held, { now: Date.now(), sylo });
  // one box for your words. It is a private note to your Sylo, always, until you tap Answer on the question's own block; then it is an answer
  // to that question, shown as one, until it is sent, you go back to a note, or the question closes (./composer.ts). Nothing is inferred.
  const place: Place = { call: held.call.callId, ask: card.ask?.id };
  const box = settle(typed, place);
  const cue = cueOf(box, place, sylo);
  const aimed = cue?.mode ?? (box.answer === null ? "note" : "answer");
  const text = textOf(box, place);
  const canSend = route(box, place) !== undefined;
  const answerHere = () => {
    haptic("select");
    setBox((b) => answering(b, place));
    input.current?.focus();
  };
  const send = () => {
    if (!canSend) return;
    haptic("select");
    // the words leave the box only once they are delivered: an answer the chat no longer has a question for goes to your Sylo as a note
    setBox(
      sendBox(box, place, {
        answer: (words, ask) => useCall.getState().answer(place.call, { words, ask }),
        tell: (words) => useCall.getState().tell(words, place.call),
      }),
    );
  };

  const ended = card.phase === "ended" || card.phase === "unplaced" || card.phase === "refused";
  const talking = speaking(held);
  const mode: VoiceMode = ended ? "still" : status === "dialing" ? "dialing" : talking === "sylo" ? "sylo" : "them";
  const name = held.call.name;
  // an ended call's subtitle is how it went, in full (its length is in the card under it); a live one's is who is on it and for how long
  const subtitle = status === "dialing" ? t`Calling ${name}…` : ended ? card.title : `${name} · ${clock(elapsed)}`;
  const statusWords =
    status === "dialing"
      ? held.call.state === "ringing"
        ? t`Ringing…`
        : t`Starting…`
      : ended
        ? null
        : held.call.state === "asking"
          ? t`They're holding`
          : held.call.state === "hold"
            ? t`On hold`
            : held.call.state === "voicemail"
              ? t`Leaving a voicemail`
              : talking === "sylo"
                ? t`${sylo} is talking`
                : t`Listening`;

  const said = caption(held, sylo);
  // the whole conversation: after the call, and while it is up when asked for; otherwise the caption alone
  const transcript = ended || reading;
  const stageParts = { rings: !ended, status: statusWords !== null, placed: Boolean(card.placed) };
  const stageSize = transcript ? 64 : card.ask ? 128 : 176;
  const stageHeight = stageWant(stageSize, stageParts);
  const link = transcript ? !ended : lines.length > 0;

  // One rule for the screen (./stage.ts): the room is the window less the safe areas and the keyboard; the dock (the notices, the cue line and the box for
  // your words) is pinned at its foot and never gives way; everything above gives way in a set order, the question last. What each part wants is measured,
  // not assumed. Until every part has been measured the parts are drawn whole, and the structure below (the dock shrinks by nothing, every part above it
  // clips or scrolls) holds the dock in place all the same.
  const dockPad = Math.max(0, dockPadH - dockH);
  const measured: CallMeasured | null =
    roomH > 0 &&
    dockH > 0 &&
    headerH > 0 &&
    (transcript || !said || capM.lines > 0) &&
    (!card.ask || askM !== null) &&
    (!link || linkH > 0) &&
    (!sample || demoH > 0)
      ? {
          header: headerH,
          dock: dockH,
          stage: { size: stageSize, parts: stageParts },
          demo: sample ? demoH : 0,
          caption: transcript || !said ? { fixed: 0, line: 1, lines: 0 } : capM,
          link: link ? linkH : 0,
          transcript: transcript ? TRANSCRIPT_WANT : 0,
          ask: card.ask && askM ? askM : null,
        }
      : null;
  const fit = measured ? fitCallScreen(roomH - dockPad, measured) : null;
  const stageFit = fit?.stage ?? { ...fitStage(stageHeight, stageSize, stageParts), height: stageHeight };

  const dock = (
    <Animated.View style={[styles.dockPad, room.dock]} onLayout={(e) => setDockPadH(e.nativeEvent.layout.height)}>
      <View style={styles.column} onLayout={(e) => setDockH(e.nativeEvent.layout.height)}>
        {saved || listenProblem ? (
          <Text variant="footnote" align="center" style={[styles.inkSoft, styles.saved]} accessibilityLiveRegion="polite">
            {saved ?? listenProblem}
          </Text>
        ) : null}
        {ended ? (
          <View style={styles.endActions}>
            {lines.length > 0 ? <PillButton label={t`Save transcript`} onPress={save} ink /> : null}
            <PillButton label={t`Done`} onPress={done} />
          </View>
        ) : (
          <>
            {/* what the words are for, over the box while it holds any: the placeholder is hidden behind them. iOS ignores live regions, so a change of mode and a new notice are also said aloud */}
            <SaidAloud box={box} place={place} sylo={sylo} />
            {cue ? (
              <View style={styles.cueRow}>
                <Text
                  variant="footnote"
                  style={[cue.mode === "note" && !cue.warn ? styles.inkSoft : styles.ink, cue.mode === "answer" && styles.cueAnswer, styles.cueText]}
                  accessibilityLiveRegion="polite"
                >
                  {cue.words}
                </Text>
                {cue.mode === "answer" ? (
                  <PressableScale
                    onPress={() => setBox((b) => noteAgain(b, place))}
                    accessibilityRole="button"
                    accessibilityLabel={t`Back to a note`}
                    accessibilityHint={t`A private note only Sylo hears. Words you wrote for the answer stay in it`}
                    pressScale="pressSmall"
                    style={styles.cueBack}
                  >
                    <Text variant="footnote" style={[styles.inkSoft, styles.cueBackText]}>
                      <Trans>Back to a note</Trans>
                    </Text>
                  </PressableScale>
                ) : null}
              </View>
            ) : null}
            <View style={styles.controls}>
              <View style={[styles.composer, aimed === "answer" && styles.composerAnswer]}>
                <TextInput
                  ref={input}
                  value={text}
                  onChangeText={(t) => setBox((b) => typing(b, t, place))}
                  editable={card.can.tell || card.ask !== undefined}
                  placeholder={aimed === "answer" ? t`Your answer` : t`Tell ${sylo} privately`}
                  placeholderTextColor={c.inkFaint}
                  autoFocus={params.tell === "1"}
                  returnKeyType="send"
                  onSubmitEditing={send}
                  accessibilityLabel={aimed === "answer" ? t`Your answer to the question above` : t`Tell ${sylo} privately`}
                  accessibilityHint={
                    aimed === "answer"
                      ? t`${sylo} tells them. They are holding.`
                      : t`A private note. ${sylo} works it into the call at its next turn. The other side doesn't hear you.`
                  }
                  style={styles.input}
                />
                <PressableScale
                  onPress={send}
                  disabled={!canSend}
                  accessibilityRole="button"
                  accessibilityLabel={aimed === "answer" ? t`Send the answer` : t`Send to ${sylo}`}
                  pressScale="pressSmall"
                  style={[styles.send, !canSend && styles.sendOff]}
                >
                  <SymbolView name={sym("arrow.up", "arrow_upward")} size={17} weight="bold" tintColor={c.canvas} />
                </PressableScale>
              </View>
              <RoundControl
                symbol={listening !== "off" ? sym("speaker.wave.2.fill", "volume_up") : sym("speaker.slash.fill", "volume_off")}
                label={listening === "on" ? t`Listening in` : listening === "connecting" ? t`Connecting` : t`Listen in`}
                selected={listening !== "off"}
                disabled={!card.can.listen && listening === "off"}
                hint={t`Plays the call here. The other side never hears you.`}
                onPress={() => {
                  haptic("select");
                  useCall.getState().toggleListening();
                }}
              />
              <RoundControl
                symbol={sym("phone.down.fill", "call_end")}
                label={t`End`}
                danger
                hint={t`${sylo} says goodbye and hangs up`}
                onPress={() => {
                  haptic("commit");
                  useCall.getState().hangUp();
                }}
              />
            </View>
          </>
        )}
      </View>
    </Animated.View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: c.canvas }]}>
      {/* the app's own sky: Sylo Light washing down from the top, behind your Sylo (it drifts while the call is up) */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Sky intensity="hero" fade={0.6} moving={!ended} origin={{ x: 0.5, y: 0.18 }} />
      </View>

      <Animated.View style={[styles.fill, { paddingTop: insets.top + 8 }, room.column]}>
        {/* the room: the column's own height is the window less the safe areas and the keyboard. The dock is its last child and never shrinks; every part above it has no minimum height and clips or scrolls */}
        <View style={styles.room} onLayout={(e) => setRoomH(e.nativeEvent.layout.height)}>
          <Part shown={fit?.header ?? true} onHeight={setHeaderH}>
            <View style={styles.column}>
              <View style={styles.header}>
                <CircleButton
                  symbol={sym("chevron.down", "keyboard_arrow_down")}
                  label={t`Minimize`}
                  hint={t`Keeps the call going while you use the app`}
                  onPress={minimize}
                />
                <View style={styles.titles} accessible accessibilityRole="header" accessibilityLabel={t`${{ topic: held.call.topic }}. ${subtitle}`}>
                  <Text variant="headline" align="center" numberOfLines={1} style={styles.ink}>
                    {held.call.topic}
                  </Text>
                  {/* it wraps rather than cutting the business's name */}
                  <Text variant="subheadline" align="center" numberOfLines={2} style={[styles.inkSoft, styles.tabular]}>
                    {subtitle}
                  </Text>
                </View>
                <CircleButton
                  symbol={sym("arrow.down.doc", "download")}
                  label={ended ? t`Save transcript` : t`Save the transcript so far`}
                  hint={Platform.OS === "web" ? t`Downloads it as a text file` : t`Shares it as a text file`}
                  onPress={save}
                />
              </View>
              <View style={styles.rule} />
            </View>
          </Part>

          {/* your Sylo on the phone stays where you can see it; big while the call is the sound, small over the whole conversation */}
          <View style={[styles.stage, { height: stageFit.height, paddingVertical: stageFit.size > 0 || stageFit.status ? stageFit.pad : 0 }]}>
            {stageFit.size > 0 ? <CallAvatar size={stageFit.size} mode={mode} rings={!ended && stageFit.rings} /> : null}
            {statusWords && stageFit.status ? (
              <Text variant="footnote" style={[styles.inkSoft, styles.statusWords]} accessibilityLiveRegion="polite">
                {statusWords}
              </Text>
            ) : null}
            {card.placed && stageFit.placed ? (
              <Text variant="caption" style={[styles.inkFaint, styles.placed]}>
                {card.placed}
              </Text>
            ) : null}
          </View>

          {transcript ? (
            /* the conversation: a panel rising under your Sylo (what scrolls up goes under its edge). Its ground is drawn behind the question and the dock too, but is not their layout parent */
            <View style={styles.transcriptArea}>
              <View style={styles.ground} pointerEvents="none" />
              <Transcript
                header={
                  ended ? (
                    <View>
                      <Outcome card={card} />
                      {lines.length > 0 ? (
                        <Text variant="headline" accessibilityRole="header" style={[styles.ink, styles.transcriptTitle]}>
                          Transcript
                        </Text>
                      ) : null}
                    </View>
                  ) : null
                }
                lines={lines}
                ended={ended}
                nameOf={(speaker) => speakerName(speaker, held.call, sylo)}
              />
            </View>
          ) : (
            /* not a live region: the caption changes with every word, and a screen reader would read each; a finished line is announced once, above */
            /* centred when it fits; when the room is short it keeps whole lines of the newest words, and goes before the question does */
            <View style={styles.captionArea}>
              {said ? <Caption who={said.who} text={said.text} mine={said.mine} fit={fit?.caption} onMeasure={setCapM} /> : null}
            </View>
          )}

          {link ? (
            <Part shown={fit?.link ?? true} onHeight={setLinkH}>
              {transcript ? (
                <TextButton label={t`Back to the latest line`} onPress={() => setReading(false)} />
              ) : (
                <TextButton label={t`Read the whole conversation`} onPress={() => setReading(true)} />
              )}
            </Part>
          ) : null}

          {sample ? (
            <Part shown={fit?.demo ?? true} onHeight={setDemoH}>
              <Text variant="caption" align="center" style={[styles.inkFaint, styles.demo]}>
                {DEMO}
              </Text>
            </Part>
          ) : null}

          {card.ask ? (
            <View
              style={[styles.column, styles.askWrap, fit?.ask && !fit.ask.shown && styles.askAway]}
              // the panel stays mounted when it has no room (it keeps measuring), so it is also kept from the screen reader while it is not drawn
              importantForAccessibility={fit?.ask && !fit.ask.shown ? "no-hide-descendants" : "auto"}
              accessibilityElementsHidden={fit?.ask ? !fit.ask.shown : false}
              pointerEvents={fit?.ask && !fit.ask.shown ? "none" : "auto"}
            >
              <View style={fit?.ask && !fit.ask.shown ? styles.partInnerAway : undefined}>
                <AskPanel
                  callId={held.call.callId}
                  card={card}
                  sylo={sylo}
                  answering={aimed === "answer"}
                  onAnswer={answerHere}
                  body={fit?.ask?.body}
                  onMeasure={setAskM}
                />
              </View>
            </View>
          ) : null}

          {dock}
        </View>
      </Animated.View>
      {room.simulated > 0 ? <View style={[styles.keyboardBlock, { height: room.simulated }]} pointerEvents="none" /> : null}
    </View>
  );
}

/** The most the transcript wants before the stage above it has given way: a few lines of it. */
const TRANSCRIPT_WANT = 160;

type CaptionMeasured = NonNullable<CallMeasured["caption"]>;
type AskMeasured = NonNullable<CallMeasured["ask"]>;

/** A height read from onLayout: kept only when it moved by more than a rounding. */
function useMeasure() {
  const [h, set] = useState(0);
  return [h, (to: number) => set((was) => (Math.abs(was - to) > 0.5 ? to : was))] as const;
}

/**
 * A part of the screen that can give way: drawn whole (`shown`) or gone. It has no minimum height and clips what does not fit, and its content is laid
 * out at its natural height whether it is shown or not, so the height it reports (`onHeight`) is what it wants, never what it was given.
 */
function Part({ shown, onHeight, children }: { shown: boolean; onHeight: (h: number) => void; children: ReactNode }) {
  const styles = useCallStyles();
  const hidden = shown ? null : ({ "aria-hidden": true, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const);
  return (
    <View style={[styles.part, !shown && styles.partGone]} pointerEvents={shown ? "auto" : "none"} {...hidden}>
      <View style={[styles.partInner, !shown && styles.partInnerAway]} onLayout={(e) => onHeight(e.nativeEvent.layout.height)}>
        {children}
      </View>
    </View>
  );
}

/**
 * The caption: the speaker and the latest line, large. When the room is short it keeps whole lines of the newest words (never a glyph cut), the
 * top edge of what is cut fading. `fit` is how many lines it was given (./stage.ts); until the screen has measured it, it is drawn whole.
 */
function Caption({
  who,
  text,
  mine,
  fit,
  onMeasure,
}: {
  who: string;
  text: string;
  mine: boolean;
  fit: { height: number; lines: number } | undefined;
  onMeasure: (m: CaptionMeasured) => void;
}) {
  const c = useCallTheme();
  const styles = useCallStyles();
  const fontScale = useFontScale();
  const [speaker, setSpeaker] = useState(0);
  const [natural, setNatural] = useState(0);
  const [rows, setRows] = useState<readonly { text: string; height: number }[]>([]);
  // one line: as the platform drew it (native), else the token's pitch at the text size
  const line = rows[0]?.height ?? typeScale["title.2"].lineHeight * fontScale;
  const lines = natural > 0 ? Math.max(1, Math.round(natural / line)) : 0;
  const fixed = speaker + CAPTION_GAP;
  useEffect(() => {
    if (speaker > 0 && lines > 0) onMeasure({ fixed, line, lines });
  }, [speaker, fixed, line, lines, onMeasure]);
  const shown = fit ? fit.lines : Math.min(lines, CAPTION_LINES);
  const cut = lines > 0 && shown > 0 && shown < lines;
  // where the words are cut: the first line shown is drawn quieter (native: the same paragraph, so its breaks do not move)
  const first = Platform.OS === "web" || !cut ? -1 : lines - shown;
  const quiet = { color: withAlpha(c.ink, 0.32) };
  const hidden =
    fit && fit.height === 0 ? ({ "aria-hidden": true, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const) : null;
  return (
    <View style={[styles.caption, fit && { height: fit.height }]} {...hidden}>
      <Text variant="footnote" align="center" style={styles.inkSoft} onLayout={(e) => setSpeaker(e.nativeEvent.layout.height)}>
        {who}
      </Text>
      <View style={[styles.captionLines, fit && lines > 0 && { height: shown * line }, cut && Platform.OS === "web" && (topFade(line) as object)]}>
        <Text
          variant="title.2"
          align="center"
          style={[styles.ink, styles.captionText, mine && styles.captionMine]}
          onLayout={(e) => setNatural(e.nativeEvent.layout.height)}
          onTextLayout={(e) => {
            const next = e.nativeEvent.lines.map((l) => ({ text: l.text, height: l.height }));
            setRows((was) => (was.length === next.length && was.every((w, i) => w.text === next[i]?.text && w.height === next[i]?.height) ? was : next));
          }}
        >
          {first > 0 && rows.length === lines && rows.map((r) => r.text).join("") === text ? (
            <>
              {rows.filter((_, i) => i < first).map((r) => r.text)}
              <Text style={quiet}>{rows[first]?.text}</Text>
              {rows.filter((_, i) => i > first).map((r) => r.text)}
            </>
          ) : (
            text
          )}
        </Text>
      </View>
    </View>
  );
}

/** The web's fade of a cut top edge: a mask over the box, a line deep. */
function topFade(line: number) {
  const mask = `linear-gradient(to bottom, transparent 0, #000 ${Math.round(line * 0.9)}px)`;
  return { WebkitMaskImage: mask, maskImage: mask };
}

/** Says aloud what the box now is when its mode or its notice changes (never while the person just types); draws nothing. */
function SaidAloud({ box, place, sylo }: { box: Box; place: Place; sylo: string }) {
  const now = heardOf(box, place);
  const last = useRef(now);
  useEffect(() => {
    announce(saying(last.current, box, place, sylo), { shownIn: "live-region" });
    last.current = now;
    // only a change of mode or notice is said: not every key
  }, [now.mode, now.notice]);
  return null;
}

/** A quiet text button between the screen's two views. */
function TextButton({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useCallStyles();
  return (
    <PressableScale onPress={onPress} pressScale="pressSmall" accessibilityRole="button" accessibilityLabel={label} style={styles.textButton}>
      <Text variant="subheadline.strong" align="center" style={styles.inkSoft}>
        {label}
      </Text>
    </PressableScale>
  );
}

/**
 * What your Sylo asks you mid-call: the question, its quick replies (one to a line, full width), how long they're holding, and "Answer" to
 * reply in your own words: that turns the box below into an answer to this question. Without it the box is a note only your Sylo hears.
 * The head row never gives way; the question and its replies scroll in the room the screen leaves them.
 */
function AskPanel({
  callId,
  card,
  sylo,
  answering,
  onAnswer,
  body,
  onMeasure,
}: {
  callId: string;
  card: CallCard;
  sylo: string;
  answering: boolean;
  onAnswer: () => void;
  /** The room the screen gave the question and its replies, or undefined until it has measured them. */
  body: number | undefined;
  onMeasure: (m: AskMeasured) => void;
}) {
  useLanguageUpdates();
  const c = useCallTheme();
  const styles = useCallStyles();
  const fontScale = useFontScale();
  const [now, setNow] = useState(() => Date.now());
  const [panelH, setPanelH] = useMeasure();
  const [headH, setHeadH] = useMeasure();
  const [boxH, setBoxH] = useMeasure();
  const [content, setContent] = useMeasure();
  const [lineH, setLineH] = useState<number | null>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // one line of the question: as the platform drew it (native), else the token's pitch at the text size
  const line = lineH ?? typeScale.callout.lineHeight * fontScale;
  // what never gives way is the panel less the room it gave the question: its padding, its head row and the gap under it (and the gap the panel leaves under itself)
  const fixed = panelH + ASK_GAP - boxH;
  useEffect(() => {
    if (panelH > 0 && boxH > 0 && content > 0 && headH > 0) onMeasure({ fixed, head: headH, body: content, line });
  }, [panelH, boxH, content, headH, fixed, line, onMeasure]);
  const ask = card.ask;
  if (!ask) return null;
  // the panel's own solid ground, which the question fades into where it is cut (the card colour is a veil in the dark theme)
  const ground = c.isDark ? mixOklab(c.canvas, "#FFFFFF", 0.05) : c.card;
  const cut = body !== undefined && content > 0 && body < content - 1;
  return (
    <View
      style={[styles.ask, { backgroundColor: ground }, answering && styles.askAnswering]}
      accessible={false}
      onLayout={(e) => setPanelH(e.nativeEvent.layout.height)}
    >
      <View style={styles.askHead} onLayout={(e) => setHeadH(e.nativeEvent.layout.height)}>
        <Text variant="caption" style={[styles.inkFaint, styles.askWho]} numberOfLines={1}>
          {t`${sylo} needs you`}
          <Text variant="caption" style={[styles.inkFaint, styles.tabular]}>
            {` · ${askLeft(ask.until, now)}`}
          </Text>
        </Text>
        {/* the one way to answer in your own words: it turns the box below into an answer to THIS question; the box is otherwise a private note */}
        <PressableScale
          onPress={answering ? undefined : onAnswer}
          disabled={answering}
          accessibilityRole="button"
          accessibilityLabel={answering ? t`Answering below` : t`Type an answer`}
          accessibilityHint={
            answering
              ? t`Your words in the box below go to them as the answer`
              : t`Answer in your own words. Turns the box below into your answer to this question`
          }
          accessibilityState={{ selected: answering, disabled: answering }}
          pressScale="pressSmall"
          style={styles.answerHit}
        >
          <View style={[styles.answerHere, answering && styles.answerHereOn]}>
            <Text variant="footnote" style={[styles.answerHereText, answering ? styles.inkSoft : styles.ink]}>
              {answering ? t`Answering below` : t`Type an answer`}
            </Text>
          </View>
        </PressableScale>
      </View>
      {/* the question and its replies in one box that takes the room left and scrolls when that is short (it starts at the question) */}
      <View style={[styles.askBox, body !== undefined && { height: body }]} onLayout={(e) => setBoxH(e.nativeEvent.layout.height)}>
        <ScrollView
          scrollEnabled={cut}
          showsVerticalScrollIndicator={cut}
          nestedScrollEnabled
          contentContainerStyle={styles.askBody}
          onContentSizeChange={(_w, h) => setContent(h)}
        >
          <Text
            variant="callout"
            style={styles.ink}
            accessibilityLiveRegion="polite"
            onTextLayout={(e) => {
              const first = e.nativeEvent.lines[0]?.height;
              if (first) setLineH((was) => (was === first ? was : first));
            }}
          >
            {ask.question}
          </Text>
          {ask.options.length > 0 ? (
            <View style={styles.replies} accessibilityRole="list">
              {ask.options.map((option) => (
                <PressableScale
                  key={option}
                  onPress={() => {
                    haptic("select");
                    useCall.getState().answer(callId, { ask: ask.id, reply: option });
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={option}
                  containerStyle={styles.replyCell}
                  style={styles.reply}
                >
                  <Text variant="subheadline.strong" align="center" style={styles.ink}>
                    {option}
                  </Text>
                </PressableScale>
              ))}
            </View>
          ) : null}
        </ScrollView>
        {cut ? <EdgeFade edge="bottom" color={ground} style={styles.askFade} /> : null}
      </View>
    </View>
  );
}

/** The conversation, newest at the bottom; it follows the live line while you're at its end. */
function Transcript({
  header,
  lines,
  ended,
  nameOf,
}: {
  header: ReactNode;
  lines: readonly CallLine[];
  ended: boolean;
  nameOf: (speaker: CallLine["speaker"]) => string;
}) {
  useLanguageUpdates();
  const sylo = nameOf("sylo");
  const c = useCallTheme();
  const styles = useCallStyles();
  const ref = useRef<ScrollViewInstance>(null);
  const [following, setFollowing] = useState(true);
  // the first time it opens on a live call it starts at the end, still: the whole conversation never scrolls by under the eye from the top. After that a
  // new line glides in
  const placed = useRef(false);
  const follow = () => {
    if (!following) return;
    ref.current?.scrollToEnd({ animated: placed.current });
    placed.current = true;
  };
  const live = lines.some((line) => !line.final);
  const rows = useMemo(() => transcriptRows(lines, { sylo, business: nameOf("them") }), [lines, sylo, nameOf]);
  return (
    <View style={styles.fill}>
      <ScrollView
        ref={ref}
        style={styles.fill}
        contentContainerStyle={styles.transcript}
        onContentSizeChange={() => {
          if (!ended) follow();
        }}
        onScroll={(e) => {
          const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
          const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48;
          if (atEnd !== following) setFollowing(atEnd);
        }}
        scrollEventThrottle={64}
      >
        <View style={styles.column}>
          {header}
          <TranscriptLines rows={rows} quiet={(row, i) => !ended && (i < rows.length - 1 || live) && !row.live} />
        </View>
      </ScrollView>
      {!following && !ended ? (
        <PressableScale
          onPress={() => {
            setFollowing(true);
            ref.current?.scrollToEnd({ animated: true });
          }}
          accessibilityRole="button"
          accessibilityLabel={t`Jump to live`}
          style={styles.jump}
        >
          <SymbolView name={sym("arrow.down", "arrow_downward")} size={12} weight="bold" tintColor={c.canvas} />
          <Text variant="footnote" style={styles.jumpText}>
            <Trans>Jump to live</Trans>
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** How it went: the title, the summary, the facts, each ask and its answer. */
function Outcome({ card }: { card: CallCard }) {
  useLanguageUpdates();
  const styles = useCallStyles();
  return (
    <View style={styles.outcome}>
      <Text variant="caption" style={styles.inkFaint}>
        {card.status}
      </Text>
      <Text variant="headline" style={[styles.ink, styles.outcomeSummary]}>
        {card.title}
      </Text>
      {card.summary ? (
        <Text variant="subheadline" style={[styles.inkSoft, styles.summary]}>
          {card.summary}
        </Text>
      ) : null}
      {card.facts.map((fact, i) => (
        <View key={`${i}:${fact}`} style={[styles.fact, i > 0 && styles.factRule]}>
          <Text variant="subheadline" style={[styles.ink, styles.factValue]}>
            {fact}
          </Text>
        </View>
      ))}
      {card.asks.map((ask) => (
        <View
          key={ask.question}
          style={[styles.fact, styles.factRule]}
          accessible
          accessibilityLabel={t`${{ question: ask.question }} ${{ answer: ask.answer }}`}
        >
          <Text variant="footnote" style={[styles.inkSoft, styles.factLabel]}>
            <Trans>Asked you</Trans>
          </Text>
          <View style={styles.factValue}>
            <Text variant="footnote" style={styles.inkSoft}>
              {ask.question}
            </Text>
            <Text variant="subheadline" style={styles.ink}>
              {ask.answer}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

function CircleButton({ symbol, label, hint, onPress }: { symbol: SymbolViewProps["name"]; label: string; hint?: string; onPress: () => void }) {
  const c = useCallTheme();
  const styles = useCallStyles();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={styles.circle}
    >
      <SymbolView name={symbol} size={18} weight="semibold" tintColor={c.ink} />
    </PressableScale>
  );
}

/** Listen in and End: a 48 pt round face beside the box for your words, named for assistive tech (the glyph says the rest). */
function RoundControl({
  symbol,
  label,
  hint,
  onPress,
  selected = false,
  danger = false,
  disabled = false,
}: {
  symbol: SymbolViewProps["name"];
  label: string;
  hint: string;
  onPress: () => void;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  const c = useCallTheme();
  const styles = useCallStyles();
  const face = danger ? c.end : selected ? c.ink : c.control;
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ selected: danger ? undefined : selected, disabled }}
      style={[styles.round, { backgroundColor: face }, disabled && styles.controlOff]}
    >
      <SymbolView name={symbol} size={21} weight="semibold" tintColor={danger ? c.onEnd : selected ? c.canvas : c.ink} />
    </PressableScale>
  );
}

function PillButton({ label, onPress, ink = false }: { label: string; onPress: () => void; ink?: boolean }) {
  const c = useCallTheme();
  const styles = useCallStyles();
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={[styles.pill, ink ? styles.pillInk : styles.pillGlass]}>
      <Text variant="headline" align="center" style={{ color: ink ? c.canvas : c.ink }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** The screen's styles in the theme's colours (light or dark), made once per theme. */
function useCallStyles() {
  const c = useCallTheme();
  return useMemo(() => makeStyles(c), [c.isDark]); // eslint-disable-line react-hooks/exhaustive-deps
}

const makeStyles = (c: CallTheme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    center: { alignItems: "center", justifyContent: "center", gap: 12 },
    column: {
      width: "100%",
      maxWidth: COLUMN,
      alignSelf: "center",
      paddingHorizontal: layout.gutter.compact,
    },
    ink: { color: c.ink },
    inkSoft: { color: c.inkSoft },
    inkFaint: { color: c.inkFaint },
    tabular: { fontVariant: ["tabular-nums"] },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 52,
    },
    titles: { flex: 1, minWidth: 0, gap: 1 },
    rule: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: c.rule,
      marginTop: 12,
    },
    circle: {
      width: HIT_TARGET,
      height: HIT_TARGET,
      borderRadius: HIT_TARGET / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.control,
    },
    // the room: the screen's column less the keyboard and the safe areas. Nothing in it is taller than it; what does not fit clips or scrolls
    room: { flex: 1, minHeight: 0, overflow: "hidden" },
    // a part that can give way: no minimum height, clips, and lays its content out at its natural height whether it is shown or not
    part: { flexShrink: 1, minHeight: 0, overflow: "hidden" },
    partGone: { height: 0 },
    partInner: { flexShrink: 0 },
    // out of the flow once the part has no room: Android lays a child of a box with no height out at no height either, and the part would then report that,
    // be drawn whole, report its own height again, and so on for ever; out of the flow it is laid out at its natural height, as when it is drawn
    partInnerAway: { position: "absolute", left: 0, right: 0, top: 0 },
    // the dock is the room's last child and never shrinks
    dockPad: { flexShrink: 0 },
    stage: { alignItems: "center", justifyContent: "center", flexShrink: 1, minHeight: 0, overflow: "hidden" },
    transcriptArea: { flex: 1, minHeight: 0 },
    // the transcript's panel ground, drawn from the transcript's top to the room's foot (the room clips it): behind the question and the dock, not their parent
    ground: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      height: 4000,
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      borderCurve: "continuous",
      backgroundColor: c.panel,
      boxShadow: c.shadowCard,
    },
    keyboardBlock: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: c.isDark ? "#2A2B30" : "#D4D6DC" },
    transcriptTitle: { marginTop: 22, marginBottom: -4 },
    statusWords: { marginTop: 14, fontWeight: "600" },
    placed: { marginTop: 4 },
    summary: { marginBottom: 8 },
    ask: {
      gap: 10,
      marginBottom: ASK_GAP,
      padding: 14,
      borderRadius: 22,
      borderCurve: "continuous",
      backgroundColor: c.card,
    },
    askAnswering: { boxShadow: `inset 0 0 0 1.5px ${c.ink}` },
    // the press box is HIT_TARGET tall (the web ignores `hitSlop`), the pill drawn in it 32
    answerHit: { minHeight: HIT_TARGET, justifyContent: "center" },
    answerHere: { minHeight: 32, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", borderRadius: 999, backgroundColor: c.control },
    answerHereOn: { backgroundColor: "transparent" },
    answerHereText: { fontWeight: "600" },
    askWho: { flex: 1, minWidth: 0 },
    askWrap: { flexShrink: 1, minHeight: 0, overflow: "hidden" },
    askAway: { height: 0, flexShrink: 0 },
    askBox: { minHeight: 0, flexShrink: 1, overflow: "hidden" },
    askBody: { gap: 10 },
    askFade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 28 },
    replies: { gap: 8 },
    replyCell: { alignSelf: "stretch" },
    askHead: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      minHeight: HIT_TARGET,
      marginTop: -(HIT_TARGET - 20) / 2,
      marginBottom: -(HIT_TARGET - 20) / 2,
    },
    reply: {
      minHeight: 48,
      borderRadius: 999,
      paddingHorizontal: 16,
      paddingVertical: 10,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.control,
    },
    transcript: { paddingBottom: 16 },
    jump: {
      position: "absolute",
      bottom: 10,
      alignSelf: "center",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 14,
      minHeight: HIT_TARGET,
      borderRadius: HIT_TARGET / 2,
      backgroundColor: c.ink,
    },
    jumpText: { color: c.canvas, fontWeight: "600" },
    composer: {
      flex: 1,
      minWidth: 0,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      padding: 4,
      paddingStart: 16,
      borderRadius: 26,
      backgroundColor: c.control,
    },
    input: { flex: 1, minWidth: 0, minHeight: HIT_TARGET, color: c.ink, fontSize: typeScale.input.fontSize },
    send: {
      width: HIT_TARGET,
      height: HIT_TARGET,
      borderRadius: HIT_TARGET / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.ink,
    },
    sendOff: { opacity: 0.4 },
    cueRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingBottom: 4 },
    cueText: { flex: 1, minWidth: 0 },
    cueAnswer: { fontWeight: "600" },
    cueBack: { minHeight: HIT_TARGET, justifyContent: "center" },
    cueBackText: { fontWeight: "600", textDecorationLine: "underline" },
    composerAnswer: { backgroundColor: c.panel, boxShadow: `inset 0 0 0 1.5px ${c.ink}` },
    controls: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingTop: 4,
    },
    controlOff: { opacity: 0.45 },
    round: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
    captionArea: { flex: 1, minHeight: 0, overflow: "hidden", justifyContent: "center" },
    caption: { alignSelf: "stretch", flexShrink: 1, minHeight: 0, overflow: "hidden", gap: CAPTION_GAP, paddingHorizontal: 28 },
    // the words: whole lines in a box that keeps the newest (the rest is cut from the top)
    captionLines: { alignSelf: "stretch", minHeight: 0, overflow: "hidden", justifyContent: "flex-end" },
    captionText: { ...face("600") },
    captionMine: { opacity: 0.78 },
    demo: { marginTop: 14 },
    saved: { marginBottom: 10 },
    endActions: { gap: 10, paddingTop: 8 },
    pill: {
      minHeight: 52,
      borderRadius: 26,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 24,
    },
    pillInk: { backgroundColor: c.ink },
    pillGlass: { backgroundColor: c.control },
    textButton: {
      minHeight: HIT_TARGET,
      justifyContent: "center",
      paddingHorizontal: 16,
    },
    outcome: {
      alignSelf: "stretch",
      marginTop: 16,
      padding: 18,
      borderRadius: 22,
      borderCurve: "continuous",
      backgroundColor: c.card,
    },
    outcomeSummary: { marginTop: 4, marginBottom: 10 },
    fact: {
      flexDirection: "row",
      alignItems: "baseline",
      gap: 12,
      paddingVertical: 9,
    },
    factRule: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.rule,
    },
    factLabel: { width: 92 },
    factValue: { flex: 1, minWidth: 0 },
  });
