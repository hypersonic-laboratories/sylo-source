/**
 * What goes under and over the charts: the headline of the span, a row for an item, a row for a day, week or month one step down, and an item's record.
 * Every word an item holds is the person's own or came from outside, so it is drawn as plain text: never a link, an address to tap or a style.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  emphasisParts,
  emphasisPlain,
  type JournalItemWire,
  type LiveLine,
  type PeriodState,
  type PeriodSummaryWire,
} from "@sylo/protocol/client/journal-items";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Skeleton, SkeletonBlock, SkeletonText, Text } from "@/ui";
import { PeriodLine } from "../../../mepedia/growth/PeriodLine";
import { listCalm } from "../calm";
import type { RecordState } from "../items/create";
import { type Counts, countIn, groupOfItem, type Slice, stackOrder, totalOf } from "../items/groups";
import { dateOf, dow, dowName, longDay, monthName, monthShort, type Range } from "../items/span";
import { type AppPages, targetOf } from "../items/target";
import { thingsWords } from "../items/view";
import { type AppNames, headlineWords, liveLabel, liveSourceWords, liveWhenWords, sourceWords, stateWords, whenWords } from "../items/words";
import type { Clock } from "../items/zone";
import { Chevron } from "./charts";
import { GroupGlyph, useHue } from "./look";

/**
 * The one sentence under the header, in Mepedia's place and size: the summary your Sylo wrote for a closed span, or for Today and a span still going the
 * running line ("5 things so far."), or what the span lacks. No list under it: the span's items are the detail.
 */
const timesWords = (n: number) => t`${n} times`;

const monthYearLabel = (month: string) => {
  const [name, year] = [monthName(Number(month.slice(5, 7)) - 1), month.slice(0, 4)];
  return t`${name} ${year}`;
};

export function Headline({
  range,
  summary,
  running,
  count,
  going = 0,
  today,
  closed,
  state,
}: {
  range: Range;
  summary: PeriodSummaryWire | undefined;
  running?: string;
  count: number;
  /** What is going now, on Today: said in the running line, so a Today that holds only work in progress does not say it holds nothing. */
  going?: number;
  today: boolean;
  /** The span is over: its summary is made, being made or waiting. */
  closed: boolean;
  /** How a week, month or year's summary stands on the wire (a day has none: its summary comes with its items). */
  state?: PeriodState;
}) {
  const { text, parts, placeholder } = headlineWords({ range, summary, running, count, going, today, closed, state });
  return <PeriodLine parts={parts} label={text} placeholder={placeholder} />;
}

const rowLine = (first: boolean) => (first ? null : { borderTopWidth: StyleSheet.hairlineWidth });

/** A unit of work of the day: its source in its hue, what was asked, what came of it, when. A repeat shows its count. */
export function ItemRow({
  item,
  names,
  clock,
  onPress,
  first,
}: {
  item: JournalItemWire;
  names: AppNames;
  /** The person's clock for the item's day (../items/zone.ts). */
  clock: Clock;
  onPress: () => void;
  first: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const hue = useHue();
  const group = groupOfItem(item);
  const source = sourceWords(item, names);
  const state = stateWords(item.state);
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${item.ask}. ${[source, state, item.n > 1 ? timesWords(item.n) : ""].filter(Boolean).join(", ")}`}
      accessibilityHint={t`Opens its record`}
      pressScale="pressLarge"
      style={[
        { flexDirection: "row", gap: 11, paddingVertical: 10, alignItems: "flex-start", minHeight: 44, borderTopColor: colors.separator },
        rowLine(first),
      ]}
    >
      <View style={{ paddingTop: 2 }}>
        <GroupGlyph id={group} size={22} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text variant="headline" numberOfLines={2} style={{ flexShrink: 1 }}>
            {item.ask}
          </Text>
          {item.n > 1 ? (
            <View style={{ paddingHorizontal: 7, borderRadius: radius.full, backgroundColor: colors.bg.muted }}>
              <Text variant="caption.strong" color="secondary">
                {"×"}
                {item.n}
              </Text>
            </View>
          ) : null}
        </View>
        <Text variant="footnote" style={{ color: hue(group), fontWeight: "600" }} numberOfLines={1}>
          {source}
          <Text variant="footnote" color="tertiary" style={{ fontVariant: ["tabular-nums"], fontWeight: "400" }}>
            {` · ${state ?? whenWords(item, clock)}`}
          </Text>
        </Text>
        {item.done ? (
          <Text variant="subheadline" color="secondary" numberOfLines={2}>
            {item.done}
          </Text>
        ) : null}
      </View>
      <View style={{ alignSelf: "center" }}>
        <Chevron color={colors.text.tertiary} />
      </View>
    </PressableScale>
  );
}

/** A line of Today: work still going ("Working now"), or a conversation whose turn is over (its last message's time). One line from the unit's own title, no model made it. */
export function LiveRow({ line, names, clock, onPress }: { line: LiveLine; names: AppNames; clock: Clock; onPress?: () => void }) {
  const hue = useHue();
  const body = (
    <>
      <View style={{ paddingTop: 2 }}>
        <GroupGlyph id={line.group} size={22} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text variant="headline" numberOfLines={2}>
          {line.line}
        </Text>
        <Text variant="footnote" style={{ color: hue(line.group), fontWeight: "600" }} numberOfLines={1}>
          {liveSourceWords(line, names)}
          <Text variant="footnote" color="tertiary" style={{ fontWeight: "400" }}>
            {` · ${liveWhenWords(line, clock)}`}
          </Text>
        </Text>
      </View>
    </>
  );
  const label = liveLabel(line, names, clock);
  const style = { flexDirection: "row", gap: 11, paddingVertical: 10, alignItems: "flex-start", minHeight: 44 } as const;
  return onPress === undefined ? (
    <View style={style} accessible accessibilityLabel={label}>
      {body}
    </View>
  ) : (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} pressScale="pressLarge" style={style}>
      {body}
    </PressableScale>
  );
}

/** The little bar under a part's words: the span's groups side by side, as wide as `share` of the row. */
export function MixBar({ counts, slices, share = 1 }: { counts: Counts; slices: readonly Slice[]; share?: number }) {
  const hue = useHue();
  const { colors } = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        height: 5,
        width: `${Math.round(Math.max(0.08, share) * 100)}%`,
        borderRadius: 2.5,
        overflow: "hidden",
        gap: 1,
        backgroundColor: colors.bg.muted,
      }}
    >
      {stackOrder(slices).map((slice) => {
        const n = countIn(counts, slice);
        return n > 0 ? <View key={slice.id} style={{ flex: n, backgroundColor: hue(slice.id) }} /> : null;
      })}
    </View>
  );
}

/** A day, a week or a month one step down: its date, its headline, its mix and its count, a way down to it. */
export function PartRow({
  lead,
  sub,
  span,
  headline,
  counts,
  count,
  slices,
  share,
  label,
  onPress,
  first,
  ended,
}: {
  lead: string;
  sub?: string;
  /** The dates a week covers ("Nov 2 to 8"), said above its line: the lead alone would read as the day it starts on. */
  span?: string;
  headline: string | undefined;
  /** The part is over, so a missing summary is one not yet written; a part still going has none to write. */
  ended: boolean;
  counts: Counts;
  /** What the row says, when the part counts more than the counts below hold. */
  count?: number;
  slices: readonly Slice[];
  share?: number;
  label: string;
  onPress: () => void;
  first: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const n = count ?? totalOf(counts);
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={headline ? `${label}, ${thingsWords(n)}. ${emphasisPlain(headline)}` : `${label}, ${thingsWords(n)}`}
      pressScale="pressLarge"
      style={[{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, minHeight: 44, borderTopColor: colors.separator }, rowLine(first)]}
    >
      <View style={{ width: 38, alignItems: "center" }}>
        {sub === undefined ? null : (
          <Text variant="caption2" color="tertiary">
            {sub}
          </Text>
        )}
        <Text variant={sub === undefined ? "subheadline.strong" : "title.3"} style={{ fontVariant: ["tabular-nums"] }}>
          {lead}
        </Text>
      </View>
      <View style={{ flex: 1, gap: 5 }}>
        {span === undefined ? null : (
          <Text variant="caption2" color="tertiary">
            {span}
          </Text>
        )}
        <Text variant="subheadline" color={headline ? "primary" : "tertiary"} numberOfLines={2}>
          {headline === undefined
            ? ended
              ? t`Not summed up yet`
              : t`Still going`
            : emphasisParts(headline).map((part, i) => (
                <Text key={`${i}:${part.text}`} variant={part.strong === true ? "subheadline.strong" : "subheadline"} color="primary">
                  {part.text}
                </Text>
              ))}
        </Text>
        <MixBar counts={counts} slices={slices} {...(share === undefined ? {} : { share })} />
      </View>
      <Text variant="footnote" color="tertiary" style={{ fontVariant: ["tabular-nums"], minWidth: 22, textAlign: "right" }}>
        {n}
      </Text>
      <Chevron color={colors.text.tertiary} />
    </PressableScale>
  );
}

/** A day part, as Week lists it. */
export const dayPart = (day: string): { lead: string; sub: string; label: string } => ({
  lead: String(dateOf(day)),
  sub: dowName(dow(day)),
  label: longDay(day),
});
/** A month part, as Year lists it. */
export const monthPart = (month: string): { lead: string; label: string } => ({
  lead: monthShort(Number(month.slice(5, 7)) - 1),
  label: monthYearLabel(month),
});

/** A line in the record: what it is, then its words. */
function Field({ name, children }: { name: string; children: string }) {
  return (
    <View style={{ gap: 3 }}>
      <Text variant="eyebrow" color="tertiary">
        {name}
      </Text>
      <Text variant="body.long">{children}</Text>
    </View>
  );
}

/**
 * An item's record, in place of the list with a way back: what was asked, what came of it, where it came from and when, and one button to the thing
 * it is about (the task, the Remote session, the chat turn, the app).
 */
export function RecordView({
  state: record,
  names,
  pages,
  clock,
  onBack,
  onOpen,
  onRetry,
  backLabel,
}: {
  /** Where the record is (../items/create.ts `recordOf`): it says "can't find" only of a day that was read whole. */
  state: RecordState;
  names: AppNames;
  /** The Hub page of each hub app, for the button to the app. */
  pages: AppPages;
  /** The person's clock for the item's day. */
  clock: Clock;
  onBack: () => void;
  onOpen: (item: JournalItemWire) => void;
  onRetry: () => void;
  backLabel: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const hue = useHue();
  const back = (
    <PressableScale
      onPress={onBack}
      accessibilityRole="button"
      accessibilityLabel={t`Back to ${backLabel}`}
      style={{ flexDirection: "row", alignItems: "center", gap: 3, alignSelf: "flex-start", minHeight: 44 }}
    >
      <SymbolView name={{ ios: "chevron.left", android: "chevron_left", web: "chevron_left" }} size={12} weight="bold" tintColor={colors.accent.text} />
      <Text variant="footnote" style={{ color: colors.accent.text, fontWeight: "600" }}>
        {backLabel}
      </Text>
    </PressableScale>
  );
  if (record.kind !== "known") {
    const calm = record.kind === "away" ? listCalm(record.why) : undefined;
    return (
      <View style={{ gap: 8 }}>
        {back}
        {record.kind === "loading" ? (
          <Skeleton loading label={t`Loading this`} bones={<RecordBones />} />
        ) : record.kind === "missing" ? (
          <Text variant="subheadline" color="secondary">
            <Trans>I can't find that any more.</Trans>
          </Text>
        ) : (
          <View style={{ gap: 8 }}>
            <Text variant="subheadline.strong">{calm?.title}</Text>
            <Text variant="subheadline" color="secondary">
              {calm?.line}
            </Text>
            {calm?.again ? <Button label={t`Try again`} variant="secondary" block={false} onPress={onRetry} /> : null}
          </View>
        )}
      </View>
    );
  }
  const item = record.item;
  const group = groupOfItem(item);
  const target = targetOf(item, pages);
  const state = stateWords(item.state);
  return (
    <View style={{ gap: 14 }}>
      {back}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <GroupGlyph id={group} size={30} />
        <View style={{ flex: 1 }}>
          <Text variant="subheadline.strong" style={{ color: hue(group) }} numberOfLines={1}>
            {sourceWords(item, names)}
          </Text>
          <Text variant="footnote" color="tertiary" style={{ fontVariant: ["tabular-nums"] }}>
            {[longDay(item.day), whenWords(item, clock), item.n > 1 ? timesWords(item.n) : ""].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </View>
      <Field name={t`Asked`}>{item.ask}</Field>
      {item.done ? <Field name={item.state === "failed" ? t`What happened` : t`What came of it`}>{item.done}</Field> : null}
      {state ? <Field name={t`Now`}>{state}</Field> : null}
      {target ? <Button label={target.label} variant="secondary" onPress={() => onOpen(item)} /> : null}
    </View>
  );
}

/** What a record is made of while it is on its way: the source line, what was asked, what came of it. */
function RecordBones() {
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <SkeletonBlock width={30} height={30} radius={8} />
        <View style={{ flex: 1, gap: 6 }}>
          <SkeletonText variant="subheadline" widths={[140]} />
          <SkeletonText variant="footnote" widths={[200]} />
        </View>
      </View>
      <SkeletonText variant="body.long" lines={2} widths={["90%", "60%"]} />
      <SkeletonText variant="body.long" lines={2} widths={["80%", "50%"]} />
    </View>
  );
}
