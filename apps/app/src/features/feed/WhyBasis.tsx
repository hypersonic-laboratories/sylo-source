/**
 * "Because of": the Mepedia pages a post rests on, as Mepedia's own chips that open them. A page this build can't name draws no chip, and with
 * no chip the label hangs over nothing, so nothing is drawn.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { PressableScale, Text } from "@/ui";
import { SubjectChip } from "../mepedia/noted/SubjectChips";
import { useMepediaSource } from "../mepedia/noted/use-noted";
import { usePage, usePages } from "../mepedia/pages/use-pages";
import type { Kind } from "../mepedia/types";

type Basis = readonly { kind: string; page?: string; place?: string }[];

export function WhyBasis({ basis }: { basis: Basis }) {
  const pages = useMepediaSource().pages;
  const known = usePages(pages).pages;
  const chips: { key: string; name: string; kind: Kind; page?: string }[] = [];
  for (const b of basis) {
    if (b.kind === "interest" && b.page !== undefined && known.some((each) => each.id === b.page && each.name !== "")) {
      chips.push({ key: `page-${b.page}`, name: "", kind: "interest", page: b.page });
    }
    if (b.kind === "local" && b.place !== undefined) chips.push({ key: `place-${b.place}`, name: b.place, kind: "place" });
  }
  if (chips.length === 0) return null;
  return (
    <View style={styles.because}>
      <Text variant="caption" color="secondary">
        <Trans>Because of</Trans>
      </Text>
      <View style={styles.chips}>
        {chips.map((c) => (
          <PageChip key={c.key} chip={c} pages={pages} />
        ))}
      </View>
    </View>
  );
}

function PageChip({ chip, pages }: { chip: { name: string; kind: Kind; page?: string }; pages: Parameters<typeof usePage>[0] }) {
  useLanguageUpdates();
  const entry = usePage(pages, chip.page);
  const name = chip.page === undefined ? chip.name : entry?.name;
  const kind = entry?.kind ?? chip.kind;
  if (name === undefined || name === "") return null;
  // a page opens only where this build has Mepedia
  if (chip.page === undefined || !RELEASE.tabs.mepedia) return <SubjectChip name={name} kind={kind} />;
  const page = chip.page;
  return (
    <PressableScale
      onPress={() => router.navigate(`/mepedia/${encodeURIComponent(page)}` as Href)}
      accessibilityRole="link"
      accessibilityLabel={t`Open ${name}`}
    >
      <SubjectChip name={name} kind={kind} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  because: { gap: 6, marginTop: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
