/**
 * FactRow: one line on a page, with its receipt. The line is the fact; under it, where it came from.
 * Tap the line to open its receipt in place; that's where you correct it in chat or forget it.
 *
 *   Turns 12 on November 3
 *   [2] 💬 Chat · Sep 12                    its citation number on the page, then its source
 *
 *   ── opened ──────────────────────────────────────────────
 *   Turns 12 on November 3
 *   ┃ “Maya turns 12 on November 3rd. Remind me to plan something.”   your words, the kept part marked
 *   ┃ You, in Chat · Sat, Sep 12 · Open the conversation ›            blue rule: blue is you
 *   Used for   Maya’s passport renewal · 8:04 AM ›                    where it was used (Things)
 *   [ Correct in chat ]
 *   ( 🗑 Hold to forget )                                              a hold (ui/HoldToForget), never a tap
 *
 * Sources speak in their own grammar: your words are a quote on your blue rule with the part Sylo
 * kept marked (its receipt); what Sylo read on a site carries the site's letter disc
 * (the phone never fetches it); a connected app names itself; your own edits say what the line said
 * before. Sensitive lines stay hidden until you choose to see them.
 *
 * Correct in chat hands the line to Chat, over the message box, to say what is wrong. Forget is a hold:
 * when it fills the line's words come apart into dust (fx/Dissolve), then it goes (Undo). Q4: the line
 * itself never moves for style; only the receipt below it fades in (`fast`, 4 pt).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { radius, useReducedMotion, useTheme } from "@/design";
import { useListMotion } from "@/features/things/motion";
import { date, short } from "@/features/things/time";
import { Dissolve, type DissolveHandle, dustSeed } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { HoldToForget, LetterDisc, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { AX_TOP } from "./PageRow";
import type { PageLine } from "./pages/source";
import { isImport } from "./refs";
import type { Source } from "./types";
import { factWords, sourceChip } from "./words";

export type FactRowProps = {
  fact: PageLine;
  /** Where it was learned: a line is drawn here only where its source says (pages/view.ts `LineRow`). */
  source: Source;
  /** It stays hidden until shown: only where the source has such lines. */
  sensitive: boolean;
  now: number;
  open: boolean;
  onToggle: () => void;
  onForget: () => void;
  /** Correct it by telling your Sylo in Chat, the line over the composer. */
  onCorrectInChat: () => void;
  /** A sensitive line you chose to see on this visit. */
  shown: boolean;
  onShow: () => void;
  /** Open a thing in Things (an errand source, a use). */
  onThing: (id: string) => void;
  /** The line's citation number on the page (none while it's hidden). */
  cite?: number;
  /** Open the line's source itself: the conversation, the thing, the calendar item. */
  onSource: () => void;
};

export function FactRow({ fact, source, sensitive, now, open, onToggle, onForget, onCorrectInChat, shown, onShow, onThing, cite, onSource }: FactRowProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const reduced = useReducedMotion();
  const motion = useListMotion();
  const hidden = sensitive && !shown;
  const chip = sourceChip(source, now);
  // the hold filled: the words come apart, then the line goes
  const dust = useRef<DissolveHandle>(null);
  // a hold has begun: the words are snapshotted now, so the dust starts on the frame the hold fills
  const [primed, setPrimed] = useState(false);

  if (hidden) {
    return (
      <View
        style={styles.row}
        accessible
        accessibilityLabel={t`A sensitive line, hidden. ${chip}`}
        accessibilityActions={[{ name: "activate", label: t`Show it` }]}
        onAccessibilityAction={onShow}
      >
        <View style={styles.hiddenHead}>
          <SymbolView name={{ ios: "lock.fill", android: "lock", web: "lock" }} size={13} weight="semibold" tintColor={colors.text.tertiary} />
          <Text variant="body" color="secondary" style={styles.hiddenText}>
            <Trans>A sensitive line, hidden</Trans>
          </Text>
          <PressableScale
            onPress={onShow}
            haptic="select"
            pressScale="pressSmall"
            accessibilityLabel={t`Show the sensitive line`}
            hitSlop={8}
            style={[styles.show, { backgroundColor: colors.bg.sunken }]}
          >
            <Text variant="footnote" style={styles.showText}>
              <Trans>Show</Trans>
            </Text>
          </PressableScale>
        </View>
        <SourceLine source={source} now={now} />
      </View>
    );
  }

  return (
    <View style={styles.row}>
      <PressableScale
        onPress={onToggle}
        pressScale="pressLarge"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${factWords(fact.text, now)}. ${chip}`}
        accessibilityHint={open ? t`Hides where this came from` : t`Shows where this came from, to correct or forget it`}
        style={styles.head}
      >
        <Dissolve ref={dust} prepare={primed} seed={dustSeed(fact.id)} reduced={reduced} onDone={onForget}>
          <Text variant="body" selectable style={styles.text}>
            {factWords(fact.text, now)}
          </Text>
        </Dissolve>
        <SourceLine source={source} now={now} cite={cite} />
      </PressableScale>

      {/* the receipt Appears once the lines below have made room (as a section's body does) */}
      {open ? (
        <Animated.View entering={motion.enter} style={styles.receipt}>
          <Receipt source={source} now={now} onThing={onThing} onSource={onSource} />
          {fact.used?.length ? (
            <View style={styles.used}>
              {/* level with the first link's words, which sit in the middle of its row */}
              <Text variant="footnote" color="tertiary" style={[styles.usedLabel, { paddingTop: Math.max(0, (LINK_ROW - FOOT_LINE * fontScale) / 2) }]}>
                <Trans>Used for</Trans>
              </Text>
              <View style={styles.usedList}>
                {fact.used.map((u) =>
                  u.thingId ? (
                    <ReceiptLink
                      key={`${u.label}-${u.at}`}
                      label={usedLine(u, now)}
                      a11y={usedA11y(u, now)}
                      hint={t`Opens it in Tasks`}
                      onPress={() => onThing(u.thingId!)}
                    />
                  ) : (
                    <View key={`${u.label}-${u.at}`} style={styles.linkRow}>
                      <Text variant="footnote" color="secondary" style={styles.tabular}>
                        {usedLine(u, now)}
                      </Text>
                    </View>
                  ),
                )}
              </View>
            </View>
          ) : null}
          <View style={styles.actions}>
            <Small
              label={t`Correct in chat`}
              symbol={{ ios: "bubble.left", android: "chat_bubble", web: "chat_bubble" }}
              onPress={onCorrectInChat}
              hint={t`Opens Chat with this line over the message, to say what is wrong`}
            />
          </View>
          <HoldToForget
            label={t`Hold to forget`}
            action={t`Forget this line`}
            hint={t`Removes the line. You can undo it.`}
            onStart={() => setPrimed(true)}
            onConfirm={() => dust.current?.play()}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

const usedLine = (u: { label: string; at: number }, now: number) => `${u.label} · ${short(u.at, now)}`;
const usedA11y = (u: { label: string; at: number }, now: number) => {
  const label = u.label;
  const when = short(u.at, now);
  return t`Used for ${label}, ${when}`;
};

/** The source in a few words, with its mark: a speech bubble, a site's letter disc, an app, your pencil. */
function SourceLine({ source, now, cite }: { source: Source; now: number; cite?: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // one line, but every word at the largest sizes (it clipped "Calendar · Cello les…")
  const wrap = useFontScale() >= AX_TOP;
  // 16: the disc scale's inline step (a card's site line), inside the footnote's 18 pt line
  const mark =
    source.kind === "errand" && source.site ? (
      <LetterDisc domain={source.site} size={MARK} />
    ) : (
      <SymbolView
        name={glyphFor(source)}
        size={12}
        weight="semibold"
        tintColor={source.kind === "you" || source.kind === "chat" ? colors.accent.text : colors.text.tertiary}
      />
    );
  return (
    <View style={styles.source}>
      {cite ? (
        <Text variant="footnote" style={[styles.tabular, { color: colors.text.link }]}>
          {`[${cite}]`}
        </Text>
      ) : null}
      <View style={styles.sourceMark}>{mark}</View>
      <Text variant="footnote" color="tertiary" numberOfLines={wrap ? undefined : 1} style={[styles.tabular, styles.sourceText]}>
        {sourceChip(source, now)}
      </Text>
    </View>
  );
}

/** A source's mark; the site's letter disc is the slot's width. */
const MARK = 16;

const GLYPH: Record<Source["kind"], { ios: string; android: string; web: string }> = {
  chat: { ios: "bubble.left.fill", android: "chat_bubble", web: "chat_bubble" },
  errand: { ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" },
  app: { ios: "calendar", android: "calendar_today", web: "calendar_today" },
  you: { ios: "pencil", android: "edit", web: "edit" },
};
/** An import wears Memory's import glyph (Mepedia → Import), never the calendar's. */
const IMPORT_GLYPH = { ios: "square.and.arrow.down", android: "download", web: "download" };

function glyphFor(source: Source): SymbolViewProps["name"] {
  return (isImport(source) ? IMPORT_GLYPH : GLYPH[source.kind]) as SymbolViewProps["name"];
}

/** The receipt itself: your words, what Sylo read where, the app, or your edit; each opens its source. */
function Receipt({ source, now, onThing, onSource }: { source: Source; now: number; onThing: (id: string) => void; onSource: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const open = (label: string) => <ReceiptLink label={label} onPress={onSource} />;
  const when = date(source.at, now);
  const shortWhen = short(source.at, now);
  const site = source.kind === "errand" ? (source.site ?? "") : "";
  // the task is a step label, lowercased to run on after the colon
  const task = source.kind === "errand" ? lower(source.task) : "";
  const thing = source.kind === "errand" ? (source.thing ?? source.task) : "";
  const app = source.kind === "app" ? source.app : "";
  const item = source.kind === "app" ? source.item : "";
  const was = source.kind === "you" && source.was ? factWords(source.was, now) : "";
  switch (source.kind) {
    case "chat": {
      const quote = factWords(source.quote, now);
      const mark = factWords(source.mark, now);
      const at = quote.indexOf(mark);
      const before = at >= 0 ? quote.slice(0, at) : quote;
      const marked = at >= 0 ? mark : "";
      const after = at >= 0 ? quote.slice(at + mark.length) : "";
      return (
        <View style={[styles.quote, { backgroundColor: colors.bg.sunken }]}>
          {/* the words are one element; the link stays its own, so VoiceOver can reach it */}
          <View style={styles.quoteWords} accessible accessibilityLabel={t`You said in Chat, ${when}: ${quote}`}>
            <Text variant="callout" selectable>
              {"“"}
              {before}
              {marked ? (
                <Text variant="callout" style={{ backgroundColor: colors.accent.subtle, color: colors.text.primary }}>
                  {marked}
                </Text>
              ) : null}
              {after}
              {"”"}
            </Text>
            <Text variant="footnote" color="tertiary" style={styles.tabular}>
              {t`You, in Chat · ${when}`}
            </Text>
          </View>
          {open(t`Open the conversation`)}
        </View>
      );
    }
    case "errand":
      return (
        <View style={styles.read}>
          <Text variant="callout" color="secondary">
            {source.site ? t`I read this on ${site}: ${task}.` : t`I learned this while working on “${thing}”: ${task}.`}
          </Text>
          <Text variant="footnote" color="tertiary" style={styles.tabular}>
            {`${short(source.at, now)}${source.site ? ` · ${source.site}` : ""}`}
          </Text>
          {source.thingId ? <ReceiptLink label={t`See it in Tasks`} onPress={() => onThing(source.thingId!)} /> : null}
        </View>
      );
    case "app":
      // an import has nothing to open (the phone never connects to the other assistant): its source page lists the rest of it
      return isImport(source) ? (
        <View style={styles.read}>
          <Text variant="callout" color="secondary">
            {t`You brought this in from ${app}, ${when}.`}
          </Text>
          {open(t`See the whole import`)}
        </View>
      ) : (
        <View style={styles.read}>
          <Text variant="callout" color="secondary">
            {t`From your ${app}: ${item}.`}
          </Text>
          {open(t`Open it from your ${app}`)}
        </View>
      );
    case "you":
      return (
        <View style={[styles.quote, { backgroundColor: colors.bg.sunken }]}>
          <Text variant="callout" color="secondary">
            {source.was ? t`You corrected this ${shortWhen}. It said: “${was}”` : t`You added this yourself, ${when}.`}
          </Text>
          {open(t`Open the source`)}
        </View>
      );
  }
}

/**
 * A link in a receipt: footnote words in the link colour on a 32 pt row, 44 pt to hit with its slop
 * (a bare Pressable gave a 30 pt target and no press at all), pressed like every other control.
 */
function ReceiptLink({ label, onPress, a11y, hint }: { label: string; onPress: () => void; a11y?: string; hint?: string }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="link"
      accessibilityLabel={a11y ?? label}
      accessibilityHint={hint}
      hitSlop={LINK_SLOP}
      containerStyle={styles.linkHit}
      style={styles.linkRow}
    >
      <Text variant="footnote" style={[styles.tabular, { color: colors.text.link }]}>
        {`${label} ›`}
      </Text>
    </PressableScale>
  );
}

/** "Checked her renewal" → "checked her renewal" (a step's label, mid-sentence). */
function lower(task: string): string {
  return task.charAt(0).toLowerCase() + task.slice(1);
}

function Small({
  label,
  onPress,
  symbol,
  hint,
}: {
  label: string;
  onPress: () => void;
  symbol?: { ios: string; android: string; web: string };
  hint?: string;
}) {
  const { colors } = useTheme();
  const ink = colors.text.primary;
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityLabel={label}
      accessibilityHint={hint}
      hitSlop={CHIP_SLOP}
      style={[styles.small, { backgroundColor: colors.bg.sunken }]}
    >
      {symbol ? <SymbolView name={symbol as SymbolViewProps["name"]} size={13} weight="semibold" tintColor={ink} /> : null}
      <Text variant="subheadline.strong" style={{ color: ink }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/**
 * Targets. A chip is 34 pt: 5 above and below make 44, and 4 at each side meet in the 8 pt gap
 * between two chips, never overlap. A receipt link is a 32 pt row (+6 = 44); FOOT_LINE is the
 * footnote's 18 pt line, which grows with the text.
 */
const CHIP_SLOP = { top: 5, bottom: 5, left: 4, right: 4 };
const LINK_ROW = 32;
const LINK_SLOP = { top: 6, bottom: 6, left: 8, right: 8 };
const FOOT_LINE = 18;

const styles = StyleSheet.create({
  row: { paddingVertical: 12 },
  head: { gap: 4 },
  text: { flexShrink: 1 },
  source: { flexDirection: "row", alignItems: "center", gap: 6 },
  sourceText: { flexShrink: 1 },
  sourceMark: { width: MARK, alignItems: "center" },
  hiddenHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  hiddenText: { flex: 1, fontStyle: "italic" },
  show: { minHeight: 28, paddingHorizontal: 12, borderRadius: radius.full, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  showText: { fontWeight: "600" },
  receipt: { marginTop: 12, gap: 12 },
  // a soft tinted block, never a bar down its edge (owner: no side markers)
  quote: { paddingVertical: 8, paddingHorizontal: 12, gap: 2, borderRadius: radius.tag, borderCurve: "continuous" },
  quoteWords: { gap: 6 },
  read: { gap: 4 },
  // the link hugs its words, so a press scales them in place
  linkHit: { alignSelf: "flex-start" },
  linkRow: { minHeight: LINK_ROW, justifyContent: "center" },
  used: { flexDirection: "row", gap: 10 },
  usedLabel: { width: 58 },
  usedList: { flex: 1 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  small: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 34, paddingHorizontal: 14, borderRadius: radius.full, borderCurve: "continuous" },
  tabular: { fontVariant: ["tabular-nums"] },
});
