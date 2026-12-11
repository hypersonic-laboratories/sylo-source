/**
 * The rows under the graph: a fact (with where it stands), the one box the facts waiting for the update are grouped in (and its foot, which
 * opens the ones it holds back), a page (with its "N new facts" badge and its Update), a source, what a search found, the foot of a cut list
 * (Show more, Show all), and the empty words.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { count as number } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";
import { dayWords, stamp } from "../../things/time";
import { factFace } from "../front/new-view";
import { HiddenFact, ShowFact } from "../noted/HiddenFact";
import { SubjectChip } from "../noted/SubjectChips";
import { useRevealed } from "../noted/use-revealed";
import { saidOn } from "../noted/view";
import { PageRow } from "../PageRow";
import { SourceLine } from "../sources/SourceLine";
import { useSyloWords } from "../use-sylo-words";
import type { TabFact } from "./pipeline";
import { keptWord, newFactsOf, updatingOver, waitingLine, waitingWord } from "./pipeline";
import { MORE, type Row } from "./row-list";
import { TARGET, TARGET_BOX, TARGET_BOX_START } from "./targets";

/** What a row needs from the screen: where a press goes, and the one page whose badge starts open (a dev state). */
export type RowEnv = {
  now: number;
  openPage: (id: string) => void;
  /** A press on a fact: its sheet, or its page at the line. Absent: the fact is only read. */
  openFact?: (fact: TabFact) => void;
  /** A source's name for a fact's small print. */
  sourceTitle: (id: string) => string | undefined;
  /** A page's Update, where the source can do it. */
  updatePage?: (id: string) => void;
  /** An update is running (a page's "Updating…" ends with it). */
  running?: boolean;
  expand?: string;
  /** Draws more of a cut list: the next rows, or all of them. */
  showMore: (all: boolean) => void;
  /** Opens the waiting box to every fact it holds, or folds it again. */
  foldWaiting: (open: boolean) => void;
};

export const RowEnvContext = createContext<RowEnv | null>(null);
const useEnv = (): RowEnv => {
  const env = useContext(RowEnvContext);
  if (env === null) throw new Error("RowEnvContext is missing");
  return env;
};

const CHEVRON = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" } as const;
const HOURGLASS = { ios: "hourglass", android: "hourglass_empty", web: "hourglass_empty" } as const;
const TRAY = { ios: "tray", android: "inbox", web: "inbox" } as const;
const MOON = { ios: "moon.stars", android: "bedtime", web: "bedtime" } as const;

/** A quiet dashed pill: where a fact is not on a page (yet). */
export function Pill({ icon, words }: { icon: { ios: string; android: string; web: string }; words: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.pill, { borderColor: colors.border.default }]}>
      <SymbolView name={icon as never} size={11} tintColor={colors.text.tertiary} />
      <Text variant="caption" color="tertiary">
        {words}
      </Text>
    </View>
  );
}

/** The line under a page's waiting facts: when tonight's update adds them, and whether a press does it now. */
function tonightWords(canUpdate: boolean, waiting: number): string {
  if (canUpdate) {
    return plural(waiting, {
      one: "Takes about half a minute. If you wait, tonight\u2019s update adds it.",
      other: "Takes about half a minute. If you wait, tonight\u2019s update adds them.",
    });
  }
  return plural(waiting, { one: "Tonight\u2019s update adds it.", other: "Tonight\u2019s update adds them." });
}

/** A page row's line under its name: new or updated, and how many facts. A search's row says how many the page has in all. */
function pageDetail(fresh: boolean, n: number, found: boolean): string {
  if (found) return n === 0 ? t`No facts yet` : plural(n, { one: "# fact", other: "# facts" });
  return fresh ? plural(n, { one: "New page · # fact", other: "New page · # facts" }) : plural(n, { one: "Updated · # fact", other: "Updated · # facts" });
}

/** The foot of the waiting box: the way to the facts it holds back, and back. The box ends here. */
function BoxFoot({ count, open }: { count: number; open: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const env = useEnv();
  const all = number(count);
  const label = open ? t`Show fewer` : t`Show all ${all}`;
  return (
    <View style={[styles.box, styles.boxBottom, { backgroundColor: colors.bg.sunken, borderColor: colors.border.subtle }]}>
      <View style={[styles.rule, styles.boxFoot, { borderTopColor: colors.separator }]}>
        <PressableScale
          onPress={() => env.foldWaiting(!open)}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={open ? t`Show fewer waiting facts` : t`Show all ${all} waiting facts`}
          containerStyle={TARGET_BOX_START}
          style={styles.footLink}
        >
          <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
            {label}
          </Text>
          <SymbolView
            name={{ ios: open ? "chevron.up" : "chevron.down", android: open ? "expand_less" : "expand_more", web: open ? "expand_less" : "expand_more" }}
            size={11}
            tintColor={colors.accent.text}
          />
        </PressableScale>
      </View>
    </View>
  );
}

/** What a search found, and where it looked: one quiet line over the rows. */
function FoundLine({ text }: { text: string }) {
  return (
    <Text variant="footnote" color="tertiary" style={[styles.found, styles.tabular]} accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

/** A cut list's foot: how much of it is drawn, and the way to the rest (the next rows, or all of them where more than that is left). */
function MoreFoot({ shown, total }: { shown: number; total: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const env = useEnv();
  const left = total - shown;
  const words = t`${{ shown: number(shown) }} of ${{ total: number(total) }}`;
  return (
    <View style={[styles.more, { borderTopColor: colors.separator }]}>
      <Text variant="footnote" color="tertiary" style={[styles.tabular, styles.moreWords]} accessibilityLabel={t`Showing ${words}`}>
        {words}
      </Text>
      {left > MORE ? (
        <PressableScale
          onPress={() => env.showMore(true)}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Show all ${{ total: number(total) }}`}
          containerStyle={TARGET_BOX}
        >
          <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
            <Trans>Show all</Trans>
          </Text>
        </PressableScale>
      ) : null}
      <Button
        label={left > MORE ? t`Show more` : t`Show all`}
        variant="secondary"
        size="card"
        block={false}
        haptic="select"
        onPress={() => env.showMore(left <= MORE)}
      />
    </View>
  );
}

/** The top of the box the waiting facts sit in: what they are waiting for, in one place instead of a tag on every row. */
function GroupHead({ count }: { count: number }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.box, styles.boxTop, { backgroundColor: colors.bg.sunken, borderColor: colors.border.subtle }]}>
      <View style={styles.headRow} accessible accessibilityRole="header" accessibilityLabel={waitingLine(count)}>
        <SymbolView name={MOON} size={15} tintColor={colors.text.secondary} />
        <Text variant="subheadline.strong" style={styles.headWords}>
          <Trans>Waiting for tonight&rsquo;s update</Trans>
        </Text>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {number(count)}
        </Text>
      </View>
      <Text variant="footnote" color="secondary">
        <Trans>Read already. They go onto their pages in the next update.</Trans>
      </Text>
    </View>
  );
}

function FactRow({ fact, first, box }: { fact: TabFact; first: boolean; box?: "middle" | "last" }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const env = useEnv();
  const syloWords = useSyloWords();
  // a sensitive fact says so until the person taps it or Show; shown, it is shown wherever it is drawn (../noted/revealed)
  const { shown, reveal } = useRevealed();
  const hidden = fact.sensitive && !shown.has(fact.lineId);
  const face = factFace(fact, env.now, !hidden);
  const page = face.page;
  const words = syloWords(face.words);
  const where = fact.sourceId === undefined ? undefined : env.sourceTitle(fact.sourceId);
  const pageName = page?.name;
  const wait = waitingWord();
  const kept = keptWord();
  const said = fact.state === "onPage" ? (pageName === undefined ? t`On a page.` : t`On ${pageName}.`) : fact.state === "waiting" ? t`${wait}.` : t`${kept}.`;
  // a fact brought in from a history tells the day it was said, as the import's own list does (../noted/view `saidOn`)
  const saidDay = fact.said === undefined ? undefined : saidOn({ by: "import", day: fact.said, at: fact.at }, env.now);
  const moment = saidDay ?? t`${{ day: dayWords(fact.at, env.now) }}, ${{ time: stamp(fact.at) }}`;
  const meta = where === undefined ? moment : t`${where} · ${moment}`;
  const about = page && !hidden ? t`About ${{ name: page.name }}.` : "";
  const heard = about === "" ? t`${words}. ${said}` : t`${words}. ${about} ${said}`;
  const body = (
    <>
      <HiddenFact hidden={hidden} variant="body">
        {words}
      </HiddenFact>
      <View style={styles.chips}>
        {fact.state === "onPage" && page !== undefined ? (
          // on a page: the chip is the way to it
          <PressableScale
            onPress={() => env.openPage(page.id)}
            pressScale="pressSmall"
            accessibilityRole="link"
            accessibilityLabel={t`On ${{ name: page.name }}'s page`}
            accessibilityHint={t`Opens the page`}
          >
            <SubjectChip name={page.name} kind={page.kind} main end={<SymbolView name={CHEVRON} size={9} tintColor={colors.text.tertiary} />} />
          </PressableScale>
        ) : null}
        {fact.state === "waiting" && page !== undefined ? <SubjectChip name={page.name} kind={page.kind} /> : null}
        {fact.state === "kept" ? <Pill icon={TRAY} words={keptWord()} /> : null}
      </View>
      <Text variant="footnote" color="tertiary" style={styles.tabular}>
        {meta}
      </Text>
    </>
  );
  const showIt = hidden ? (
    <View style={styles.showFact}>
      <ShowFact onPress={() => reveal(fact.lineId)} />
    </View>
  ) : null;
  const press = env.openFact;
  const inner = (
    <View style={styles.fact}>
      {press === undefined ? (
        <View accessible accessibilityLabel={heard}>
          {body}
        </View>
      ) : (
        <PressableScale
          onPress={hidden ? () => reveal(fact.lineId) : () => press(fact)}
          pressScale="pressLarge"
          accessibilityRole="button"
          accessibilityLabel={heard}
          accessibilityHint={hidden ? t`Shows this sensitive fact` : t`Opens this fact: where it came from, and what can be done with it`}
        >
          {body}
        </PressableScale>
      )}
      {showIt}
    </View>
  );
  if (box !== undefined)
    return (
      <View
        style={[styles.box, box === "last" ? styles.boxBottom : styles.boxMiddle, { backgroundColor: colors.bg.sunken, borderColor: colors.border.subtle }]}
      >
        <View style={[styles.rule, { borderTopColor: colors.separator }]}>{inner}</View>
      </View>
    );
  return <View style={[!first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}>{inner}</View>;
}

/**
 * A page row. A page with facts filed to it since it was last written has a badge beside its byline ("3 new facts"): a press opens them and one
 * button, "Update page" (the writer for that page alone, about half a minute), and what the page says now stays readable while it runs. A page
 * nobody has written yet says when it will be.
 */
function PageItem({ row }: { row: Extract<Row, { k: "page" }> }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const env = useEnv();
  const [mode, setMode] = useState<"closed" | "open" | "updating">(env.expand === row.id ? "open" : "closed");
  const waiting = row.waiting;
  const more = waiting.length - 3;
  const newFacts = newFactsOf(waiting.length);
  const update = env.updatePage;
  // "Updating…" ends with the job it started, or when the facts it was waiting on are written onto the page
  const pressed = useRef({ waiting: waiting.length, saw: false });
  const running = env.running === true;
  useEffect(() => {
    if (mode !== "updating") return;
    if (running) pressed.current.saw = true;
    if (updatingOver({ sawRunning: pressed.current.saw, running, waitingAtPress: pressed.current.waiting, waiting: waiting.length })) setMode("closed");
  }, [mode, running, waiting.length]);
  return (
    <View>
      <PageRow page={row.page} detail={pageDetail(row.fresh, row.n, row.found === true)} onOpen={() => env.openPage(row.id)} />
      {row.unwritten ? (
        <View style={styles.pageWait}>
          <Pill icon={HOURGLASS} words={waitingWord()} />
        </View>
      ) : waiting.length > 0 ? (
        <View style={styles.pageWait}>
          <PressableScale
            onPress={() => setMode((m) => (m === "closed" ? "open" : "closed"))}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityState={{ expanded: mode !== "closed" }}
            accessibilityLabel={t`${newFacts}, waiting to be written onto the page`}
            containerStyle={TARGET_BOX_START}
            style={[styles.badge, { backgroundColor: colors.accent.subtle, borderColor: colors.accent.border }]}
          >
            {mode === "updating" ? (
              <Text variant="caption.strong" style={{ color: colors.accent.text }}>
                <Trans>Updating…</Trans>
              </Text>
            ) : (
              <>
                <Text variant="caption.strong" style={{ color: colors.accent.text }}>
                  {newFacts}
                </Text>
                <SymbolView
                  name={{
                    ios: mode === "open" ? "chevron.up" : "chevron.down",
                    android: mode === "open" ? "expand_less" : "expand_more",
                    web: mode === "open" ? "expand_less" : "expand_more",
                  }}
                  size={10}
                  tintColor={colors.accent.text}
                />
              </>
            )}
          </PressableScale>
          {mode !== "closed" ? (
            <View style={[styles.waitCard, { backgroundColor: colors.bg.sunken, borderColor: colors.border.subtle }]}>
              {waiting.slice(0, 3).map((f) => (
                <Text key={f.key} variant="subheadline" numberOfLines={2}>
                  {f.text}
                </Text>
              ))}
              {waiting.length > 3 ? (
                <Text variant="footnote" color="tertiary">
                  <Trans>and {more} more</Trans>
                </Text>
              ) : null}
              {mode === "open" ? (
                <>
                  {update === undefined ? null : (
                    <Button
                      label={t`Update page`}
                      variant="secondary"
                      size="card"
                      block={false}
                      onPress={() => {
                        pressed.current = { waiting: waiting.length, saw: running };
                        setMode("updating");
                        update(row.id);
                      }}
                    />
                  )}
                  <Text variant="caption" color="tertiary">
                    {tonightWords(update !== undefined, waiting.length)}
                  </Text>
                </>
              ) : (
                <Text variant="caption" color="tertiary">
                  <Trans>Updating this page. What it says now stays readable until the new text is in.</Trans>
                </Text>
              )}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function renderRow(row: Row) {
  if (row.k === "group") return <GroupHead count={row.count} />;
  if (row.k === "fold") return <BoxFoot count={row.count} open={row.open} />;
  if (row.k === "found") return <FoundLine text={row.text} />;
  if (row.k === "more") return <MoreFoot shown={row.shown} total={row.total} />;
  if (row.k === "fact") return <FactRow fact={row.f} first={row.first === true} {...(row.box === undefined ? {} : { box: row.box })} />;
  if (row.k === "page") return <PageItem row={row} />;
  if (row.k === "source")
    return (
      <SourceLine
        emoji={row.emoji}
        quote={row.quote}
        title={row.title}
        pieces={row.pieces}
        label={row.label}
        onPress={row.onPress}
        hint={t`Opens the source`}
      />
    );
  return (
    <Text variant="subheadline" color="secondary" style={styles.empty} accessibilityLiveRegion="polite">
      {row.text}
    </Text>
  );
}

const BOX_R = radius.row;

const styles = StyleSheet.create({
  fact: { paddingVertical: 12, gap: 6 },
  showFact: { flexDirection: "row" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: "dashed",
  },
  // the box the waiting facts are drawn as: one head and a row each, a surface a step off the canvas
  box: { borderLeftWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14 },
  boxTop: { borderTopWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: BOX_R, borderTopRightRadius: BOX_R, paddingTop: 12, paddingBottom: 8, gap: 4 },
  boxMiddle: {},
  boxBottom: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomLeftRadius: BOX_R, borderBottomRightRadius: BOX_R, marginBottom: 8 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth },
  boxFoot: { minHeight: TARGET },
  footLink: { flexDirection: "row", alignItems: "center", gap: 6 },
  found: { paddingTop: 2, paddingBottom: 8 },
  more: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 64, paddingTop: 12, marginTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
  moreWords: { flex: 1 },
  headRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  headWords: { flex: 1 },
  pageWait: { paddingLeft: 54, paddingBottom: 8, alignItems: "flex-start", gap: 8 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  waitCard: { alignSelf: "stretch", gap: 8, padding: 12, borderRadius: radius.row, borderWidth: StyleSheet.hairlineWidth },
  empty: { paddingVertical: 16 },
  tabular: { fontVariant: ["tabular-nums"] },
});
