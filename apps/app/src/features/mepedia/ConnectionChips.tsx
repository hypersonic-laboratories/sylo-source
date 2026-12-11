/**
 * A page's connections, grouped by what each is to it, as the website's Mepedia draws them: a small label for the group, then a chip for each page
 * (its kind's dot and its name) that opens it. A group past five chips folds the rest behind "Show all N".
 *
 *   FAMILY
 *   ● Rachel Brooks   ● Noah Miller   ● Lucy Miller   ● Diane Miller   ● Robert Miller   Show all 6
 *   LIVES WITH
 *   ● Milo
 *   WORKS AT
 *   ● Asterfold
 *
 * The groups come from pages/view.ts (`linkedGroups`): the page's own words first, what the other page says of itself second, its kind last.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";
import { SECTION_TITLE, SMALL_CAPS, TITLE_MAX } from "./article";
import { GrowLink } from "./graph/GrowLink";
import type { LinkedGroup } from "./pages/view";
import { kindColor } from "./palette";
import { YOU } from "./types";

/** Chips a group shows before "Show all N" folds the rest. */
export const CHIPS_SHOWN = 5;

export function ConnectionChips({ groups, onOpen, grow }: { groups: readonly LinkedGroup[]; onOpen: (id: string) => void; grow?: string }) {
  return (
    <View style={styles.groups}>
      {groups.map((group) => (
        <Group key={group.id} group={group} onOpen={onOpen} />
      ))}
      {/* the way into the graph of this page and what is near it (./graph) */}
      {grow === undefined ? null : <GrowLink page={grow} />}
    </View>
  );
}

/** The phone's section: a serif heading on a hairline, then the groups; nothing at all where the page is connected to none. */
export function ConnectionsSection({ groups, onOpen, grow }: { groups: readonly LinkedGroup[]; onOpen: (id: string) => void; grow?: string }) {
  const { colors } = useTheme();
  if (!groups.length) return null;
  return (
    <View style={styles.section}>
      <View style={[styles.head, { borderBottomColor: colors.separator }]}>
        <Text accessibilityRole="header" {...H2} maxFontSizeMultiplier={TITLE_MAX.section} style={[SECTION_TITLE, { color: colors.text.primary }]}>
          <Trans>Connections</Trans>
        </Text>
      </View>
      <ConnectionChips groups={groups} onOpen={onOpen} grow={grow} />
    </View>
  );
}

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
const H2 = { "aria-level": 2 } as object;

function Group({ group, onOpen }: { group: LinkedGroup; onOpen: (id: string) => void }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const [all, setAll] = useState(false);
  const shown = all ? group.pages : group.pages.slice(0, CHIPS_SHOWN);
  const more = group.pages.length - shown.length;
  const total = group.pages.length;
  const groupLabel = group.label;
  return (
    <View style={styles.group} accessibilityRole="list" accessibilityLabel={group.label}>
      <Text style={[SMALL_CAPS, { color: colors.text.tertiary }]}>{group.label}</Text>
      <View style={styles.chips}>
        {shown.map((c) => (
          <PressableScale
            key={c.page.id}
            onPress={() => onOpen(c.page.id)}
            pressScale="pressSmall"
            accessibilityRole="link"
            accessibilityLabel={c.said}
            accessibilityHint={t`Opens the page`}
            containerStyle={styles.hit}
            style={[styles.chip, { borderColor: colors.border.default }]}
          >
            <View style={[styles.dot, { backgroundColor: c.page.id === YOU ? colors.bubble.meBg : kindColor(c.page.kind, scheme) }]} />
            <Text variant="subheadline">{c.title}</Text>
          </PressableScale>
        ))}
        {more > 0 ? (
          <Button
            label={t`Show all ${total}`}
            onPress={() => setAll(true)}
            variant="secondary"
            size="card"
            block={false}
            haptic="select"
            accessibilityLabel={t`Show all ${total} in ${groupLabel}`}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 36, gap: 16 },
  head: { paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  groups: { gap: 16 },
  group: { gap: 4 },
  // a hit box is 44 tall around its 36 pt face, so the 4 pt above and below it are the 8 pt that used to be gaps
  chips: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
  hit: { minHeight: layout.hit, justifyContent: "center" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 36,
    paddingHorizontal: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.full,
    borderCurve: "continuous",
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
