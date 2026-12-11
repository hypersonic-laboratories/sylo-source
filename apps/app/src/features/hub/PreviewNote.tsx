/**
 * The note the first time a person adds an app from the Hub (./preview.ts): the app's one detail panel (@/ui/DetailSheet), a bottom sheet on a phone and a
 * small card on a wide window, which honours Reduce Motion, the theme and the text size as every sheet does.
 *
 *   Research preview
 *   Hub apps are new and may change. Tell us what breaks.
 *   ( Got it )
 *
 * The app is already added when it opens: the note asks nothing and holds nothing back. A screen reader hears its words as it comes up (./preview.ts).
 */
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { duration, ms } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, DetailSheet, Text } from "@/ui";

import { PREVIEW_LINES, useHubPreview } from "./preview";

/** The card's width on a wide window, and the sheet's cap on a phone: a two-line note needs no more. */
const WIDTH = 400;

export function PreviewNoteHost() {
  const open = useHubPreview((s) => s.open);
  return open ? <PreviewNote /> : null;
}

export function PreviewNote() {
  useLanguageUpdates();
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // one fade (`duration.quick`), then the note goes; a second press while it fades does nothing
  const close = () => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(() => useHubPreview.getState().dismiss(), ms(duration.quick));
  };
  return (
    <DetailSheet
      label={PREVIEW_LINES.tag}
      avoidKeyboard={false}
      leaving={leaving}
      maxWidth={WIDTH}
      onDismiss={close}
      header={
        <Text variant="title.2" accessibilityRole="header">
          {PREVIEW_LINES.tag}
        </Text>
      }
    >
      <View style={styles.body} testID="hub-preview-note">
        <Text variant="body" color="secondary">
          {PREVIEW_LINES.body}
        </Text>
        <Button label={PREVIEW_LINES.ok} testID="hub-preview-ok" onPress={close} />
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 18 },
});
