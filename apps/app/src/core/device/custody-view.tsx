import { useLingui as useLanguage } from "@lingui/react";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import { RADIUS, SPACE } from "../theme/tokens.ts";
import { Text } from "../ui/text.tsx";
import type { Custody } from "./app-device.ts";
import { custodyWords } from "./custody-words.ts";
import { devicePlatform } from "./enroll.ts";

/** Where a device's custody is read from: recovery has it on a build with a backend. */
export interface CustodySource {
  custody?(): Promise<Custody | undefined>;
}

/** This device's keys as a tester reads them (custody-words.ts): nothing until they're known, and nothing where it can't say. */
export function DeviceCustody({ source }: { readonly source: CustodySource | undefined }) {
  useLanguage();
  const { colors } = useTheme();
  const [known, setKnown] = useState<Custody | undefined>(undefined);

  useEffect(() => {
    const read = source?.custody?.();
    if (read === undefined) {
      return;
    }
    let isLive = true;
    read.then(
      (custody) => {
        if (isLive) {
          setKnown(custody);
        }
      },
      () => undefined,
    );
    return () => {
      isLive = false;
    };
  }, [source]);

  if (known === undefined) {
    return null;
  }
  const words = custodyWords(known, devicePlatform(Platform.OS));
  const said = [words.title, words.keys, words.approvals, ...(words.move === undefined ? [] : [words.move])].join(" ");
  return (
    <View style={[styles.box, { borderColor: colors.border }]} accessible accessibilityLabel={said}>
      <Text variant="subheadMedium">{words.title}</Text>
      <Text variant="footnote" color="muted">
        {words.keys}
      </Text>
      <Text variant="footnote" color="muted">
        {words.approvals}
      </Text>
      {words.move === undefined ? null : (
        <Text variant="footnote" color="muted">
          {words.move}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: SPACE.xs, borderWidth: 1, borderRadius: RADIUS.md, padding: SPACE.md },
});
