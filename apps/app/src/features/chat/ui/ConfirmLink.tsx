/**
 * Before a block opens a web page: the whole URL, its host in bold, then Open or Cancel (rule 269). A block is written by the model, and a
 * prompt-injected page could have it name any address, so no link in a block opens on a tap alone: the person sees exactly where it goes.
 *
 *   Open this link?
 *   ┌──────────────────────────────────────┐
 *   │ https://www.timeout.com/lisbon/rest… │   the full URL, wrapped, never cut; its host in the primary ink, the rest quieter
 *   └──────────────────────────────────────┘
 *   [               Open                  ]
 *   [              Cancel                 ]
 *
 * The app's one sheet (@/ui/DetailSheet): docked to the foot of a phone's window, a card in the middle of a wide one, so every short question in the
 * app moves alike. Escape, the backdrop and Cancel all keep the person where they are.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { duration, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, DetailSheet, Text } from "@/ui";
import { urlParts } from "./blocks";

export function ConfirmLink({ url, onOpen, onClose }: { url: string; onOpen: () => void; onClose: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [leaving, setLeaving] = useState(false);
  const { before, host, after } = urlParts(url);
  const leave = (then?: () => void) => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(() => {
      onClose();
      then?.();
    }, duration.quick);
  };
  return (
    <DetailSheet label={t`Open this link?`} leaving={leaving} onDismiss={() => leave()} maxWidth={440}>
      <View style={styles.body}>
        <Text variant="title.3" accessibilityRole="header">
          <Trans>Open this link?</Trans>
        </Text>
        <View style={[styles.url, { backgroundColor: colors.bg.sheetWell }]}>
          <Text variant="mono.small" color="tertiary" selectable style={styles.urlText} accessibilityLabel={url}>
            {before}
            <Text variant="mono.small" color="primary" style={styles.host}>
              {host}
            </Text>
            {after}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button label={t`Open`} onPress={() => leave(onOpen)} accessibilityHint={host ? t`Opens ${host} in the browser` : t`Opens the page in the browser`} />
          <DeclineButton label={t`Cancel`} onPress={() => leave()} />
        </View>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  url: { borderRadius: 14, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 12 },
  // a URL breaks anywhere rather than run off the sheet
  urlText: { lineHeight: typeScale["mono.small"].lineHeight + 2, wordBreak: "break-all" } as object,
  host: { fontWeight: "600" },
  actions: { gap: 8, marginTop: 4 },
});
