/**
 * CodeView: code the way an editor shows it, inside a card (the code card; the diff card draws its
 * own rows), and MonoBlock, the plain mono well for what the code printed.
 *
 *   <CodeView code={src} language="python" filename="rename_receipts.py" corner={12} open={open} onToggle={…} />
 *   <MonoBlock lines={ran.output} corner={12} open={open} onToggle={…} />
 *
 * - A recessed well (bg.sunken), its corners concentric with the card around it (`corner`).
 * - A tab bar: the file's name in mono, and Copy (the app's one clipboard writer, core/platform). Copy swaps to Copied for 2 s once the
 *   clipboard has the code, or to "Tap to copy" when the device refused it (a web page writes only in answer to a tap; the next tap writes again)
 *   (the old words rise 4 pt and fade, the new ones rise in after the 50 ms gap;
 *   Reduce Motion: a crossfade), `select` haptic, and says so to VoiceOver.
 * - Line numbers in a fixed gutter (tertiary, right-aligned); the code beside them scrolls sideways
 *   and never wraps mid-token (mono.code 15/22). It's one selectable text, so a long press
 *   selects across lines. The gutter and the code share the token's line height, so they stay level
 *   at every text size.
 * - Past `foldAt` lines it folds: the last line shown fades into the well, then "Show all 48 lines".
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { copiedWord, copyLabel, copyName, copyRoom } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { useTheme, withAlpha } from "@/design";
import { SidewaysScroll } from "@/features/chat/SidewaysScroll";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { CodeLanguage } from "@/mock/cards/types";
import { PressableScale, SwapWords, Text } from "@/ui";
import { lineCount, More } from "./kit";
import { type Token, tokenColor, tokenizeLines } from "./syntax";

/** The code as lines, without the trailing newline a file usually ends with. */
export const codeLines = (code: string) => code.replace(/\n+$/, "").split("\n");

export function CodeView({
  code,
  language,
  filename,
  label,
  corner,
  foldAt = 14,
  open,
  onToggle,
}: {
  code: string;
  language: CodeLanguage;
  filename?: string;
  /** What the tab says when there's no file name ("Python"). */
  label: string;
  corner: number;
  foldAt?: number;
  open: boolean;
  onToggle: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const all = tokenizeLines(code.replace(/\n+$/, ""), language);
  const folds = all.length > foldAt;
  const shown = folds && !open ? all.slice(0, foldAt) : all;
  return (
    <View style={[styles.well, { backgroundColor: colors.bg.sunken, borderRadius: corner }]}>
      <View style={styles.bar}>
        <Text variant="mono.small" color="tertiary" numberOfLines={1} ellipsizeMode="middle" style={styles.name}>
          {filename ?? label}
        </Text>
        <CopyButton text={code} count={all.length} />
      </View>
      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
      <View style={styles.body}>
        <View style={styles.gutter} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text variant="mono.code" color="tertiary" style={styles.numbers}>
            {shown.map((_, i) => i + 1).join("\n")}
          </Text>
        </View>
        <SidewaysScroll showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll} style={styles.flex}>
          <Text variant="mono.code" selectable style={styles.code}>
            {spans(shown, colors)}
          </Text>
        </SidewaysScroll>
        {folds && !open ? <LinearGradient pointerEvents="none" colors={[withAlpha(colors.bg.sunken, 0), colors.bg.sunken]} style={styles.fade} /> : null}
      </View>
      {folds ? <More open={open} label={t`Show all ${{ lineCount: lineCount(all.length) }}`} onPress={onToggle} style={styles.more} /> : null}
    </View>
  );
}

/** Lines of tokens as one text: plain words inherit the code's ink; the rest carry their colour. */
function spans(lines: Token[][], colors: ReturnType<typeof useTheme>["colors"]): ReactNode[] {
  const out: ReactNode[] = [];
  lines.forEach((line, i) => {
    if (i) out.push("\n");
    line.forEach((tok, k) => {
      if (tok.t === "plain") out.push(tok.s);
      else
        out.push(
          <Text key={`${i}.${k}`} variant="mono.code" style={{ color: tokenColor(colors, tok.t), fontStyle: tok.t === "comment" ? "italic" : "normal" }}>
            {tok.s}
          </Text>,
        );
    });
  });
  return out;
}

/** What the code printed: plain mono lines in a well, sideways scroll, folded past `foldAt`. */
export function MonoBlock({
  lines,
  corner,
  foldAt = 6,
  open,
  onToggle,
  label,
}: {
  lines: string[];
  corner: number;
  foldAt?: number;
  open: boolean;
  onToggle: () => void;
  label: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const folds = lines.length > foldAt;
  const shown = folds && !open ? lines.slice(0, foldAt) : lines;
  return (
    <View style={[styles.well, { backgroundColor: colors.bg.sunken, borderRadius: corner }]}>
      <View style={styles.outBody}>
        <SidewaysScroll showsHorizontalScrollIndicator={false} contentContainerStyle={styles.outScroll}>
          <Text variant="mono.small" selectable accessibilityLabel={t`${label}: ${{ join: shown.join(". ") }}`}>
            {shown.join("\n")}
          </Text>
        </SidewaysScroll>
        {folds && !open ? <LinearGradient pointerEvents="none" colors={[withAlpha(colors.bg.sunken, 0), colors.bg.sunken]} style={styles.fadeSmall} /> : null}
      </View>
      {folds ? <More open={open} label={t`Show all ${{ lineCount: lineCount(lines.length) }}`} onPress={onToggle} style={styles.more} /> : null}
    </View>
  );
}

/** Dev only: a headless script presses Copy (`autoplay-code-copy`); the newest code view answers. */
export const copyDev = { live: false, copy: () => {} };

/** Copy → Copied for 2 s (or Tap to copy, if the device refused), in place: the app's one copy behaviour (useCopy + ui/SwapWords), the widest word holding the width. */
function CopyButton({ text, count }: { text: string; count: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { phase, copy: write } = useCopy();
  // "Copied" once the clipboard has it: the press and its haptic answer on the frame of the tap, and the words swap
  // when the write says so (a write can hold the main thread for a moment, which would freeze a swap that started first; seen on the simulator).
  // The write itself starts in the tap, as a web page's clipboard needs; useCopy says what happened to a screen reader.
  const copy = () => {
    void write(text);
  };
  useEffect(() => {
    if (!__DEV__) return;
    copyDev.live = true;
    copyDev.copy = copy;
    return () => {
      copyDev.live = false;
      copyDev.copy = () => {};
    };
  });
  const tint = colors.text.secondary;
  const idle = t`Copy`;
  const face = (word: string) => (
    <View style={styles.copyRow}>
      <SymbolView
        name={
          word === copiedWord() ? { ios: "checkmark", android: "check", web: "check" } : { ios: "doc.on.doc", android: "content_copy", web: "content_copy" }
        }
        size={12}
        weight="semibold"
        tintColor={tint}
        style={styles.copyGlyph}
      />
      <Text variant="footnote" style={[styles.copyText, { color: tint }]}>
        {word}
      </Text>
    </View>
  );
  return (
    <PressableScale
      onPress={copy}
      haptic="select"
      pressScale="pressSmall"
      accessibilityLabel={copyName(phase, t`code`)}
      accessibilityHint={t`Copies all ${{ lineCount: lineCount(count) }}`}
      style={styles.copy}
    >
      <SwapWords words={copyLabel(phase, idle)} room={copyRoom(idle)} align="end" render={face} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  flex: { flexGrow: 1 },
  well: { borderCurve: "continuous", overflow: "hidden" },
  bar: { flexDirection: "row", alignItems: "center", minHeight: 40, paddingStart: 14, paddingEnd: 4, gap: 8 },
  name: { flex: 1, minWidth: 0 },
  rule: { height: StyleSheet.hairlineWidth },
  body: { flexDirection: "row", paddingVertical: 10 },
  gutter: { paddingStart: 12, paddingEnd: 12 },
  numbers: { textAlign: "right", fontVariant: ["tabular-nums"] },
  scroll: { paddingEnd: 16 },
  code: { flexShrink: 0 },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 44 },
  more: { marginStart: 14, marginBottom: 4, marginTop: -4 },
  outBody: { paddingVertical: 10 },
  outScroll: { paddingHorizontal: 14 },
  fadeSmall: { position: "absolute", left: 0, right: 0, bottom: 0, height: 32 },
  copy: { minHeight: 32, paddingHorizontal: 10, justifyContent: "center" },
  // trailing: the word ends where the well's text inset says (14 from the edge, as the file's name
  // starts 14 in), in both states; centred, the narrower "Copy" sat 7 pt further in at rest
  copyRow: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 5 },
  copyGlyph: { width: 12, height: 12 },
  copyText: { fontWeight: "600" },
});
