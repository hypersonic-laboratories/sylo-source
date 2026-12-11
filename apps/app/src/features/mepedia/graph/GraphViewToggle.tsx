/**
 * The graph's two views, Pages and Facts, in one small control: on the card's graph (top left, across from the button that opens it full
 * screen) and over the full-screen graph. The choice is the account's (./use-graph-view), so every device opens in the one picked last.
 *
 * On iOS it is the bar's own glass (the same slide glass motion as the bottom nav): a Liquid Glass track whose
 * pill can be picked up and slid between the two words, swelling into a clear lens as the tab bar's does, a tap still choosing at once
 * (@/ui/IconSegments, the row Your Sylo's sections use). Android and the web keep the quiet segmented control: Android has no Liquid Glass.
 */

import { t } from "@lingui/core/macro";
import { Platform, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Segmented, type SegmentedOption, Text } from "@/ui";
import { type IconSegment, IconSegments } from "@/ui/IconSegments";
import type { GraphView } from "./graph-view";

const options = (): readonly SegmentedOption<GraphView>[] => [
  { id: "pages", label: t`Pages` },
  { id: "facts", label: t`Facts` },
];

/** The control fills what it is given, so it is given a width of its own: two short words, never cut. */
const WIDTH = 172;
/** The glass row's height on iOS: the card's other control (the full-screen button) is 44 round. */
const GLASS_HEIGHT = 44;
const GLASS = Platform.OS === "ios";

/** The two views as the glass row draws them: each its word, in the colour the row gives it (chosen or not). */
const segments = (): readonly IconSegment<GraphView>[] =>
  options().map((o) => ({
    id: o.id,
    label: o.label,
    draw: (color: string) => (
      <Text variant="subheadline.strong" numberOfLines={1} style={{ color }}>
        {o.label}
      </Text>
    ),
  }));

export function GraphViewToggle({ view, onChange }: { view: GraphView; onChange: (view: GraphView) => void }) {
  useLanguageUpdates();
  return (
    <View style={{ width: WIDTH }} accessibilityLabel={GLASS ? t`Show the graph as` : undefined}>
      {GLASS ? (
        <IconSegments segments={segments()} value={view} onChange={onChange} height={GLASS_HEIGHT} />
      ) : (
        <Segmented label={t`Show the graph as`} options={options()} value={view} onChange={onChange} />
      )}
    </View>
  );
}
