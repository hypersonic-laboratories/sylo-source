/**
 * What the press on the move to the cloud without the computer opens (./drop-ask.ts), before anything is signed: what becomes of the computer's
 * copy (core/home/copy.ts `dropWarning`), then the move, which goes on to the presence check, or Not now, which signs nothing. A sheet on the
 * phone, a dialog on a wide window, as Settings' other questions are (../shell/dialog.tsx); Escape, the backdrop and a swipe are Not now.
 *
 *   Move your Sylo to the cloud?
 *   Studio is online, so it sends everything to the cloud first. It deletes its copy only once the cloud has it all.
 *   [ Move to the cloud ]
 *   [ Not now ]
 *
 * Dev, in the sample-data build: /settings/pod?home=online&drop=ask opens it (`&home=offline` for the computer that isn't online).
 */
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import type { DropWarning } from "@/core/home/copy";
import { duration, haptic, ms } from "@/design";
import { Button, DeclineButton, lastWordsTogether, Text } from "@/ui";

import { ErrorLine } from "../parts";
import { SettingsDialog } from "../shell/dialog";

export function DropWarningSheet({ warning, onAccept, onCancel }: { warning: DropWarning; onAccept: () => void; onCancel: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const answered = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // the sheet fades (150 ms, every platform: the phone's sheet and its blurred backdrop never vanish in one frame), then the answer. It is not
  // a route (the page draws it while it asks), so this is useSheetClose's fade without the route's going
  const answer = (then: () => void) => {
    if (answered.current) return;
    answered.current = true;
    setLeaving(true);
    timer.current = setTimeout(then, ms(duration.quick));
  };
  const accept = () => {
    haptic("warning");
    answer(onAccept);
  };
  const cancel = () => answer(onCancel);

  // the safer answer has focus first on the web
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => (document.querySelector('[data-testid="drop-keep"]') as HTMLElement | null)?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  return (
    <SettingsDialog label={warning.title} leaving={leaving} onDismiss={cancel}>
      <View style={styles.head}>
        <Text variant="title.1" accessibilityRole="header">
          {warning.title}
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(warning.body)}
        </Text>
      </View>
      {warning.risk === undefined ? null : <ErrorLine text={warning.risk} style={styles.risk} />}
      <View style={styles.actions}>
        <Button label={warning.accept} variant="danger" onPress={accept} testID="drop-accept" />
        <DeclineButton label={warning.cancel} onPress={cancel} testID="drop-keep" />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
  // in line with the words above it, not inset as under a group
  risk: { marginHorizontal: 0, marginTop: 0 },
  actions: { gap: 10, marginTop: 4 },
});
