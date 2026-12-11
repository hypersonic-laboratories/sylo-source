/**
 * RoutineCard: your Sylo asks to do something on a schedule, and you set it up here or say not now. The approval card's structure and motion
 * (CardShell: a panel with the needs-you beam while it waits, then its receipt in the same place), with a routine's own content.
 *
 *   ╭──────────────────────────────────────╮
 *   │ (⟳) “iPhone below ¥80,000”           │  your Sylo's name for it, when the card carries it (client protocol, rule 873): its word, so
 *   │     Sylo wants to do this for you …  │  quoted as theirs, with the device's own sentence under it saying who asks
 *   │ When      Every day at 9:00 AM       │  every row below was written on this device from the card's schedule, scopes and allowances
 *   │           Your time                  │  (core/routines/words.ts): all of it shows, nothing folds
 *   │ Tells you Writes to you here, with … │
 *   │ Reads     Your notes, and what it …  │  only what the card's scopes name
 *   │ May       Can send email to ana@…    │  what it may do without asking, a line each
 *   │ It does only these without asking …  │
 *   │ Lasts     Until you stop it, 400 …   │
 *   │ ☾ How it runs while your devices …   │  one quiet line: a tap opens who holds its keys while your devices sleep
 *   │ [   Not now   ] [   Set it up   ]    │  on one line, equals in size; one press signs
 *   │   ◷ It waits for your answer until … │  small and centred (../chat/cards/HonestLine)
 *   │ Approved. Sending it…                │  an answer on its way, or why one didn't go through (the card stays open)
 *   ╰──────────────────────────────────────╯
 *
 *   <RoutineCard face={cardFace(card, name, canAnswer, outcome)} fresh glass keep={id} onSign={sign} onDecline={decline} onView={openRoutines} />
 *
 * - It draws a face (./model.ts) and nothing else: no store, no build check. The signed-in build and the sample build hand it the same shape.
 * - Only a press on the yes signs, and only a press on Not now declines. Nothing answers by a swipe, a hold, a default or a remembered choice.
 * - While an answer is on its way both buttons wait with it. A refusal leaves the card open with its reason in plain words.
 * - A device that can't sign routines shows the card whole, with no buttons, and says where to answer it.
 * - The yes hands back the reading of the face it was drawn on, so a press signs the card as it was drawn or nothing (core/routines).
 * - Whole: every row of what it signs shows, at any length; the conversation scrolls past it as it does past a reply (no card
 *   scrolls inside itself).
 * - A card your Sylo sent again changed while it waited says only that: none of the routine's words, no yes, and "Not now" alone, so it
 *   is never left with nothing to press.
 * - Settled, it becomes its receipt in place: done (with View, to Tasks' Routines), not now, waited too long, or no longer needed.
 * - No arrival haptic: you didn't cause it.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { use, useEffect, useState } from "react";
import { Platform, StyleSheet, View, type ViewStyle } from "react-native";
import { announce, typeScale, useTheme } from "@/design";
import type { AskPreview } from "@/features/chat/asks/kept";
import { ROUTINE_ART } from "@/features/chat/asks/preview-art";
import { CardShell, type ReceiptSpec } from "@/features/chat/cards/CardShell";
import { HonestLine } from "@/features/chat/cards/HonestLine";
import { CardHead, Detail, Note, unbroken, useFirstLine } from "@/features/chat/cards/parts";
import { ACT_MAX } from "@/features/chat/cards/size";
import { LightOwnerContext } from "@/features/chat/light";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, PressableScale, Text } from "@/ui";
import { firstRoutineNote, lastsRow } from "../../core/routines/words";
import { useFontScale } from "../../ui/useFontScale";
import type { CardOutcome, RoutineCardFace } from "./model";
import { Terms } from "./Terms";

/** The Routines glyph, as Your Sylo's section carries it. */
export const ROUTINE_GLYPH: SymbolViewProps["name"] = { ios: "clock.arrow.circlepath", android: "update", web: "update" };
const SLEEP: SymbolViewProps["name"] = { ios: "moon", android: "bedtime", web: "bedtime" };
const KEY: SymbolViewProps["name"] = { ios: "key", android: "key", web: "key" };
const CLOCK: SymbolViewProps["name"] = { ios: "clock", android: "schedule", web: "schedule" };
const PROBLEM: SymbolViewProps["name"] = { ios: "exclamationmark.circle", android: "error", web: "error" };

export type RoutineCardProps = {
  face: RoutineCardFace;
  /** It arrived while you watched: it Appears. One already waiting sits still. */
  fresh?: boolean;
  /** Its beam may move: the oldest card waiting, when two wait (one moving light at a time). */
  lit?: boolean;
  /** With the reading of the face the press landed on. */
  onSign: (cardId: string, reading: string | undefined) => void;
  onDecline: (cardId: string) => void;
  /** Opens Tasks' Routines, from the signed receipt. */
  onView?: () => void;
  /** Over a picture or the Sylo sky, the cards' glass (CardShell): a card in the conversation. */
  glass?: boolean;
  /** An ask at the conversation's end, by its id: its ending is kept there (CardShell's `keep`). */
  keep?: string;
};

/** Room kept at the far end of the title and the sentence under it, so neither runs to the card's edge. */
const HEAD_INSET = 8;

export function RoutineCard({ face, fresh = false, lit = true, onSign, onDecline, onView, glass = false, keep }: RoutineCardProps) {
  useLanguageUpdates();
  const waiting = face.outcome === null;
  const stacked = useFontScale() >= 1.3;
  // what its receipt opens, once answered: the routine as the card showed it
  const rows = [
    { label: t`When`, lines: [face.when], note: face.zone },
    { label: t`Tells you`, lines: [face.tells] },
    { label: t`Reads`, lines: face.reads },
    ...(face.allow === undefined || face.allow.lines.length === 0 ? [] : [{ label: t`May`, lines: face.allow.lines }]),
    { label: t`Lasts`, lines: [lastsRow()] },
  ];
  const preview: AskPreview | undefined = face.changed
    ? undefined
    : {
        title: face.title,
        art: "routine",
        ...(face.lead === undefined ? {} : { lead: face.lead }),
        rows: rows.map((row) => ({ label: row.label, value: [...row.lines, ...(row.note ? [row.note] : [])].join("\n") })),
      };
  // one moving light at a time: an ask in the transcript that owns it keeps it, and this card's beam rests
  const owner = use(LightOwnerContext);
  const receipts: Record<CardOutcome, ReceiptSpec> = {
    signed: {
      mark: "done",
      text: face.receipts.signed,
      ...(onView ? { actions: [{ label: t`View`, onPress: onView, hint: t`Opens your routines` }] } : {}),
    },
    declined: { mark: "neutral", text: face.receipts.declined },
    expired: { mark: "neutral", text: face.receipts.expired },
    closed: { mark: "neutral", text: face.receipts.closed },
  };
  // iOS reads no live region: an answer on its way, and why one didn't go through, are said as they appear
  const said = face.line?.text;
  const isProblem = face.line?.tone === "problem";
  useEffect(() => {
    announce(said, { assertive: isProblem, shownIn: "live-region" });
  }, [said, isProblem]);

  return (
    <CardShell
      outcome={face.outcome}
      receipts={receipts}
      fresh={fresh}
      glass={glass}
      {...(keep === undefined ? {} : { keep, ...(preview === undefined ? {} : { preview }) })}
      beam={{ active: waiting, moving: waiting && lit && owner.kind !== "approval" }}
      accessibilityLabel={face.arrival}
    >
      <CardHead title={face.title} titleLines={3} art={ROUTINE_ART} inset={HEAD_INSET} {...(face.lead === undefined ? {} : { detail: face.lead })} />
      {face.changed ? (
        // nothing of the routine: what this device read first is no longer what is asked
        <Note glyph={PROBLEM} text={face.changed} tone="secondary" />
      ) : (
        <>
          {face.reason ? <Note text={face.reason} /> : null}
          {/* what the yes signs: When, Tells you, Reads, May, how long it lasts, every row whole */}
          <View style={[styles.words, KEEP_WORDS]}>
            <Terms rows={rows} />
            {face.allow === undefined ? null : <Note text={face.allow.note} tone="secondary" />}
          </View>
          {/* who holds its keys while your devices sleep: one quiet line, the whole of it a tap away (the card was a wall of notes) */}
          <SleepNote />
        </>
      )}

      <View style={[styles.answers, KEEP_WORDS]}>
        {face.canAnswer && face.canSign ? (
          // one line, as the shared Actions pair is: "Not now" at its start, the yes after it, equals in size; where the text is large they stack
          <View style={[styles.pair, stacked ? styles.pairStacked : null]}>
            <View style={stacked ? null : styles.half}>
              <Button
                size="card"
                label={face.signLabel}
                // the reading of this face: a press that lands on a card that changed underneath it signs nothing
                onPress={() => onSign(face.cardId, face.reading)}
                loading={face.busy === "sign"}
                disabled={face.busy === "decline"}
                even={!stacked}
                accessibilityHint={t`Signs this routine on this device. It runs from its next time.`}
              />
            </View>
            {/* "Not now" in the quiet fill, and no haptic */}
            <View style={stacked ? null : styles.half}>
              <Button
                variant="secondary"
                size="card"
                label={t`Not now`}
                onPress={() => onDecline(face.cardId)}
                haptic={null}
                loading={face.busy === "decline"}
                disabled={face.busy === "sign"}
                even={!stacked}
                accessibilityHint={face.keeps}
              />
            </View>
          </View>
        ) : null}
        {face.canAnswer && !face.canSign ? (
          // the no alone: this card takes no signature, and declining only takes away
          <View style={styles.actions}>
            <Button
              variant="secondary"
              size="card"
              label={t`Not now`}
              onPress={() => onDecline(face.cardId)}
              haptic={null}
              loading={face.busy === "decline"}
              accessibilityHint={face.keeps}
            />
          </View>
        ) : null}
        {/* until when it waits: small and centred under the answers, a sentence a row where it doesn't fit one (../chat/cards/HonestLine) */}
        {face.changed || !waiting ? null : <HonestLine glyph={CLOCK} text={face.waits} />}
        {face.line ? (
          <View accessibilityLiveRegion="polite" aria-live="polite">
            <Note glyph={isProblem ? PROBLEM : undefined} text={face.line.text} tone={isProblem ? "danger" : "secondary"} />
          </View>
        ) : null}
      </View>
    </CardShell>
  );
}

/** Who holds a routine's keys while your devices sleep: one quiet line that opens to the whole note, in the card's recessed tray, where it was. */
function SleepNote() {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const down = useFirstLine(typeScale.footnote.lineHeight, 14);
  const text = firstRoutineNote();
  return (
    <View style={styles.sleep}>
      <PressableScale
        onPress={() => setOpen((was) => !was)}
        pressScale="pressSmall"
        haptic="select"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={t`How it runs while your devices sleep`}
        style={styles.sleepRow}
      >
        <SymbolView name={SLEEP} size={14} tintColor={colors.accent.text} />
        <Text variant="footnote" style={[styles.sleepLink, { color: colors.accent.text }]}>
          {t`How it runs while your devices sleep`}
        </Text>
      </PressableScale>
      {open ? (
        <Detail>
          <View style={styles.keys} accessible accessibilityLabel={text}>
            <SymbolView name={KEY} size={14} tintColor={colors.text.secondary} style={[styles.keyGlyph, { marginTop: down }]} />
            <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out" style={styles.flex}>
              {unbroken(text, true)}
            </Text>
          </View>
        </Detail>
      ) : null}
    </View>
  );
}

/**
 * Korean and Japanese dates and times in the card's rows and answers break at their spaces only, never inside a word ("오 / 후 2:38"): the
 * browser breaks Hangul between any two syllables unless told otherwise, and the phone's own text already does not. Not the title, whose
 * Japanese has no spaces to break at (BalancedText evens its lines instead).
 */
const KEEP_WORDS: ViewStyle | undefined = Platform.OS === "web" ? ({ wordBreak: "keep-all" } as ViewStyle) : undefined;

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  // the card's own rhythm between the words
  words: { gap: 10 },
  // the answers and the lines under them
  answers: { gap: 12, marginTop: 4 },
  // Actions' own rhythm (cards/parts.tsx), for the no alone
  actions: { gap: 8, marginTop: 2 },
  // the pair as Actions draws it: the no first on the line, the yes after it (the yes first in the tree, so a screen reader meets it first)
  pair: { flexDirection: "row-reverse", alignItems: "center", gap: 8 },
  pairStacked: { flexDirection: "column", alignItems: "stretch" },
  half: { flex: 1, maxWidth: ACT_MAX },
  sleep: { gap: 8 },
  // a 44 pt reach around one quiet line
  sleepRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, marginVertical: -10, alignSelf: "flex-start" },
  sleepLink: { fontWeight: "600" },
  keys: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  keyGlyph: { width: 14, height: 14 },
});
