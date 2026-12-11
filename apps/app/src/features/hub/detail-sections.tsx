/**
 * The sections of an item's page: Try asking as a sideways row of cards, an app's screens and a soul's sample chat, the Safety card (everything it can reach and
 * never does, shown at once), What's inside (a sentence or two and the link out to the source, never its code) and Information. Each reuses the app's own parts:
 * Settings' Group and Row, Button, the chat's `YourWords` and bubble colours.
 */
import type { HubStatus } from "@sylo/protocol/client/apps";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Image, ScrollView, StyleSheet, View } from "react-native";

import { useAppsRecord } from "@/apps/record";
import { openSystem } from "@/core/links/open-url";
import { tapToCopyWord } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { useTheme } from "@/design";
import { LocalLightbox } from "@/features/chat/attachments/Lightbox";
import { YourWords } from "@/features/chat/YourWords";
import { Group, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, PressableScale, SwapWords, Text } from "@/ui";
import { canEdit, editThis } from "./ask";
import { CardRow } from "./card-row";
import type { AppPageEntry, HubEntry, IsolateParts, SoulEntry } from "./catalogue";
import { compareVersions } from "./code-diff";
import { Hair, More } from "./detail-parts";
import { toChat } from "./frame";
import { ArrowUp, OutIcon } from "./icons";
import { insideLines } from "./inside";
import { linkBlock } from "./link-hit";
import { T, TYPE } from "./look";
import { seeReport } from "./report";
import { exchangesOf, type HashRow, infoOf, sourceHost } from "./safety";
import { installedSource, reportLink, sourceLink } from "./source";
import { HUB_LINES } from "./words";

// ───────────────────────────────────────────── Try asking, and a soul's examples

/** One example message as your own bubble and an "Ask this" button: it starts a chat with those words. */
function AskCard({ ask }: { ask: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={() => toChat(ask)}
      accessibilityRole="button"
      accessibilityLabel={HUB_LINES.verbColonTitle(HUB_LINES.askThis, ask)}
      testID="hub-ask"
      style={styles.fill}
      containerStyle={styles.fill}
    >
      <View style={[styles.askFace, { backgroundColor: colors.bg.surface, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` } as object]}>
        <View style={[styles.askBubble, { backgroundColor: colors.bubble.meBg }]}>
          <T kind="sub" style={{ color: colors.bubble.meText }}>
            {ask}
          </T>
        </View>
        <View style={styles.askAct}>
          <View style={[styles.askGo, { backgroundColor: colors.accent.subtle }]}>
            <ArrowUp size={12} color={colors.accent.text} />
          </View>
          <T kind="foot" tone="link" style={{ fontWeight: "500" }}>
            {HUB_LINES.askThis}
          </T>
        </View>
      </View>
    </PressableScale>
  );
}

/** "Try asking": the questions, whole, as a row of cards (three fill a wide row; a phone's next card peeks). */
export function AskCards({ asks, wide, pad }: { asks: readonly string[]; wide: boolean; pad: number }) {
  return <CardRow count={asks.length} render={(at) => <AskCard ask={asks[at] ?? ""} />} wide={wide} pad={pad} perView={3} phoneWidth={264} testID="hub-asks" />;
}

/** One example exchange of a soul: the person's words as their own bubble, the soul's as Sylo's, on one card. */
function ExchangeCard({ lines }: { lines: readonly SoulEntry["sample"][number][] }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.exchange, { backgroundColor: colors.bg.surface, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` } as object]}
      testID="hub-exchange"
    >
      {lines.map((line, at) =>
        line.from === "person" ? (
          // lines of an exchange keep their order
          <View key={`${at}-me`} style={[styles.bubble, styles.mine, { backgroundColor: colors.bubble.meBg }]}>
            <YourWords text={line.text} />
          </View>
        ) : (
          <View key={`${at}-sylo`} style={[styles.bubble, styles.theirs, { backgroundColor: colors.bubble.themBg }]}>
            <T kind="body">{line.text}</T>
          </View>
        ),
      )}
    </View>
  );
}

/** "How it sounds": a soul's example exchanges, one card each, in the same row as Try asking's (two and a half in view on a wide page). */
export function SoulExchanges({ entry, wide, pad }: { entry: SoulEntry; wide: boolean; pad: number }) {
  const exchanges = exchangesOf(entry.sample);
  return (
    <CardRow
      count={exchanges.length}
      render={(at) => <ExchangeCard lines={exchanges[at] ?? []} />}
      wide={wide}
      pad={pad}
      perView={2.5}
      phoneWidth={288}
      testID="hub-sample"
    />
  );
}

/** An app's screens, a row you scroll sideways; one opens large in the app's own picture viewer, which swipes between them and answers the arrow keys and Escape. */
export function Screens({ pictures, pad, title }: { pictures: readonly string[]; pad: number; title: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [viewing, setViewing] = useState<string | undefined>(undefined);
  const named = pictures.map((uri, at) => ({ id: String(at), name: HUB_LINES.screenOf(title, at + 1, pictures.length), uri }));
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingHorizontal: pad }} testID="hub-shots">
        {named.map((shot) => (
          <PressableScale
            key={shot.id}
            onPress={() => setViewing(shot.id)}
            accessibilityRole="button"
            accessibilityLabel={HUB_LINES.openScreen(shot.name)}
            testID="hub-shot"
          >
            <View style={[styles.shot, { backgroundColor: colors.bg.sunken }]}>
              <Image source={{ uri: shot.uri }} style={styles.shotImage} resizeMode="cover" accessibilityIgnoresInvertColors />
              <View
                pointerEvents="none"
                style={[StyleSheet.absoluteFill, styles.shotRim, { boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` } as object]}
              />
            </View>
          </PressableScale>
        ))}
      </ScrollView>
      {viewing === undefined ? null : <LocalLightbox pictures={named} startId={viewing} onClose={() => setViewing(undefined)} />}
    </>
  );
}

// ───────────────────────────────────────────── What's inside

/**
 * One hash, quietly: its name over its 64 digits in the mono face, selectable, and a tap copies it. The app's copy behaviour (useCopy): "Copied" joins
 * the name for 2 s once the clipboard has it (or "Tap to copy" over a refusal), crossfading in place, and is said to a screen reader.
 */
function HashLine({ row }: { row: HashRow }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { phase, copy } = useCopy();
  const said = phase === "idle" ? row.label : `${row.label} · ${phase === "copied" ? HUB_LINES.hashCopied : tapToCopyWord()}`;
  return (
    <PressableScale
      onPress={() => void copy(row.value)}
      accessibilityRole="button"
      accessibilityLabel={HUB_LINES.copyHash(row.label)}
      containerStyle={styles.hashLine}
      testID="hub-hash"
    >
      <SwapWords
        words={said}
        align="start"
        render={(words) => (
          <T kind="foot" tone="tertiary">
            {words}
          </T>
        )}
      />
      <Text variant="mono.small" selectable style={{ color: colors.text.secondary }}>
        {row.value}
      </Text>
    </PressableScale>
  );
}

/** "Verified copy": one line of what it means, and the fingerprint of each file behind a quiet "Show", to check against the signed list. */
export function VerifiedCopy({ hashes }: { hashes: readonly HashRow[] }) {
  useLanguageUpdates();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 4 }} testID="hub-hashes">
      <T kind="rowTitle">{HUB_LINES.verifiedTitle}</T>
      <T kind="foot" tone="tertiary">
        {HUB_LINES.verifiedNote}
      </T>
      <View style={[styles.hashMore, linkBlock(8, TYPE.sub.lineHeight)]} pointerEvents="box-none">
        <More open={open} onPress={() => setOpen(!open)} label={HUB_LINES.showHashes} less={HUB_LINES.hideHashes} />
      </View>
      {open ? (
        <View style={styles.hashList}>
          {hashes.map((row) => (
            <HashLine key={`${row.label}-${row.value}`} row={row} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** What changed since an earlier version of a tool app, said in counts and in what its tools and permissions now ask: never its lines. */
function Changes({ entry, isolate }: { entry: AppPageEntry; isolate: IsolateParts }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const compared = useMemo(() => compareVersions(entry.version, isolate), [entry.version, isolate]);
  if (compared === undefined) return null;
  const { code, asks } = compared;
  return (
    <View style={{ gap: 6 }} testID="hub-versions">
      <T kind="rowTitle">{HUB_LINES.changesTitle(compared.since)}</T>
      <T kind="sub" tone="secondary" testID="hub-changes-code">
        {code === undefined ? HUB_LINES.changesCodeSame : HUB_LINES.linesChanged(code.added, code.removed)}
      </T>
      <View style={{ gap: 6 }} testID="hub-changes-asks">
        {asks.length === 0 ? (
          <T kind="sub" tone="secondary">
            {HUB_LINES.changesAskSame}
          </T>
        ) : (
          asks.map((change) => (
            <View key={change.text} style={styles.change}>
              <T kind="sub" style={change.care === true ? { color: colors.status.warningText, fontWeight: "600" } : undefined}>
                {change.text}
              </T>
              {change.note === undefined ? null : (
                <T kind="foot" tone="tertiary">
                  {change.note}
                </T>
              )}
            </View>
          ))
        )}
      </View>
    </View>
  );
}

/** What's inside: a sentence or two of what the item is made of and where to read every line of it (never the lines), what changed since its last version, and its verified copy. */
export function InsideCard({ entry, hashes }: { entry: HubEntry; hashes: readonly HashRow[] }) {
  return (
    <View style={{ gap: 16 }} testID="hub-inside">
      <View style={{ gap: 8 }}>
        {insideLines(entry).map((line) => (
          <T key={line} kind="body" style={{ lineHeight: 21 }}>
            {line}
          </T>
        ))}
      </View>
      <View style={styles.toolbarEnd}>
        <InsideButtons entry={entry} />
      </View>
      {entry.kind === "app" && entry.isolate !== undefined && entry.isolate.past.length > 0 ? (
        <>
          <Hair />
          <Changes entry={entry} isolate={entry.isolate} />
        </>
      ) : null}
      {hashes.length === 0 ? null : (
        <>
          <Hair />
          <VerifiedCopy hashes={hashes} />
        </>
      )}
    </View>
  );
}

/** Where "See full source" goes: the item's address where that opens for a person (./source.ts), else the Hub's own page of every line it is made of. */
export const seeSource = (entry: HubEntry, hub: HubStatus | undefined): void => {
  const href = sourceLink(installedSource(entry, hub));
  if (href !== undefined) void openSystem(href);
  else router.push({ pathname: "/hub/source", params: { id: entry.id } });
};

/** "See full source": a soft capsule with the external-link mark where it leaves the app. Every item has one: its source is signed into the Hub, so it never answers "not found". */
export function SourceButton({ entry, compact }: { entry: HubEntry; compact: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { hub } = useAppsRecord();
  const outside = sourceLink(entry.source) !== undefined;
  return (
    <Button
      label={HUB_LINES.viewFullSource}
      variant="soft"
      size={compact ? "compact" : "default"}
      block={!compact}
      {...(outside ? { leading: <OutIcon size={14} color={colors.accent.text} /> } : {})}
      onPress={() => seeSource(entry, hub)}
      accessibilityHint={HUB_LINES.viewFullSourceHint}
      testID="hub-source"
    />
  );
}

/** Edit a copy: a private copy to change with your Sylo, where the Hub holds the item's source (never for an app built into Sylo). */
export function EditButton({ entry, compact }: { entry: HubEntry; compact: boolean }) {
  useLanguageUpdates();
  if (!canEdit(entry)) return null;
  return (
    <Button
      label={HUB_LINES.editCopy}
      variant="soft"
      size={compact ? "compact" : "default"}
      block={!compact}
      accessibilityLabel={HUB_LINES.verbColonTitle(HUB_LINES.editCopy, entry.title)}
      onPress={() => editThis(entry)}
      testID="hub-page-edit"
    />
  );
}

/** What's inside's two buttons, as one family of capsules: see every line, and make a copy to change. */
export function InsideButtons({ entry }: { entry: HubEntry }) {
  return (
    <>
      <SourceButton entry={entry} compact />
      <EditButton entry={entry} compact />
    </>
  );
}

// ───────────────────────────────────────────── Information

/** Made by, reviewed when, version, where it works, and the source as a link out where it opens: Settings' grouped rows. */
export function InfoGroup({ entry }: { entry: HubEntry }) {
  useLanguageUpdates();
  const href = sourceLink(entry.source);
  const { hub } = useAppsRecord();
  return (
    <Group>
      {infoOf(entry).map(([label, value]) => (
        <Row key={label} title={label} detail={value} />
      ))}
      {reportLink(entry.report) === undefined ? null : (
        <Row title={HUB_LINES.reportRow} detail={HUB_LINES.seeReport} external onPress={() => seeReport(entry)} />
      )}
      <Row
        title={HUB_LINES.sourceRow}
        detail={href === undefined ? HUB_LINES.sourceHub : sourceHost(entry.source)}
        {...(href === undefined ? { chevron: true } : { external: true })}
        onPress={() => seeSource(entry, hub)}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  // a question is shown whole: the card is as tall as its words need, and a row of them is one height
  fill: { flex: 1 },
  askFace: { flex: 1, justifyContent: "space-between", gap: 10, padding: 12, borderRadius: 20, borderCurve: "continuous" },
  askBubble: { alignSelf: "flex-end", maxWidth: "100%", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16, borderCurve: "continuous" },
  askAct: { flexDirection: "row", alignItems: "center", gap: 7 },
  askGo: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  exchange: { flex: 1, gap: 8, padding: 14, borderRadius: 20, borderCurve: "continuous" },
  bubble: { maxWidth: "88%", borderRadius: 20, borderCurve: "continuous", paddingVertical: 10, paddingHorizontal: 15 },
  mine: { alignSelf: "flex-end" },
  theirs: { alignSelf: "flex-start" },
  shot: { width: 200, height: 432, borderRadius: 20, overflow: "hidden" },
  shotImage: { width: 200, height: 432 },
  shotRim: { borderRadius: 20 },
  toolbarEnd: { flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" },
  hashLine: { paddingVertical: 8, gap: 2 },
  change: { gap: 1 },
  hashMore: { marginTop: 8 },
  hashList: { marginTop: 4 },
});
