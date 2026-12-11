/**
 * Clear this app's data, asked first: the app's one detail panel (@/ui/DetailSheet), a bottom sheet on a phone and a card on a wide window.
 *
 *   Clear data for Price Watch?
 *   Its files, saved items and settings are deleted from your Drive. This can't be undone.
 *   [P] Price Watch · 214 MB
 *   ( Clear data )      ( Cancel )
 *
 * Clearing deletes what the app keeps; the app starts empty the next time it runs. Where this Sylo cannot clear (the live build before the folder is
 * served) the screens never open it.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { refreshStorage } from "@/core/files/storage";
import { duration, ms } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, SheetCard, Text } from "@/ui";
import { librarySource } from "../source";
import { itemCount, nameAndSize, sizeOf } from "../words";
import type { AppRow } from "./model";
import { AppTile } from "./parts";

export function ClearSheet({ row, onClose, onCleared }: { row: AppRow; onClose: () => void; onCleared: (freed: number) => void }) {
  useLanguageUpdates();
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // the sheet fades (one beat), then it is let go
  const close = (then?: () => void) => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(() => {
      onClose();
      if (then) requestAnimationFrame(then);
    }, ms(duration.quick));
  };
  const clear = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const done = await librarySource.clearApp?.(row.id);
    if (!done) {
      setBusy(false);
      setFailed(true);
      return;
    }
    await refreshStorage(() => librarySource.usage());
    close(() => onCleared(done.freed));
  };
  const name = row.name;
  const question = t`Clear data for ${name}?`;
  const facts = `${itemCount(row.count)}, ${sizeOf(row.total)}`;
  return (
    <DetailSheet
      label={question}
      avoidKeyboard={false}
      leaving={leaving}
      onDismiss={() => close()}
      header={
        <Text variant="title.2" accessibilityRole="header">
          {question}
        </Text>
      }
    >
      <View style={styles.body}>
        <Text variant="body" color="secondary">
          <Trans>Its files, saved items and settings are deleted from your Drive. This can't be undone.</Trans>
        </Text>
        <SheetCard>
          <View style={styles.facts} accessible accessibilityLabel={nameAndSize(row.name, facts)}>
            <AppTile name={row.name} id={row.id} size={36} />
            <View style={styles.flex}>
              <Text variant="subheadline.strong">{row.name}</Text>
              <Text variant="footnote" color="secondary" style={styles.tabular}>
                {facts}
              </Text>
            </View>
          </View>
        </SheetCard>
        {failed ? (
          <Text variant="footnote" accessibilityRole="alert" color="danger">
            <Trans>Couldn't clear it. Nothing was deleted.</Trans>
          </Text>
        ) : null}
        <View style={styles.acts}>
          <Button label={t`Clear data`} variant="danger" loading={busy} onPress={() => void clear()} />
          <Button label={t`Cancel`} variant="ghost" onPress={() => close()} />
        </View>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
  facts: { flexDirection: "row", alignItems: "center", gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  acts: { gap: 8 },
});
