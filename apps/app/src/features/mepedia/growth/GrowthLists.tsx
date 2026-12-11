/**
 * The period's facts and pages under the graph: a Facts | Pages switch as the import detail has, and the list it picks. A fact is the Facts
 * list's own row (a press opens the shared fact sheet); a page is the Pages list's own row (a press opens the page). A long period shows its
 * newest first and brings more on request, so a year is never a wall of rows.
 */
import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { memo, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { count } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Segmented, Text } from "@/ui";
import { Button } from "@/ui/Button";

import { NotedRow } from "../noted/NotedRow";
import type { NotedDoing, NotedLine } from "../noted/source";
import { rowsOf } from "../noted/view";
import { PageRow } from "../PageRow";
import type { PeriodStats } from "./aggregate";
import { whenWords } from "./periods";

export type List = "facts" | "pages";

/** How many rows a list shows first, and how many each "Show more" adds. */
export const PAGE_OF_ROWS = 25;

export function listOptions(stats: PeriodStats): { id: List; label: string }[] {
  const facts = count(stats.facts.length);
  const pages = count(stats.touched.length);
  return [
    { id: "facts", label: stats.facts.length > 0 ? t`Facts · ${facts}` : t`Facts` },
    { id: "pages", label: stats.touched.length > 0 ? t`Pages · ${pages}` : t`Pages` },
  ];
}

export const GrowthLists = memo(function GrowthLists({
  stats,
  lines,
  doing,
  name,
  now,
  ownOnly = false,
  onOpenPage,
}: {
  stats: PeriodStats;
  /** Every page there is is the person's own (`onlyOwnPages`): the empty Pages list says so. */
  ownOnly?: boolean;
  /** Every fact the list holds, as the Facts list reads them: the period's rows are made from these. */
  lines: ReadonlyMap<string, NotedLine>;
  doing: ReadonlyMap<string, NotedDoing> | undefined;
  name: string;
  now: number;
  onOpenPage: (id: string) => void;
}) {
  useLanguageUpdates();
  const [list, setList] = useState<List>("facts");
  // not memoised on the stats alone: the labels are words of the language on screen
  const options = listOptions(stats);
  return (
    <View style={styles.box}>
      <Segmented label={t`Show`} options={options} value={list} onChange={setList} />
      {/* a new period starts its list at the top again */}
      {list === "facts" ? (
        <Facts key={`f${stats.period.mode}:${stats.period.start}`} stats={stats} lines={lines} doing={doing} name={name} now={now} />
      ) : (
        <Pages key={`p${stats.period.mode}:${stats.period.start}`} stats={stats} now={now} ownOnly={ownOnly} onOpenPage={onOpenPage} />
      )}
    </View>
  );
});

function Empty({ words }: { words: string }) {
  return (
    <Text variant="subheadline" color="secondary" style={styles.empty} accessibilityLiveRegion="polite">
      {words}
    </Text>
  );
}

function More({ shown, of, onMore }: { shown: number; of: number; onMore: () => void }) {
  useLanguageUpdates();
  if (shown >= of) return null;
  const next = Math.min(PAGE_OF_ROWS, of - shown);
  const seen = count(shown);
  const all = count(of);
  return (
    <View style={styles.more}>
      <Button label={t`Show ${next} more`} variant="secondary" size="card" block={false} onPress={onMore} />
      <Text variant="footnote" color="tertiary" style={styles.tabular}>
        <Trans>
          {seen} of {all}
        </Trans>
      </Text>
    </View>
  );
}

function Facts({
  stats,
  lines,
  doing,
  name,
  now,
}: {
  stats: PeriodStats;
  lines: ReadonlyMap<string, NotedLine>;
  doing: ReadonlyMap<string, NotedDoing> | undefined;
  name: string;
  now: number;
}) {
  const [shown, setShown] = useState(PAGE_OF_ROWS);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const rows = useMemo(() => {
    const held = stats.facts.slice(0, shown).flatMap((fact) => lines.get(fact.lineId) ?? []);
    return rowsOf(held, now, name);
  }, [stats, shown, lines, now, name]);
  if (stats.facts.length === 0) {
    const when = whenWords(stats.period, now);
    return <Empty words={t`No new facts ${when}.`} />;
  }
  return (
    <View>
      <View role="list">
        {rows.map((row, i) => (
          <NotedRow
            key={row.id}
            row={row}
            first={i === 0}
            name={name}
            doing={doing?.get(row.id)}
            open={open === row.id}
            onToggle={() => setOpen((was) => (was === row.id ? undefined : row.id))}
          />
        ))}
      </View>
      <More shown={shown} of={stats.facts.length} onMore={() => setShown((n) => n + PAGE_OF_ROWS)} />
    </View>
  );
}

function pageDetail(fresh: boolean, n: number): string {
  const facts = plural(n, { one: "# fact", other: "# facts" });
  return fresh ? t`New page · ${facts}` : t`Updated · ${facts}`;
}

/** What the Pages list says when the period touched no page: that there are none beside the person's own where those are all the count counts, else when it found none. */
function noPagesWords(stats: PeriodStats, now: number, ownOnly: boolean): string {
  if (ownOnly) return t`No pages beside your own yet.`;
  const when = whenWords(stats.period, now);
  return t`No pages started or changed ${when}.`;
}

function Pages({ stats, now, ownOnly, onOpenPage }: { stats: PeriodStats; now: number; ownOnly: boolean; onOpenPage: (id: string) => void }) {
  const [shown, setShown] = useState(PAGE_OF_ROWS);
  if (stats.touched.length === 0) return <Empty words={noPagesWords(stats, now, ownOnly)} />;
  return (
    <View>
      <View role="list">
        {stats.touched.slice(0, shown).map((each) => (
          <PageRow key={each.page.id} page={each.page} detail={pageDetail(each.fresh, each.n)} onOpen={() => onOpenPage(each.page.id)} />
        ))}
      </View>
      <More shown={shown} of={stats.touched.length} onMore={() => setShown((n) => n + PAGE_OF_ROWS)} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8 },
  empty: { paddingVertical: 16 },
  more: { alignItems: "center", gap: 6, paddingTop: 12 },
  tabular: { fontVariant: ["tabular-nums"] },
});
