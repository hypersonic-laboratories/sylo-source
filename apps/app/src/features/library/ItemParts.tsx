/**
 * An item's page, in parts the phone's page and the wide web's preview pane share:
 *
 *   ItemActions    Share · Save to Files (the web: Download) · Open (a link): each does what it says,
 *                  on this platform, or isn't there (files.ts says what each platform can do)
 *   ItemSource     where it came from: the errand (its thing in Things opens, with the step that
 *                  made or found it) or the chat (your words in your bubble, and Sylo's reply, as the
 *                  conversation had them); a photo also opens the Mepedia page that keeps it
 *   PodFacts       the file in your pod: its name, what it is, its size, where it lives, when it came
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { openSystem } from "@/core/links/open-url";
import { haptic, layout, radius, typeScale, useTheme, type ViewStyleProp } from "@/design";
import { useFirstLine } from "@/features/chat/cards/parts";
import { useChat } from "@/features/chat/store";
import { useMepedia } from "@/features/mepedia/store";
import { derive } from "@/features/things/derive";
import { useThings } from "@/features/things/store";
import { ThingMark } from "@/features/things/ThingMark";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, LetterDisc, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { whereWords } from "./drive-nav";
import { canSave, canShare, savedLine, saveLabel, saveToFiles, shareItem } from "./files";
import { useDriveTree } from "./store";
import type { LibraryItem } from "./types";
import { added, dayAtTime, kindWord, labelled, pagesWord, size } from "./words";

/** Sylo's reply with its **bold** kept (the chat's own emphasis), nothing else of markdown. */
export function Emphasis({ text, variant = "body.long" }: { text: string; variant?: "body.long" | "body" | "subheadline" }) {
  const parts = text.split("**");
  return (
    <Text variant={variant} selectable lineBreakStrategyIOS="push-out">
      {parts.map((p, i) =>
        i % 2 ? (
          <Text key={i} variant={variant} style={styles.bold}>
            {p}
          </Text>
        ) : (
          p
        ),
      )}
    </Text>
  );
}

// ───────────────────────────────────────── actions

export function ItemActions({
  item,
  onNote,
  style,
  before,
  compact = false,
}: {
  item: LibraryItem;
  onNote: (line: string) => void;
  style?: ViewStyleProp;
  before?: ReactNode;
  compact?: boolean;
}) {
  useLanguageUpdates();
  const [busy, setBusy] = useState<"share" | "save" | null>(null);
  const { scheme } = useTheme();
  const fontScale = useFontScale();
  // at accessibility sizes the actions stack, each the column's width, so their labels set at one
  // size (side by side, a wrapping label grew one face and not the other)
  const stack = !compact && fontScale >= 1.6;
  const share = canShare(item);
  const save = canSave(item);
  const domain = item.kind === "link" ? item.link.domain : "";
  const run = async (what: "share" | "save") => {
    if (busy) return;
    setBusy(what);
    if (what === "share") {
      const r = await shareItem(item, scheme);
      if (r === "failed") onNote(t`Couldn’t share it. Try again.`);
    } else {
      const r = await saveToFiles(item, scheme);
      const line = savedLine(r);
      if (r.kind === "saved") haptic("success");
      if (line) onNote(line);
    }
    setBusy(null);
  };
  return (
    <View style={[styles.actions, stack && styles.actionsStacked, style]}>
      {before}
      {item.kind === "link" ? (
        <Button
          label={t`Open ${domain}`}
          block={stack}
          haptic="select"
          onPress={() => void openSystem(item.link.url)}
          accessibilityHint={t`Opens the page in your browser`}
        />
      ) : null}
      {share && compact ? (
        <IconAction
          ios="square.and.arrow.up"
          web="ios_share"
          label={t`Share`}
          busy={busy === "share"}
          onPress={() => run("share")}
          hint={t`Opens the share sheet with it`}
        />
      ) : null}
      {save && compact ? (
        <IconAction
          ios="arrow.down.to.line"
          web="download"
          label={saveLabel()}
          busy={busy === "save"}
          onPress={() => run("save")}
          hint={Platform.OS === "web" ? t`Saves the file to your computer` : t`Choose a folder in Files to save it in`}
        />
      ) : null}
      {share && !compact ? (
        <Button
          label={t`Share`}
          variant="secondary"
          block={stack}
          haptic={null}
          loading={busy === "share"}
          onPress={() => run("share")}
          accessibilityHint={t`Opens the share sheet with it`}
        />
      ) : null}
      {save && !compact ? (
        <Button
          label={saveLabel()}
          variant="secondary"
          block={stack}
          haptic={null}
          loading={busy === "save"}
          onPress={() => run("save")}
          accessibilityHint={Platform.OS === "web" ? t`Saves the file to your computer` : t`Choose a folder in Files to save it in`}
        />
      ) : null}
    </View>
  );
}

/**
 * An action as a round icon (the wide web's pane, where three pills don't fit its column): a plain
 * sunken circle (content, never glass), its name said aloud and shown under it on hover.
 */
function IconAction({ ios, web, label, hint, busy, onPress }: { ios: string; web: string; label: string; hint: string; busy: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const [hover, setHover] = useState(false);
  return (
    <View>
      <PressableScale
        onPress={onPress}
        onHoverIn={() => setHover(true)}
        onHoverOut={() => setHover(false)}
        disabled={busy}
        pressScale="pressSmall"
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityState={{ busy }}
        style={[styles.icon, { backgroundColor: colors.bg.sunken, opacity: busy ? 0.5 : 1 }]}
      >
        <SymbolView name={{ ios: ios as never, android: web as never, web: web as never }} size={19} weight="medium" tintColor={colors.text.primary} />
      </PressableScale>
      {hover ? (
        <View pointerEvents="none" style={[styles.tip, { backgroundColor: colors.bg.inverse }]} aria-hidden>
          <Text variant="caption.strong" maxFontSizeMultiplier={1.2} style={{ color: colors.text.inverse }} numberOfLines={1}>
            {label}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

// ───────────────────────────────────────── where it came from

export function ItemSource({ item, now, compact = false }: { item: LibraryItem; now: number; compact?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const s = item.source;
  const thing = useThings((st) => (s.kind === "errand" ? st.things.find((t) => t.id === s.thingId) : undefined));
  const page = useMepedia((st) => (item.kind === "photo" && item.photo.page ? st.pages.find((p) => p.id === item.photo.page) : undefined));
  const markTop = useFirstLine(typeScale.headline.lineHeight, 20);
  if (s.kind === "stored") {
    return (
      <View style={styles.source}>
        <Text variant="headline">{s.line}</Text>
        <Text variant="footnote" color="secondary" style={styles.tabular}>
          {added(s.at, now)}
        </Text>
        {s.site ? (
          <View style={styles.site}>
            <LetterDisc domain={s.site} size={16} />
            <Text variant="footnote" color="tertiary">
              {s.site}
            </Text>
          </View>
        ) : null}
      </View>
    );
  }
  if (s.kind === "errand") {
    const title = thing?.title ?? s.errand;
    const body = (
      <>
        <View style={{ marginTop: markTop }}>
          {thing ? (
            <ThingMark state={thing.state} dial={derive(thing, now).dial} size={20} />
          ) : (
            <SymbolView name={{ ios: "checklist", android: "checklist", web: "checklist" }} size={18} tintColor={colors.text.secondary} />
          )}
        </View>
        <View style={styles.sourceWords}>
          <Text variant="headline" style={thing ? { color: colors.text.link } : null}>
            {title}
          </Text>
          <Text variant="footnote" color="secondary" style={styles.tabular}>
            {[s.step, added(s.at, now)].filter(Boolean).join(" · ")}
          </Text>
          {s.site ? (
            <View style={styles.site}>
              <LetterDisc domain={s.site} size={16} />
              <Text variant="footnote" color="tertiary">
                {s.site}
              </Text>
            </View>
          ) : null}
        </View>
        {thing ? (
          <SymbolView
            name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
            size={13}
            weight="semibold"
            tintColor={colors.text.tertiary}
            style={{ marginTop: markTop + 3 }}
          />
        ) : null}
      </>
    );
    return (
      <View style={styles.source}>
        <Text variant="footnote" color="secondary">
          {item.by === "you" ? t`You kept it from an errand` : t`From an errand`}
        </Text>
        {thing ? (
          <PressableScale
            onPress={() => router.push(`/things/${thing.id}` as Href)}
            accessibilityRole="link"
            accessibilityLabel={t`${title}, in Tasks`}
            accessibilityHint={t`Opens the errand in Tasks`}
            style={[styles.errand, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
          >
            {body}
          </PressableScale>
        ) : (
          <View style={[styles.errand, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>{body}</View>
        )}
      </View>
    );
  }
  // a chat: your words, on your side in your blue, and Sylo's reply in prose, as Chat shows them
  return <ChatSource item={item} source={s} now={now} compact={compact} page={page} name={name} />;
}

/** The conversation an item came from; when its turn is still in your chat, a way back to it. */
function ChatSource({
  item,
  source: s,
  now,
  compact,
  page,
  name,
}: {
  item: LibraryItem;
  source: Extract<LibraryItem["source"], { kind: "chat" }>;
  now: number;
  compact: boolean;
  page?: { id: string; name: string };
  name: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const origin = item.by === "you" ? (item.kind === "photo" ? t`You sent it in Chat` : t`You kept it from Chat`) : t`From Chat`;
  const quote = s.quote;
  const pageName = page?.name ?? "";
  const inChat = useChat((st) => !!s.turnId && st.items.some((it) => it.id === s.turnId));
  return (
    <View style={styles.source}>
      <Text variant="footnote" color="secondary" style={styles.tabular}>
        {`${origin} · ${added(s.at, now)}`}
      </Text>
      <View style={styles.thread}>
        <View style={styles.userRow}>
          <View
            accessible
            accessibilityLabel={t`You: ${quote}`}
            style={[styles.bubble, { backgroundColor: colors.bubble.meBg }, compact && styles.bubbleCompact]}
          >
            <Text variant={compact ? "subheadline" : "body"} selectable style={{ color: colors.bubble.meText }}>
              {s.quote}
            </Text>
          </View>
        </View>
        {s.reply ? (
          <View style={styles.reply} accessible accessibilityLabel={labelled(name, s.reply.replace(/\*\*/g, ""))}>
            <Text variant="footnote" color="secondary" style={styles.replyName}>
              {name}
            </Text>
            <Emphasis text={s.reply} variant={compact ? "subheadline" : "body.long"} />
          </View>
        ) : null}
      </View>
      {inChat ? (
        <PressableScale
          onPress={() => router.navigate("/chat")}
          accessibilityRole="link"
          accessibilityLabel={t`Show it in Chat`}
          accessibilityHint={t`Opens the conversation it came from`}
          style={styles.pageLink}
        >
          <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
            <Trans>Show it in Chat</Trans>
          </Text>
          <SymbolView
            name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
            size={12}
            weight="semibold"
            tintColor={colors.text.link}
          />
        </PressableScale>
      ) : null}
      {page ? (
        <PressableScale
          onPress={() => router.push(`/mepedia/${page.id}` as Href)}
          accessibilityRole="link"
          accessibilityLabel={t`Kept on ${pageName}’s page in Mepedia`}
          accessibilityHint={t`Opens the page`}
          style={styles.pageLink}
        >
          <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
            {t`Kept on ${pageName}’s page in Mepedia`}
          </Text>
          <SymbolView
            name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
            size={12}
            weight="semibold"
            tintColor={colors.text.link}
          />
        </PressableScale>
      ) : null}
    </View>
  );
}

// ───────────────────────────────────────── the file, in your pod

export function PodFacts({ item, now }: { item: LibraryItem; now: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const stacked = useFontScale() > 1.6;
  const addedAt = dayAtTime(item.addedAt, now);
  const tree = useDriveTree();
  const rows: [string, string][] =
    item.kind === "link"
      ? [
          [t`What`, t`A link`],
          [t`Address`, item.link.url],
          [t`Added`, addedAt],
        ]
      : [
          [t`Name`, item.file.name],
          [t`What`, [kindWord(item), pagesWord(item)].filter(Boolean).join(", ")],
          [t`Size`, size(item.file.bytes)],
          [t`Where`, item.remote?.app !== undefined ? item.file.path : whereWords(tree, item)],
          ...(item.file.waiting ? [[t`Status`, t`Waiting to be stored`] as [string, string]] : []),
          [t`Added`, addedAt],
        ];
  return (
    <View style={[styles.facts, { borderColor: colors.separator }]}>
      {rows.map(([label, value], i) => (
        <View
          key={label}
          style={[styles.fact, stacked && styles.factStacked, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator } : null]}
          accessible
          accessibilityLabel={labelled(label, value)}
        >
          <Text variant="footnote" color="tertiary" style={stacked ? null : styles.factLabel}>
            {label}
          </Text>
          <Text variant="subheadline" selectable style={[styles.factValue, styles.tabular]}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  actionsStacked: { flexDirection: "column", alignItems: "stretch" },
  icon: { width: layout.control, height: layout.control, borderRadius: layout.control / 2, alignItems: "center", justifyContent: "center" },
  tip: { position: "absolute", top: layout.control + 6, alignSelf: "center", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, zIndex: 5 },
  source: { gap: 10 },
  errand: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    borderCurve: "continuous",
    minHeight: layout.hit,
  },
  sourceWords: { flex: 1, minWidth: 0, gap: 2 },
  site: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  thread: { gap: 14, marginTop: 4 },
  userRow: { alignItems: "flex-end" },
  bubble: {
    maxWidth: "84%",
    paddingHorizontal: 14,
    paddingVertical: (40 - typeScale.body.lineHeight) / 2,
    borderRadius: radius.bubble,
    borderBottomEndRadius: radius.tag,
    borderCurve: "continuous",
  },
  bubbleCompact: { maxWidth: "92%", paddingHorizontal: 12, paddingVertical: 8 },
  reply: { gap: 4 },
  replyName: { fontWeight: "600" },
  pageLink: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: layout.hit },
  facts: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  fact: { flexDirection: "row", alignItems: "baseline", gap: 12, paddingVertical: 10 },
  factStacked: { flexDirection: "column", alignItems: "stretch", gap: 2 },
  factLabel: { width: 64 },
  factValue: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
});
