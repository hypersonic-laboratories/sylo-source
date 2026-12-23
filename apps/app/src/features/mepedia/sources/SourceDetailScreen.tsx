/**
 * A source (/mepedia/sources/<id>): where facts came from, read whole, and what can be done with it.
 *
 *   💬  Main chat
 *       Message · Tue, 3:25 PM · 2 facts
 *   [ Open the message ]                                  the link to the source itself, first: Chat on that message (or the side chat's)
 *   What you said
 *   ┃ “my favourite beer is Guinness”                    the exact words the facts rest on
 *   Facts from this source
 *   Favourite beer: Guinness                            ›  each opens its page
 *   ( Hold to forget 2 facts )                            asks first; no put-back
 *
 * The link comes first, whatever the source is: the message or side chat in Chat, or, for the Sylo guide, a read-only preview of the articles in it.
 * Then every fact from the source. A source that was deleted says so plainly and keeps its facts.
 *
 * An import is not here: it is its Importing view (../imports/ImportLiveScreen), going and done, with where it came from, how far reading it got, the
 * pasted words, what it named most and the ways to forget it. This screen sends an import's address there.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, Redirect, router, Stack } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { announce, useTheme } from "@/design";
import { openMessage } from "@/features/chat/open-message";
import { PageNote, PROBLEM_ICON } from "@/features/settings/PageNote";
import { BLOCK_AIR, NOTE } from "@/features/settings/page-air";
import { Group, Row, SettingsPage } from "@/features/settings/parts";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, HoldToForget, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { importingHref } from "../imports/routes";
import { SHOW_FACT, sensitiveFact } from "../noted/hidden-words";
import { type FactFocus, PageNotes } from "../noted/PageNotes";
import type { MepediaSource } from "../noted/source";
import { useNotedState } from "../noted/use-noted";
import { useRevealed } from "../noted/use-revealed";
import { factWords } from "../words";
import { guideMarkdown, markdownBlocks } from "./guide-article";
import { SourceEmoji } from "./SourceEmoji";
import { Quotes } from "./SourceParts";
import type { SourcesSource } from "./source";
import { useMessageWords } from "./use-message-words";
import { useSourcesState, useThreadTitle, useWatchSources } from "./use-sources";
import {
  actWhy,
  deletedNotice,
  factsOfSource,
  forgetDone,
  forgetView,
  holdsTheirWords,
  isSetupSource,
  messageTarget,
  ofTask,
  quoteIn,
  sourceDetail,
  sourceEmojiOf,
  sourceLabel,
} from "./view";

export function SourceDetailScreen({ id, mep, sources }: { id: string; mep: MepediaSource; sources: SourcesSource }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const now = useNow();
  const threadTitle = useThreadTitle();
  useWatchSources(sources);
  const state = useSourcesState(sources);
  const noted = useNotedState(mep.noted);
  // a sensitive fact shown here is shown in its sheet too, and hides with the visit (../noted/revealed)
  const { shown, reveal } = useRevealed();
  const [toast, setToast] = useState<string | null>(null);
  // the fact a tap asked for: its sheet opens over this screen and goes nowhere (a new object is a new ask, so the same fact opens again)
  const [asking, setAsking] = useState<FactFocus | undefined>(undefined);

  const listed = state.sources.find((each) => each.source === id);
  const standing = state.standing.get(id);
  const forgot = state.forgetting?.source === id ? state.forgetting : undefined;
  const deleting = state.deleting?.source === id ? state.deleting : undefined;
  const source = listed ?? (standing?.kind === "read" ? standing.source : undefined);
  const isImport = source?.kind === "import";

  // a source the first page of the list doesn't hold is read whole; not after it was forgotten here, when it is meant to be gone
  const wantsRead = source === undefined && standing === undefined && forgot?.kind !== "done" && state.status !== "idle" && state.status !== "unavailable";
  useEffect(() => {
    if (wantsRead) sources.read(id);
  }, [wantsRead, sources, id]);

  const facts = source === undefined ? [] : factsOfSource(noted.lines, id);
  const universe = useMemo(
    () => ({ sources: state.sources, complete: !state.more && (state.status === "ready" || state.status === "stale") }),
    [state.sources, state.more, state.status],
  );
  const messageWords = useMessageWords(
    useMemo(() => (source === undefined ? [] : [source]), [source]),
    noted.lines,
    universe,
  );
  // the list of facts is read to its end, so the facts shown are all the source has
  const needsAll = source !== undefined && facts.length < source.facts && noted.more && noted.status === "ready" && noted.readingAll !== true;
  useEffect(() => {
    if (needsAll) mep.noted.does?.readAll();
  }, [needsAll, mep.noted]);

  // what the last visit left (a forgetting nobody dismissed) is let go on the way in and on the way out
  useEffect(() => {
    sources.settleForget();
    sources.settleDelete();
    return () => {
      sources.settleForget();
      sources.settleDelete();
    };
  }, [sources]);

  const said = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (forgot?.kind === "done") {
      const words = forgetDone(forgot.removed, facts.length);
      if (said.current !== words) {
        said.current = words;
        announce(words, { shownIn: "live-region" });
        setToast(words);
      }
    }
  }, [forgot, facts.length]);

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/mepedia/sources" as Href);
  };

  // an import is its Importing view, going and done
  if (isImport) return <Redirect href={importingHref(id)} />;

  if (forgot?.kind === "done") {
    return (
      // the toast beside the page, never inside its scrolling column (where it sat over Done, or off-screen under the content)
      <View style={styles.fill}>
        <SettingsPage title={t`Sources`}>
          <Stack.Screen options={{ title: t`Sources` }} />
          <Group>
            <View style={styles.block}>
              <Text variant="headline" accessibilityLiveRegion="polite" aria-live="polite">
                {forgetDone(forgot.removed, forgot.removed)}
              </Text>
              <Text variant="subheadline" color="secondary">
                <Trans>This source is gone.</Trans>
              </Text>
            </View>
          </Group>
          <Button label={t`Done`} variant="ink" haptic={null} onPress={leave} />
        </SettingsPage>
        <Toast message={toast} onDone={() => setToast(null)} bottom={24} />
      </View>
    );
  }

  if (source === undefined) {
    const missing =
      standing?.kind === "gone"
        ? { title: t`This source isn’t here anymore`, line: t`It may have been forgotten.` }
        : standing?.kind === "unread"
          ? {
              title: standing.why === "offline" ? t`Not connected` : t`Couldn’t read this source`,
              line: actWhy(standing.why === "unavailable" ? "busy" : standing.why, name),
            }
          : state.status === "unavailable"
            ? { title: t`Sources aren’t available yet`, line: "" }
            : undefined;
    return (
      <SettingsPage title={t`Source`}>
        <Stack.Screen options={{ title: t`Source` }} />
        {/* one live region through both, so the change from reading to missing is spoken */}
        <View accessibilityLiveRegion="polite">
          {missing ? (
            <PageNote live={false} icon={PROBLEM_ICON} title={missing.title} line={missing.line || undefined} action={{ label: t`Back`, onPress: leave }} />
          ) : (
            <View style={styles.reading}>
              <Text variant="headline">{t`Reading…`}</Text>
            </View>
          )}
        </View>
      </SettingsPage>
    );
  }

  const failure = forgot?.kind === "failed" ? forgot : deleting?.kind === "failed" ? deleting : undefined;
  const deleted = source.state === "deleted";
  const notice = deletedNotice(source, now);
  const target = messageTarget(source);
  // a fact a turn kept itself has no quote: the message says what it rests on, where that may be shown (./message-words)
  // (a task's conversation has none of the person's own: a fact's quote there is your Sylo's, and the words are those of the message that started it)
  const own = !holdsTheirWords(source) ? [] : [...new Set(facts.flatMap((line) => quoteIn(line, id) ?? []))];
  const spoken = messageWords.get(id);
  const quotes = own.length > 0 ? own : spoken === undefined ? [] : [spoken];
  const asked = forgetView(source);
  const changing = forgot?.kind === "working";
  const inSideChat = target?.thread !== undefined;

  return (
    <View style={styles.fill}>
      <SettingsPage title={sourceLabel(source, threadTitle)}>
        <Stack.Screen options={{ title: "" }} />
        <View style={styles.head}>
          <View style={[styles.mark, { backgroundColor: colors.bg.sunken }]}>
            <SourceEmoji emoji={sourceEmojiOf(source)} size={26} />
          </View>
          <View style={styles.headWords}>
            <Text variant="subheadline" color="secondary" style={styles.tabular}>
              {sourceDetail(source, now)}
            </Text>
          </View>
        </View>

        {/* the link to the source itself, first: the message (or the side chat's) in Chat, or what the Sylo guide says */}
        {target ? (
          <Button
            label={inSideChat ? t`Open the side chat` : t`Open the message`}
            variant="secondary"
            haptic={null}
            onPress={() => openMessage({ ...target, ...(quotes[0] === undefined ? {} : { quote: quotes[0] }) })}
            accessibilityHint={inSideChat ? t`Opens the side chat at this message` : t`Opens Chat at this message`}
          />
        ) : null}
        {!target && !deleted && (source.kind === "conversation" || source.kind === "entry") ? (
          <Button
            label={t`Open Chat`}
            variant="secondary"
            haptic={null}
            onPress={() => router.navigate("/chat" as Href)}
            accessibilityHint={t`Opens the main chat`}
          />
        ) : null}
        {source.kind === "document" && !isSetupSource(source) && !deleted ? <GuidePreview /> : null}

        {notice ? (
          <Group>
            <View style={styles.block}>
              <Text variant="body">{notice}</Text>
            </View>
          </Group>
        ) : null}

        {!deleted && quotes.length > 0 ? (
          <Group title={ofTask(source) ? t`What you asked` : t`What you said`}>
            <Quotes quotes={quotes.map((quote) => factWords(quote, now))} />
          </Group>
        ) : null}

        {facts.length > 0 ? (
          <Group title={t`Facts from this source`}>
            {facts.map((line) => {
              const hidden = line.sensitive === true && !shown.has(line.id);
              return (
                <Row
                  key={line.id}
                  title={hidden ? sensitiveFact() : factWords(line.text, now)}
                  line={line.faded === true ? t`Faded` : undefined}
                  {...(hidden
                    ? { action: { label: SHOW_FACT.label, onPress: () => reveal(line.id), hint: SHOW_FACT.hint } }
                    : { chevron: true, onPress: () => setAsking({ ids: [line.id] }), accessibilityHint: t`Opens this fact` })}
                />
              );
            })}
          </Group>
        ) : null}

        {failure ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.problem}>
            {actWhy(failure.why, name)}
          </Text>
        ) : null}

        {source.facts > 0 ? (
          <View style={styles.acts}>
            <Text variant="subheadline" color="secondary">
              {asked.lead}
            </Text>
            {asked.body.map((line) => (
              <Text key={line} variant="footnote" color="tertiary">
                {line}
              </Text>
            ))}
            <HoldToForget
              key={source.facts}
              label={asked.label}
              action={asked.action}
              hint={asked.hint}
              disabled={changing}
              onConfirm={() => sources.forget(source)}
            />
          </View>
        ) : null}
        {asking !== undefined ? <PageNotes source={mep.noted} ids={asking.ids} name={name} now={now} listed={[]} focus={asking} /> : null}
        {/* the floating Ask dock sits over the foot of the page: the last block scrolls clear of it */}
        <View style={styles.dockRoom} />
      </SettingsPage>
      <Toast message={toast} onDone={() => setToast(null)} bottom={24} />
    </View>
  );
}

/**
 * What the Sylo guide says, read only: its articles as Markdown in their own words, titles, headings and paragraphs, at the top of the page
 * (the link to this source is the source itself). It opens on the first few lines, so the facts below are on the first screen; "Read the whole
 * guide" opens the rest. Only the guide's own source has it: the facts of setting up are not an article.
 */
function GuidePreview() {
  useLanguageUpdates();
  const blocks = useMemo(() => markdownBlocks(guideMarkdown()), []);
  const [whole, setWhole] = useState(false);
  // collapsed: the title and the lead paragraph under it, cut at a few lines
  const shown = whole ? blocks : blocks.slice(0, 2);
  return (
    <Group title={t`What it says`}>
      <View style={styles.article}>
        {shown.map((block, i) =>
          block.kind === "title" ? (
            <Text key={i} variant="title.3" accessibilityRole="header" style={i > 0 ? styles.articleNext : undefined}>
              {block.text}
            </Text>
          ) : block.kind === "heading" ? (
            <Text key={i} variant="headline" accessibilityRole="header" style={styles.articleHeading}>
              {block.text}
            </Text>
          ) : (
            <Text key={i} variant="body" selectable numberOfLines={whole ? undefined : GUIDE_LEAD_LINES}>
              {block.text}
            </Text>
          ),
        )}
      </View>
      <Row
        title={whole ? t`Show less` : t`Read the whole guide`}
        tone="action"
        expanded={whole}
        onPress={() => setWhole((was) => !was)}
        accessibilityHint={whole ? t`Folds the guide to its first lines` : t`Shows all of the guide`}
      />
    </Group>
  );
}

/** How many lines of the guide's lead show before "Read the whole guide". */
const GUIDE_LEAD_LINES = 4;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  reading: NOTE,
  head: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: BLOCK_AIR, marginBottom: 16 },
  mark: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  headWords: { flex: 1, gap: 2 },
  block: { paddingHorizontal: 16, paddingVertical: 14, gap: 8 },
  article: { paddingHorizontal: 16, paddingVertical: 14, gap: 10 },
  articleNext: { marginTop: 14 },
  articleHeading: { marginTop: 4 },
  acts: { gap: 10, marginTop: 8 },
  problem: { marginTop: 8 },
  dockRoom: { height: 96 },
  tabular: { fontVariant: ["tabular-nums"] },
});
