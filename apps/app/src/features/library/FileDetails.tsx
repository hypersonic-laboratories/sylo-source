/**
 * A file's Details (the preview's bottom sheet on a phone, its docked panel on a wide window): its name, what it is, how big, where it lives, when it came and
 * changed, who can open it, where it came from. The same body in both; ./FilePreview.tsx places it.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { FactRows } from "./DetailsView";
import type { DriveTree } from "./drive-tree";
import { ItemSource } from "./ItemParts";
import { previewRows } from "./preview";
import type { LibraryItem } from "./types";

export function FileDetails({
  item,
  tree,
  now,
  appName,
  copying,
  onCopy,
  onGo,
}: {
  item: LibraryItem;
  tree: DriveTree;
  now: number;
  /** Set for a file in an app's own folder: it is looked at here and copied to the Drive, never deleted one by one. */
  appName?: string;
  copying: boolean;
  onCopy: () => void;
  onGo: (folder: string | null) => void;
}) {
  useLanguageUpdates();
  const title = item.title;
  const app = appName ?? "";
  return (
    <View style={styles.body}>
      <View style={styles.head}>
        <Text variant="title.3" numberOfLines={3} accessibilityRole="header" wholeWords>
          {title}
        </Text>
        <Text variant="subheadline" color="secondary">
          <Trans>Details</Trans>
        </Text>
      </View>
      <FactRows rows={previewRows(item, tree, now)} onGo={onGo} />
      <Section>
        <Trans>Where it came from</Trans>
      </Section>
      <ItemSource item={item} now={now} />
      {appName !== undefined ? (
        <>
          <Button label={t`Save a copy to Drive`} variant="secondary" loading={copying} onPress={onCopy} style={styles.gap} />
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
            {t`${app} keeps this file in its own folder. You can look at it and save a copy. Clear in Storage deletes it; removing the app can save it to your Drive first.`}
          </Text>
        </>
      ) : null}
    </View>
  );
}

function Section({ children }: { children: ReactNode }) {
  return (
    <Text variant="headline" accessibilityRole="header" style={styles.section}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  head: { gap: 2, marginBottom: 6 },
  section: { marginTop: 14 },
  gap: { marginTop: 14 },
});
