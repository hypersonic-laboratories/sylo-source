/**
 * "Include what was sent" on the report sheet, and under it what that is: every item that goes, with who sent it, when, and its words, in a list that scrolls. While
 * they are read, and where they can't be, one line says the report goes without them.
 */
import { useEffect } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import type { ReportItem } from "@/core/people/report-items";
import { announce, radius, useTheme } from "@/design";
import { Note } from "@/features/chat/cards/parts";
import { ErrorLine, ToggleRow } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { REPORT_PERSON_WORDS } from "./report";
import type { ReportItemsState } from "./report-items";
import { headOf, timeOf } from "./requests/request-words";

/**
 * `name`: the person's own name for whom they report; none for someone who isn't a contact any more. `title` and `line` name the switch and say what goes, a
 * card's words unless given.
 */
export function ReportItems({
  store,
  name,
  disabled,
  title = REPORT_PERSON_WORDS.include(),
  line = REPORT_PERSON_WORDS.includeLine(),
}: {
  store: StoreApi<ReportItemsState>;
  name: string | undefined;
  disabled: boolean;
  title?: string;
  line?: string;
}) {
  useLanguageUpdates();
  const { on, read, turn, again } = useStore(store);
  const said = read === undefined ? undefined : read.ok ? REPORT_PERSON_WORDS.items() : REPORT_PERSON_WORDS.noItems();
  useEffect(() => {
    announce(said, read?.ok === false ? { shownIn: "alert" } : {});
  }, [said, read]);
  return (
    <View style={styles.all}>
      <ToggleRow title={title} line={line} value={on} onChange={turn} disabled={disabled} />
      {on && read === undefined ? (
        <View accessibilityLiveRegion="polite">
          <Note tone="secondary" text={REPORT_PERSON_WORDS.loadingItems()} />
        </View>
      ) : null}
      {on && read?.ok === false ? (
        <View style={styles.failed}>
          <ErrorLine text={REPORT_PERSON_WORDS.noItems()} />
          <Button size="card" variant="secondary" block={false} label={REPORT_PERSON_WORDS.again()} onPress={again} disabled={disabled} haptic={null} />
        </View>
      ) : null}
      {on && read?.ok === true ? (
        <>
          <Items items={read.items} name={name} />
          {read.short ? <Note tone="secondary" text={REPORT_PERSON_WORDS.short()} /> : null}
        </>
      ) : null}
    </View>
  );
}

function Items({ items, name }: { items: readonly ReportItem[]; name: string | undefined }) {
  const { colors } = useTheme();
  const now = Date.now();
  const them = headOf({ way: "in", name });
  return (
    <ScrollView
      // reached by Tab in a browser, so the keys scroll it
      tabIndex={0}
      accessibilityLabel={REPORT_PERSON_WORDS.items()}
      nestedScrollEnabled
      persistentScrollbar
      style={[styles.list, { backgroundColor: colors.bg.sunken }]}
      contentContainerStyle={styles.items}
      testID="report-items"
    >
      {items.map((item) => (
        <View key={item.signed} style={styles.item}>
          <Text variant="footnote" color="secondary">
            <Text variant="footnote" style={styles.who}>
              {item.mine ? REPORT_PERSON_WORDS.mine() : them}
            </Text>
            {` · ${timeOf(item.at, now)}`}
          </Text>
          <Text variant="subheadline" selectable>
            {wordsOf(item)}
          </Text>
        </View>
      ))}
    </ScrollView>
  );
}

function wordsOf({ says }: ReportItem): string {
  if ("text" in says) return says.text;
  return says.did === "on_it" ? REPORT_PERSON_WORDS.onIt() : REPORT_PERSON_WORDS.seen();
}

const styles = StyleSheet.create({
  all: { gap: 10 },
  failed: { gap: 8, alignItems: "flex-start" },
  // tall enough that the next row shows cut off under four short ones, so the list reads as one that scrolls
  list: { maxHeight: 262, flexGrow: 0, borderRadius: radius.row, borderCurve: "continuous" },
  items: { padding: 14, gap: 14 },
  item: { gap: 2 },
  who: { fontWeight: "600" },
});
