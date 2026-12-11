/**
 * The takeover on a wide window (900 and over): a right-hand panel beside the chat, full height, dark.
 *
 *   ┌───────────────┬──────────────────────────────┐
 *   │               │ You have control   [Stop][Hand back](×) │   watching: the task's title, then "example.com · Working"; [Stop] [Take control]
 *   │   the chat    ├──────────────────────────────┤
 *   │               │ the box's whole Chrome window, fitted to the panel │   never cropped, never stretched: the picture alone, centred
 *   │               │ [Copy to device] [Paste from device]               │   in control only, its row kept (empty) while watching
 *   └───────────────┴──────────────────────────────┘
 *
 * The picture is the same one the phone draws (TakeoverStage), so the same input drives it; this file is only the panel around it. It does
 * not own the Stop confirmation or the hand back: the screen passes them in.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { typeScale, useTheme } from "../../../../design";
import { Text } from "../../../../ui";
import { LiveMark } from "../live/LiveMark";
import { HoldNote } from "./HoldNote";

/** The colours the panel and its stage are drawn in: `PANEL` (dark) or the theme's (`usePanelPalette`). */
export interface PanelPalette {
  bar: string;
  body: string;
  /** A pill or chip's fill on the body (the waiting words, the stale note). */
  pill: string;
  line: string;
  text: string;
  dim: string;
  fill: string;
  primary: string;
  onPrimary: string;
  danger: string;
  /** Whether the bones of the connecting picture are drawn dark. */
  dark: boolean;
}

/**
 * The takeover's colours on the phone: dark in either theme (a window onto another machine's screen reads as a screen). The phone's
 * page is #050505 with #28292B buttons. The wide window's panel is the chat's own canvas instead (`usePanelPalette`).
 */
export const PANEL = {
  bar: "#232323",
  body: "#1C1C1C",
  pill: "#232323",
  dark: true,
  /** The phone's page. */
  page: "#050505",
  line: "rgba(255,255,255,0.10)",
  text: "#FFFFFF",
  dim: "#A3A3A3",
  fill: "rgba(255,255,255,0.10)",
  /** A round button or pill on the phone's page, and the toolbar's capsule. */
  tonal: "#28292B",
  danger: "#FF6B62",
  /** The brand's white primary button, on the dark bar. */
  primary: "#FFFFFF",
  onPrimary: "#111111",
} as const;

/** The most the picture is inset from the panel's edges, and the header's height (66). */
export const PANEL_INSET = 12;
export const PANEL_HEADER = 66;
/** The width the header gives the task's title before the buttons share its row: under it, a title is never squeezed to a few letters a line. */
const TITLE_BASIS = 260;
/** The footer's row (a chip's 36 and the inset under it), held whether or not the person drives, so the picture's area is the same in both. */
export const PANEL_FOOTER = 36 + PANEL_INSET;

/**
 * The wide window's panel: the chat canvas's own colour in light and in dark, the page's text and hairlines on it, so the panel reads as a part of
 * the page beside it and not a second surface. Its one main button is the theme's inverse pair.
 */
export function usePanelPalette(): PanelPalette {
  const { colors } = useTheme();
  return {
    bar: colors.bg.canvas,
    body: colors.bg.canvas,
    pill: colors.bg.muted,
    line: colors.border.subtle,
    text: colors.text.primary,
    dim: colors.text.secondary,
    fill: colors.bg.muted,
    primary: colors.bg.inverse,
    onPrimary: colors.text.inverse,
    danger: colors.status.dangerText,
    dark: false,
  };
}

const CHECK: SymbolViewProps["name"] = { ios: "checkmark", android: "check", web: "check" };
const CLOSE: SymbolViewProps["name"] = { ios: "xmark", android: "close", web: "close" };
const STOP: SymbolViewProps["name"] = { ios: "stop.circle", android: "stop_circle", web: "stop_circle" };
const COPY: SymbolViewProps["name"] = { ios: "square.on.square", android: "filter_none", web: "filter_none" };
const PASTE: SymbolViewProps["name"] = { ios: "doc.on.clipboard", android: "content_paste", web: "content_paste" };

export function TakeoverPanel({
  width,
  title,
  sub,
  live,
  driving,
  held = false,
  stoppable,
  sylo,
  pasteDim,
  canTake,
  takeLabel = t`Take control`,
  takeHint,
  handBackHint,
  note,
  onTake,
  onDone,
  onClose,
  onStop,
  onCopy,
  onPaste,
  onPicture,
  strip,
  children,
}: {
  /** The panel's width, in points. */
  width: number;
  title: string;
  sub: string;
  /** Real video frames are on screen: the "Live" marker, in the header and never over the picture. */
  live: boolean;
  driving: boolean;
  /** Your Sylo says the person holds the browser, though this view does not drive it (it was left, or the app restarted): Hand back, and Take control again. */
  held?: boolean;
  stoppable: boolean;
  sylo: string;
  /** The device's clipboard has nothing on it. */
  pasteDim: boolean;
  /** Whether Take control is offered: not while the task waits for a browser, which it has none of to take. */
  canTake: boolean;
  /** What Take control says (it says what it does while the person's hands are full on this screen), and what it adds for a screen reader. */
  takeLabel?: string;
  takeHint?: string | undefined;
  /** What Hand back adds for a screen reader: which task it gives back. */
  handBackHint?: string | undefined;
  /** The one line of news under the header, whole: control moved to another screen, Sylo has the browser again. */
  note?: string | undefined;
  onTake(): void;
  /** The check: hand back, staying on the screen. */
  onDone(): void;
  /** The X: close (handing back, if the person drives). */
  onClose(): void;
  /** Stop, which the screen confirms. */
  onStop(): void;
  onCopy(): void;
  onPaste(): void;
  /** The area the picture fills, measured. */
  onPicture(size: { width: number; height: number }): void;
  /** The tabs of the window the picture shows, when it has more than one: above the picture, outside the area it is fitted to. */
  strip?: ReactNode;
  children: ReactNode;
}) {
  useLanguageUpdates();
  const p = usePanelPalette();
  return (
    <View style={[styles.panel, { width, backgroundColor: p.body, borderLeftColor: p.line }]} accessibilityViewIsModal={false}>
      <View style={[styles.header, { backgroundColor: p.bar }]}>
        <View style={styles.titles} accessibilityRole="header">
          <Text variant="headline" style={[styles.title, { color: p.text }]} maxFontSizeMultiplier={1.4}>
            {title}
          </Text>
          {sub || live ? (
            <View style={styles.subRow}>
              {live ? <LiveMark ink={p.text} fill={p.fill} /> : null}
              {sub ? (
                <Text variant="footnote" style={[styles.subText, { color: p.dim }]} maxFontSizeMultiplier={1.4}>
                  {sub}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={styles.actions}>
          {stoppable ? <Chip label={t`Stop`} glyph={STOP} tone="danger" onPress={onStop} /> : null}
          {driving ? (
            <Chip label={t`Hand back`} glyph={CHECK} tone="primary" onPress={onDone} hint={handBackHint ?? t`Hands the browser back to ${sylo}`} />
          ) : held ? (
            <>
              <Chip label={t`Hand back`} tone="quiet" onPress={onDone} hint={handBackHint ?? t`Hands the browser back to ${sylo}`} />
              {canTake ? <Chip label={takeLabel} tone="primary" onPress={onTake} hint={takeHint ?? t`${sylo} waits while you use the page`} /> : null}
            </>
          ) : canTake ? (
            <Chip label={takeLabel} tone="primary" onPress={onTake} hint={takeHint ?? t`${sylo} waits while you use the page`} />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={driving ? t`Hand back and close` : t`Close`}
            onPress={onClose}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              styles.x,
              { backgroundColor: p.fill, opacity: pressed ? 0.7 : hovered ? 0.85 : 1 },
            ]}
          >
            <SymbolView name={CLOSE} size={18} tintColor={p.text} />
          </Pressable>
        </View>
      </View>
      <View style={[styles.rule, { backgroundColor: p.line }]} />
      {note === undefined ? null : <HoldNote text={note} ink={p.text} fill={p.fill} />}
      {strip}
      <View
        style={styles.picture}
        onLayout={(e) => onPicture({ width: e.nativeEvent.layout.width - 2 * PANEL_INSET, height: e.nativeEvent.layout.height - 2 * PANEL_INSET })}
      >
        {children}
      </View>
      {/* always there, empty while only watching, so the picture's area is the one size in both: taking control changes the picture, never the panel */}
      <View style={styles.footer}>
        {driving ? (
          <>
            <Chip label={t`Copy to device`} glyph={COPY} tone="quiet" onPress={onCopy} hint={t`Puts the page’s selected text on this device’s clipboard`} />
            <Chip
              label={t`Paste from device`}
              glyph={PASTE}
              tone="quiet"
              dim={pasteDim}
              onPress={onPaste}
              hint={t`Types this device’s clipboard into the page`}
            />
          </>
        ) : null}
      </View>
    </View>
  );
}

type Tone = "primary" | "danger" | "quiet";

/** A pill of the panel's bar or footer: filled white for the one main answer, red-outlined for Stop, tonal for the rest. */
function Chip({
  label,
  glyph,
  tone,
  dim,
  hint,
  onPress,
}: {
  label: string;
  glyph?: SymbolViewProps["name"];
  tone: Tone;
  dim?: boolean;
  hint?: string;
  onPress: () => void;
}) {
  const p = usePanelPalette();
  const ink = tone === "primary" ? p.onPrimary : tone === "danger" ? p.danger : dim ? p.dim : p.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={dim ? { disabled: true } : undefined}
      disabled={dim}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.chip,
        tone === "primary" && { backgroundColor: p.primary },
        tone === "danger" && { borderWidth: 1, borderColor: p.danger },
        tone === "quiet" && { backgroundColor: p.fill },
        { opacity: dim ? 0.5 : pressed ? 0.7 : hovered ? 0.88 : 1 },
      ]}
    >
      {glyph ? <SymbolView name={glyph} size={16} weight="medium" tintColor={ink} /> : null}
      <Text variant="subheadline" numberOfLines={1} style={[styles.chipText, { color: ink }]} maxFontSizeMultiplier={1.4}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: { height: "100%", borderLeftWidth: StyleSheet.hairlineWidth },
  // the title is whole words, so it gets a column of its own width (TITLE_BASIS): the buttons go under it, at the right, when the panel is too narrow for both beside it
  header: {
    minHeight: PANEL_HEADER,
    paddingVertical: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingLeft: 20,
    paddingRight: 14,
  },
  titles: { flexGrow: 1, flexShrink: 1, flexBasis: TITLE_BASIS, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto" },
  title: { fontWeight: "600", fontSize: typeScale["title.3"].fontSize, lineHeight: 24 },
  subRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  subText: { flexShrink: 1 },
  rule: { height: StyleSheet.hairlineWidth },
  x: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  chip: { minHeight: 36, borderRadius: 18, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  chipText: { fontWeight: "600" },
  picture: { flex: 1, justifyContent: "center", paddingHorizontal: PANEL_INSET, paddingTop: PANEL_INSET, paddingBottom: PANEL_INSET },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: PANEL_FOOTER,
    paddingHorizontal: PANEL_INSET,
    paddingBottom: PANEL_INSET,
  },
});
