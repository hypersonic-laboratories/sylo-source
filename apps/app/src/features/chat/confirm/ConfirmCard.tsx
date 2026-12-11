/**
 * ConfirmCard: one confirm card on the dock above the composer (./ConfirmDock), as one quiet card of the Heads-up's family. It draws the `Ask` ./words
 * writes, and nothing else.
 *
 *   ╭──────────────────────────────────────╮  the needs-you light while it waits; glass over a picture or the Sylo sky (../cards/ground)
 *   │ (clay) Sylo wants to save a fact     │  the action's clay picture (./art), what your Sylo wants to do
 *   │        Topic  Health                 │  each detail on a line of its own
 *   │ ──────────────────────────────────── │
 *   │ Dentist on Friday at 3, the one on … │  the words it would save, at the card's full width (Show all past six lines)
 *   │  ◷ Sylo waits until 3:41 PM. Unanswered, nothing is done.  │  small and centred: one row when it fits, else a sentence a row
 *   │ [ Allow ]  Not now                   │  Allow solid; "Not now" its words alone, no haptic
 *   ╰──────────────────────────────────────╯
 *
 * - Answered, it becomes its receipt in place, at its foot (CardShell), as before.
 * - A card that changed while it waited says so, and offers "Not now" alone; one whose time passed here keeps Allow, off.
 * - Two or more waiting share one card instead (./ConfirmList).
 */
import type { ImageSource } from "expo-image";
import type { SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { Ask } from "../approval/ask";
import { askPreview } from "../asks/preview";
import { TextFold } from "../cards/artifacts/kit";
import { CardShell } from "../cards/CardShell";
import { HonestLine } from "../cards/HonestLine";
import type { ConfirmArtName } from "./art";
import { AskButtons, AskHead } from "./parts";

export const CLOCK: SymbolViewProps["name"] = { ios: "clock", android: "schedule", web: "schedule" };
export const PROBLEM: SymbolViewProps["name"] = { ios: "exclamationmark.circle", android: "error", web: "error" };

/** The clay picture, in points (the Heads-up's and the written pieces'). */
const ART = 40;

export function ConfirmCard({
  ask,
  art,
  fresh,
  light,
  keep,
  artName,
}: {
  ask: Ask;
  art: ImageSource;
  fresh: boolean;
  light: "moving" | "still";
  /** Its id: its ending is kept in the conversation (CardShell's `keep`). */
  keep?: string;
  /** Its clay picture's name (./art.ts), kept with its preview. */
  artName?: ConfirmArtName;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const waits = ask.outcome === null;
  return (
    <CardShell
      outcome={ask.outcome}
      receipts={ask.receipts}
      fresh={fresh}
      glass
      {...(keep === undefined ? {} : { keep, preview: askPreview(ask, artName === undefined ? undefined : `confirm:${artName}`) })}
      beam={{ active: waits, moving: light === "moving" && waits }}
      accessibilityLabel={ask.label}
    >
      <AskHead ask={ask} art={art} size={ART} title="title.card" />
      {ask.detail ? (
        <View style={[styles.words, { borderTopColor: colors.separator }]}>
          <TextFold text={ask.detail} open={open} onToggle={() => setOpen((o) => !o)} variant="body" />
        </View>
      ) : null}
      {ask.problem ? (
        // why a live region: the line arrives after an answer didn't go through (Android and the web; iOS is told by the dock)
        <View accessibilityLiveRegion="polite">
          <HonestLine glyph={PROBLEM} text={ask.problem} tone={ask.answers ? "danger" : "tertiary"} />
        </View>
      ) : null}
      <AskButtons ask={ask} lead />
      {/* how long it waits: small and centred under the answers, as every ask's is */}
      {ask.until ? <HonestLine glyph={CLOCK} text={ask.until} /> : null}
    </CardShell>
  );
}

const styles = StyleSheet.create({
  // the words take the card's whole width, under a hairline
  words: { paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
