/**
 * An older message, read in place (client protocol, rules 387 to 395): the messages around it as bubbles, the one opened marked and scrolled to,
 * over the chat, with a way back. A phone draws it as a sheet from the bottom, a desktop as a panel in the middle. Read-only, and held nowhere:
 * closing it lets the page go. The plain states (opening, offline, gone, can't be opened here, busy) say so in a line, with Try again where
 * asking again could help.
 */

import { t } from "@lingui/core/macro";
import { type AroundMessage, literalText } from "@sylo/protocol/client/frames";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef } from "react";
import { ActivityIndicator, BackHandler, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, SlideInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { duration, layout, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { StreamingText } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useBarScroll } from "@/nav/under-bar";
import { useAgentName } from "@/presence";
import { Button, ModalBackdrop, PressableScale, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { MarkedWords, MarkFill } from "./OpenMessageMark";
import { hasQuote } from "./open-message-find";
import { canRetry, type PageState, pageWords, stateWords } from "./open-message-page";
import type { MessageTarget } from "./open-message-store";
import { plainText, splitReply, spokenText } from "./reply";
import { gapOfRun } from "./row-gap";
import { stampLabel, stampsBefore } from "./stamps";
import { hasUiBlock, messageParts } from "./ui/blocks";

const SHEET_TOP = 24; // pt of the chat left showing above a phone's sheet
const WIDE = 720; // pt: from here a panel in the middle, not a sheet
const PANEL_W = 560;
const HEADER_H = 56;
const AIM_ABOVE = 96; // pt of the messages before the opened one that stay in view above it

export function OpenMessagePage({
  state,
  target,
  bottomInset,
  onClose,
  onBack = onClose,
  onRetry,
}: {
  state: PageState;
  target: MessageTarget;
  /** What the sheet's last line keeps clear of at the bottom: the tab bar floating over it, or the home indicator. */
  bottomInset: number;
  onClose: () => void;
  /** Android's Back: the close by default; Chat sends it on to the screen the message was opened from. */
  onBack?: () => void;
  onRetry?: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const wide = width >= WIDE;
  const opened = state.kind === "page" ? state.messages.find((m) => m.seq === target.seq) : undefined;

  // Escape on the web closes this page alone (@/ui/escape); Back on Android
  useEscape(true, onClose);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => back.remove();
  }, [onBack]);

  const words = stateWords(state);
  const panel = wide
    ? {
        width: Math.min(PANEL_W, width - 48),
        height: Math.min(760, height - 96),
        alignSelf: "center" as const,
        marginTop: Math.max(24, (height - Math.min(760, height - 96)) / 2),
      }
    : { alignSelf: "stretch" as const, flex: 1, marginTop: insets.top + SHEET_TOP };
  return (
    <View style={styles.layer} accessibilityViewIsModal>
      <Animated.View entering={reduced ? undefined : FadeIn.duration(ms(duration.quick))} style={StyleSheet.absoluteFill}>
        <ModalBackdrop onPress={onClose} />
      </Animated.View>
      <Animated.View
        entering={reduced ? undefined : wide ? FadeIn.duration(ms(duration.quick)) : SlideInDown.duration(ms(duration.medium))}
        style={[
          styles.panel,
          { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle },
          wide ? styles.panelWide : { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
          panel,
        ]}
      >
        <View style={[styles.header, { borderBottomColor: colors.separator }]}>
          <PressableScale
            onPress={onClose}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={pageWords().back}
            style={styles.back}
            hitSlop={8}
          >
            <SymbolView name={{ ios: "chevron.left", android: "arrow_back", web: "arrow_back" }} size={15} weight="semibold" tintColor={colors.accent.text} />
            <Text variant="subheadline.strong" color="accent">
              {pageWords().back}
            </Text>
          </PressableScale>
          {opened ? (
            <Text variant="footnote" color="tertiary" numberOfLines={1} style={styles.when}>
              {stampLabel(opened.at, Date.now())}
            </Text>
          ) : null}
        </View>
        {state.kind === "page" ? (
          <Messages messages={state.messages} seq={target.seq} quote={target.quote} found={state.found} bottomInset={wide ? 0 : bottomInset} />
        ) : (
          <View style={styles.state} accessibilityLiveRegion="polite">
            {state.kind === "loading" ? <ActivityIndicator color={colors.text.tertiary} accessibilityLabel={words ?? undefined} /> : null}
            {state.kind !== "loading" && words ? (
              <Text variant="body" color="secondary" style={styles.stateWords}>
                {words}
              </Text>
            ) : null}
            {canRetry(state) && onRetry ? <Button label={pageWords().retry} variant="secondary" block={false} onPress={onRetry} /> : null}
          </View>
        )}
      </Animated.View>
    </View>
  );
}

function Messages({
  messages,
  seq,
  quote,
  found,
  bottomInset,
}: {
  messages: readonly AroundMessage[];
  seq: number;
  quote: string | undefined;
  found: boolean;
  bottomInset: number;
}) {
  const { colors } = useTheme();
  const name = useAgentName();
  const scroll = useRef<ScrollView>(null);
  // these messages scroll under the tab bar floating over the sheet: the bar blurs them while they do (nav/under-bar.ts)
  const barScroll = useBarScroll();
  return (
    <ScrollView ref={scroll} contentContainerStyle={[styles.messages, { paddingBottom: 32 + bottomInset }]} showsVerticalScrollIndicator={false} {...barScroll}>
      {!found ? (
        <Text variant="footnote" color="tertiary" style={styles.notYet}>
          {pageWords().notYet}
        </Text>
      ) : null}
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const mine = m.from === "person";
        const stamp = stampsBefore(prev?.at, m.at);
        const gap = prev ? gapOfRun(prev.from === m.from && !stamp) : 0; // as the chat spaces its rows: 4 inside one speaker's run, 16 at a break (./row-gap)
        // a literal line (rule 982) is drawn as its characters are, as the person's own words are
        const literal = mine ? undefined : literalText(m.text);
        const body = mine ? splitReply(m.text).body : (literal ?? sylosWords(m.text));
        const target = m.seq === seq && found;
        const marked = target && hasQuote(body, quote);
        const nextSame = messages[i + 1]?.from === m.from;
        return (
          <View
            key={m.seq}
            style={{ marginTop: stamp && prev ? Math.max(gap, 20) : gap }}
            onLayout={target ? (e) => scroll.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - AIM_ABOVE), animated: false }) : undefined}
          >
            {stamp ? (
              <Text variant="footnote" color="tertiary" style={styles.stamp}>
                {stampLabel(m.at, Date.now())}
              </Text>
            ) : null}
            <View
              style={mine ? styles.mine : styles.theirs}
              accessible
              accessibilityLabel={`${mine ? t`You` : name}: ${literal ?? spokenText(body)}`}
              accessibilityState={{ selected: target }}
            >
              <View
                style={[
                  styles.bubble,
                  mine ? { backgroundColor: colors.bubble.meBg } : { backgroundColor: colors.bubble.themBg },
                  nextSame ? styles.joined : null,
                  mine ? styles.bubbleMine : styles.bubbleTheirs,
                ]}
              >
                {target ? <MarkFill side={mine ? "you" : "sylo"} pointed={!nextSame} /> : null}
                {mine || marked || literal !== undefined ? (
                  <Text variant="body" style={{ color: mine ? colors.bubble.meText : colors.text.primary }}>
                    {marked && quote ? <MarkedWords words={body} quote={quote} side={mine ? "you" : "sylo"} /> : body}
                  </Text>
                ) : (
                  <StreamingText text={body} streaming={false} veil={colors.bubble.themBg} variant="body" selectable={false} />
                )}
              </View>
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}

/** Your Sylo's words as the page draws them: its Markdown, without the blocks it laid out. */
function sylosWords(text: string): string {
  if (!hasUiBlock(text)) return text;
  const words = messageParts(text, false)
    .flatMap((part) => (part.kind === "text" ? [part.text] : []))
    .join("\n\n");
  return words || plainText(text);
}

const styles = StyleSheet.create({
  layer: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 50 },
  panel: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: 20, borderTopRightRadius: 20, borderCurve: "continuous" },
  panelWide: { borderRadius: 20, shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 32, shadowOffset: { width: 0, height: 12 } },
  header: {
    height: HEADER_H,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { minHeight: layout.hit, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8 },
  when: { flexShrink: 1, marginStart: 12 },
  messages: { paddingHorizontal: 16, paddingTop: 16 },
  stamp: { textAlign: "center", marginBottom: 8 },
  notYet: { textAlign: "center", marginBottom: 12 },
  mine: { alignSelf: "flex-end", maxWidth: "84%" },
  theirs: { alignSelf: "flex-start", maxWidth: "88%" },
  bubble: { paddingHorizontal: 14, paddingVertical: (40 - typeScale.body.lineHeight) / 2, borderRadius: radius.bubble, borderCurve: "continuous" },
  bubbleMine: { borderBottomEndRadius: radius.tag },
  bubbleTheirs: { borderBottomStartRadius: radius.tag },
  joined: { borderBottomEndRadius: radius.bubble, borderBottomStartRadius: radius.bubble },
  state: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 32 },
  stateWords: { textAlign: "center" },
});
