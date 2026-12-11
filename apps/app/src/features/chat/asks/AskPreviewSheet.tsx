/**
 * AskPreviewSheet: what an answered ask showed, read only, opened from its receipt (./preview.ts). The same head the card had (its clay picture and
 * Sylo's sentence), what you answered and when, then every row and its words in full.
 *
 *   ───
 *   (clay) Sylo drafted an email
 *          maya@example.com
 *   (✓ Approved and done.)  3:14 PM
 *   ┌────────────────────────────┐
 *   │ To        priya@example.com│
 *   │ Subject   Thursday's review│
 *   └────────────────────────────┘
 *   Hi Priya, …                       the whole of it, never cut
 *   [ Done ]
 *
 * - Nothing on it answers again: an answered ask is settled, and this is its record.
 * - One sheet for the chat, drawn only while a preview is open (`usePreviewSheet`).
 */
import { t } from "@lingui/core/macro";
import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { duration } from "@/design";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { SheetCard } from "@/ui/SheetParts";
import { unbroken } from "../cards/parts";
import { Receipt } from "../cards/Receipt";
import { closePreview, type OpenPreview, usePreviewSheet } from "./preview";
import { previewArt } from "./preview-art";

export function AskPreviewSheet() {
  const open = usePreviewSheet((s) => s.open);
  if (open === null) return null;
  return <Sheet key={`${open.text}:${open.at ?? 0}:${open.preview.title}`} open={open} />;
}

function Sheet({ open }: { open: OpenPreview }) {
  useLanguageUpdates();
  const [leaving, setLeaving] = useState(false);
  const leave = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(closePreview, duration.quick);
  };
  useEscape(true, leave);
  const { preview } = open;
  const art = previewArt(preview.art);
  return (
    <DetailSheet label={preview.title} leaving={leaving} onDismiss={leave} avoidKeyboard={false} maxWidth={480}>
      <View style={styles.head}>
        {art ? <Image source={art} style={styles.art} contentFit="contain" accessible={false} /> : null}
        <View style={styles.words}>
          <Text variant="headline" accessibilityRole="header">
            {preview.title}
          </Text>
          {preview.lead ? (
            <Text variant="footnote" color="tertiary">
              {preview.lead}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.answered}>
        <Receipt mark={open.mark} text={open.text} />
        {open.at === undefined ? null : (
          <Text variant="footnote" color="tertiary" style={styles.when}>
            {answeredAt(open.at, Date.now())}
          </Text>
        )}
      </View>
      {preview.rows.length > 0 ? (
        <SheetCard rows>
          {preview.rows.map((row, i) => (
            <View
              key={`${row.label}:${i}`}
              // the card draws the hairline between its rows
              style={styles.row}
              accessible
              accessibilityLabel={`${row.label}: ${row.value}`}
            >
              <Text variant="footnote" color="tertiary" style={styles.label}>
                {row.label}
              </Text>
              <View style={styles.value}>
                {/* a value of several lines (each part a routine reads) keeps a line each, and no line ends on one word */}
                {row.value.split("\n").map((line, j) => (
                  <Text key={`${j}:${line}`} variant="subheadline" lineBreakStrategyIOS="push-out">
                    {unbroken(line, true)}
                  </Text>
                ))}
              </View>
            </View>
          ))}
        </SheetCard>
      ) : null}
      {preview.body ? (
        <SheetCard>
          <Text variant="body" selectable>
            {preview.body}
          </Text>
        </SheetCard>
      ) : null}
      <Button label={t`Done`} variant="secondary" onPress={leave} haptic={null} />
    </DetailSheet>
  );
}

/** When it was answered: the time alone today, with the day before that. */
export function answeredAt(at: number, now: number): string {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return i18n.date(
    at,
    sameDay ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  art: { width: 44, height: 44 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  answered: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  when: { fontVariant: ["tabular-nums"] },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
  label: { width: 72 },
  value: { flex: 1, minWidth: 0, gap: 4 },
});
