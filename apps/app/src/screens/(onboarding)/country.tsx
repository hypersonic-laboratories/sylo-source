/**
 * Country picker: the shared DetailSheet (@/ui) with its own list, presented from the phone step. Search by name, region code or calling code; Canada and
 * the United States first (plus the device's region), then everything A–Z. Picking writes the
 * onboarding store and closes the sheet; the phone step re-formats the digits it already has.
 *
 * Motion: the sheet's own (drag down or tap the grabber to close). The title and the search are pinned above the list; the list scrolls.
 * Dev: open it with /phone?state=picker (a sheet needs something to sit on).
 *
 * Composition: DetailSheet(header: Header(title, Done) · SearchField) > SectionList(rows)
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useMemo, useState } from "react";
import { SectionList, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, radius, typeScale, useTheme } from "@/design";
import { COUNTRIES, type Country, countryFor, flagOf, suggestedCountries } from "@/features/onboarding/phone/countries";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useOnboarding } from "@/state/onboarding";
import { DetailSheet, PressableScale, Text, useSheetClose } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";

const ROW = 52;

export default function CountrySheet() {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const { leaving, close } = useSheetClose();
  const selected = useOnboarding((s) => s.countryCode);
  const [query, setQuery] = useState("");

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^\+/, "");
    if (!q) {
      return [
        { title: t`Suggested`, data: suggestedCountries() },
        { title: t`All countries and regions`, data: COUNTRIES as Country[] },
      ];
    }
    const hits = COUNTRIES.filter((k) => k.name.toLowerCase().includes(q) || k.iso.toLowerCase() === q || k.dial.startsWith(q));
    return [{ title: hits.length ? t`Results` : "", data: hits }];
  }, [query]);

  const pick = (k: Country) => {
    useOnboarding.getState().set({ countryCode: k.iso });
    close();
  };

  const current = countryFor(selected);
  const typed = query.trim();

  const header = (
    <>
      <View style={styles.header}>
        <Text variant="title.2" accessibilityRole="header">
          <Trans>Country or region</Trans>
        </Text>
        <PressableScale onPress={() => close()} accessibilityLabel={t`Done`} haptic={undefined} containerStyle={styles.doneHit} style={styles.done}>
          <Text variant="headline" color="accent">
            <Trans>Done</Trans>
          </Text>
        </PressableScale>
      </View>

      <View style={[styles.search, { backgroundColor: c.bg.sheetWell }]}>
        <SymbolView name={{ ios: "magnifyingglass", android: "search", web: "search" }} size={16} tintColor={c.text.tertiary} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t`Search`}
          placeholderTextColor={c.text.tertiary}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          returnKeyType="search"
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          selectionColor={c.accent.solid}
          accessibilityLabel={t`Search countries`}
          style={[typeScale.body, styles.searchInput, { color: c.text.primary }]}
        />
      </View>
    </>
  );

  return (
    <DetailSheet label={t`Country or region`} leaving={leaving} onDismiss={() => close()} header={header} scroll={false} maxWidth={480}>
      {/* a list needs a height of its own: most of the window, the header pinned above it */}
      <View style={{ height: Math.round(Math.min(winH * 0.62, 640)) }}>
        <SectionList
          sections={sections}
          keyExtractor={(k, i) => `${k.iso}-${i}`}
          stickySectionHeadersEnabled={false}
          contentInsetAdjustmentBehavior={NEVER_INSET}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={20}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          renderSectionHeader={({ section }) =>
            section.title ? (
              <Text variant="footnote" color="tertiary" style={styles.sectionTitle} accessibilityRole="header">
                {section.title}
              </Text>
            ) : null
          }
          ListFooterComponent={
            sections[0].data.length === 0 ? (
              <Text variant="body" color="tertiary" style={styles.empty}>
                <Trans>No country matches “{typed}”. Try its name or calling code, like 44.</Trans>
              </Text>
            ) : undefined
          }
          renderItem={({ item }) => {
            const on = item.iso === current.iso;
            return (
              <PressableScale
                onPress={() => pick(item)}
                haptic="select"
                pressScale="pressLarge"
                accessibilityLabel={`${item.name}, plus ${item.dial}`}
                accessibilityState={{ selected: on }}
                style={styles.row}
              >
                <Text style={styles.flag} accessible={false}>
                  {flagOf(item.iso)}
                </Text>
                <Text variant="body" style={styles.name} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text variant="body" color="tertiary" style={styles.dial}>
                  +{item.dial}
                </Text>
                <View style={styles.check}>
                  {on ? (
                    <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={15} weight="semibold" tintColor={c.accent.solid} />
                  ) : null}
                </View>
              </PressableScale>
            );
          }}
        />
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
  },
  doneHit: { minWidth: layout.hit, minHeight: layout.hit, justifyContent: "center" },
  done: { paddingHorizontal: 12, minHeight: layout.hit, justifyContent: "center" },
  // on the title's and the rows' 24 pt edge: one left edge down the sheet (it sat 8 pt outside it)
  search: {
    height: 44,
    borderRadius: radius.row,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    paddingStart: 12,
    gap: 8,
    marginBottom: 8,
  },
  searchInput: { flex: 1, height: 44, paddingEnd: 8 },
  sectionTitle: { paddingHorizontal: layout.sheetPad, paddingTop: 16, paddingBottom: 6 },
  row: {
    minHeight: ROW,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: layout.sheetPad,
    gap: 12,
  },
  flag: { fontSize: typeScale["title.large"].fontSize, lineHeight: 30 },
  name: { flex: 1 },
  dial: { fontVariant: ["tabular-nums"] },
  check: { width: 18, alignItems: "flex-end" },
  empty: { paddingHorizontal: layout.sheetPad, paddingTop: 24 },
});
