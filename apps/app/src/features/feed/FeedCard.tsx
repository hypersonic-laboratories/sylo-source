/**
 * A post's card, in place of pictures: a caption, the numbers or the comparison, and the page they come from.
 *
 *   TWO TRENDS IN ONE SURVEY                        the caption, small caps, muted
 *   ╭──────────╮ ╭──────────╮
 *   │ −71%     │ │ +20%     │                      the block, drawn by the same parts a reply's block uses: Stats, Chart, Table, Timeline
 *   ╰──────────╯ ╰──────────╯
 *   From example.org                                the site of the page every figure was found on
 *
 * The block is read here again with the strict reading and held to those four parts (./model.ts `cardReadable`), whatever the edge checked.
 * It has no tap target at all, and a block that fails is not drawn (the post shows its icon alone), never as its plain words, which would
 * only repeat the body. The caption and the site are plain text.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { validateUiBlock } from "@sylo/protocol/client/ui";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui/Text";
import { STACK_GAP } from "../chat/ui/parts";
import { UiTimeline } from "../chat/ui/UiLists";
import { UiChart, UiStats } from "../chat/ui/UiNumbers";
import { UiTable } from "../chat/ui/UiTable";
import { cardReadable } from "./model";
import type { FeedCardRow } from "./shape";

export function FeedCard({ card }: { card: FeedCardRow }) {
  useLanguageUpdates();
  if (!cardReadable(card.ui)) return null;
  const reading = validateUiBlock(card.ui);
  if (reading.kind !== "ui") return null;
  const { title, site } = card;
  return (
    <View style={styles.card} accessibilityLabel={t`${title}, from ${site}`}>
      <Text variant="caption.strong" color="tertiary" style={styles.title}>
        {card.title.toUpperCase()}
      </Text>
      <View style={styles.parts}>
        {reading.root.children.map((node, i) => {
          switch (node.type) {
            case "Stats":
              return <UiStats key={i} stats={node.stats} />;
            case "Chart":
              return <UiChart key={i} kind={node.kind} labels={node.labels} values={node.values} title={node.title} />;
            case "Table":
              return <UiTable key={i} header={node.header} rows={node.rows} caption={node.caption} />;
            case "Timeline":
              return <UiTimeline key={i} steps={node.steps} />;
            default:
              return null;
          }
        })}
      </View>
      <Text variant="footnote" color="tertiary" style={styles.from}>
        <Trans>From {card.site}</Trans>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 14 },
  title: { letterSpacing: 0.6, marginBottom: 8 },
  parts: { gap: STACK_GAP, alignSelf: "stretch" },
  from: { marginTop: 8 },
});
