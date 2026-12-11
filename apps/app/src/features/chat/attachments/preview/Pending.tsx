/**
 * What the file preview's page shows while its file is not there yet: bones in the shape of a document while it comes (the panel is open at once, with its
 * title, and fills in when the file arrives), or the words of why it could not come, with Try again where asking again can come out differently.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Skeleton, SkeletonText, Text } from "@/ui";
import { LoadBar, useAfter } from "./LoadBar";
import { SETTLE_MS } from "./loading";

/** The file is on its way, or it could not come. `onRetry` is given where the failure can pass. */
export type Pending =
  | { readonly phase: "loading"; readonly fraction?: number }
  | { readonly phase: "failed"; readonly words: string; readonly onRetry?: () => void };

export function PendingBody({ pending, name, onClose }: { pending: Pending; name: string; onClose: () => void }) {
  useLanguageUpdates();
  const late = useAfter(SETTLE_MS);
  if (pending.phase === "loading") {
    // nothing is drawn for the first moments: a file that comes at once opens on its own page, with no bones that show for a frame and go
    if (!late) return <View style={styles.page} testID="preview-loading" />;
    return (
      <View style={styles.page} testID="preview-loading">
        <View style={styles.bar}>
          <LoadBar fraction={pending.fraction} width={240} />
        </View>
        <Skeleton
          loading
          label={t`Opening ${name}`}
          bones={
            <View style={styles.bones}>
              <SkeletonText variant="body" lines={6} />
            </View>
          }
        >
          {null}
        </Skeleton>
      </View>
    );
  }
  return (
    <View style={styles.center}>
      <Text variant="body" color="secondary" align="center" testID="remote-file-failed">
        {pending.words}
      </Text>
      {pending.onRetry === undefined ? null : <Button label={t`Try again`} onPress={pending.onRetry} testID="remote-file-again" />}
      <Button variant="secondary" label={t`Close`} onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 20, paddingTop: 20 },
  bones: { gap: 10 },
  bar: { alignItems: "center", paddingBottom: 20 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, paddingHorizontal: 32 },
});
