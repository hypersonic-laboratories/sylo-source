/**
 * About Sylo: the brand, the version, the credits and notices for what ships inside the
 * app that isn't ours (CREDITS.md at the repo root holds the same, with links), and the open-source
 * licences of every production dependency and of the crypto core's crates (./open-source.ts). The
 * Apache-2.0 NOTICEs travel with the app, so they're shown here, not only in the repo.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { MOCK } from "@/api/config";
import { useTheme } from "@/design";
import { UpdatesGroup } from "@/features/update/UpdatesGroup";
import { count } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/Provider";
import { clipAssets } from "@/presence/clips";
import { Text } from "@/ui";
import { openSite } from "./links";
import { OPEN_SOURCE } from "./open-source";
import { BLOCK_AIR } from "./page-air";
import { Group, Row, SettingsPage } from "./parts";
import { DesktopUpdatesGroup } from "./UpdateRow";
import { VERSION } from "./words";

/**
 * What ships inside the app and isn't an npm dependency (CREDITS.md, in short). A notice names code
 * that is in THIS binary: `only` limits it to the platforms that ship it (the Android glass code is not
 * in the iPhone app, and the iPhone app must not credit it: App Store 2.3.10).
 */
const notices = (): { what: string; text: string; only?: readonly (typeof Platform.OS)[] }[] => [
  {
    only: ["android"],
    what: t`The Android glass lens`,
    text: t`Adapted from AndroidLiquidGlass by Kyant (Copyright 2025 Kyant), licensed under the Apache License, Version 2.0. The file states the changes.`,
  },
  {
    only: ["android"],
    what: t`The Android glass recording`,
    text: t`Follows the recording technique of BlurView 3 by Dmytro Saviuk (Apache License, Version 2.0) and mirrors expo-blur’s target view (Copyright 650 Industries, Inc., MIT License).`,
  },
  // MPL-2.0 asks that whoever has the app is told where the source of these files is: each one's line in the list is its source, at this version
  {
    only: ["ios", "android"],
    what: t`Sylo’s encryption on phones`,
    text: t`Uses uniffi, uniffi-bindgen-react-native and @ubjs/core, unchanged, under the Mozilla Public License, Version 2.0. To get their source code, open each one in the open-source licences below.`,
  },
  // the photos are on Mepedia's sample pages, which only the sample-data build draws: a build with a backend lists the person's own
  // notes, and has no sample photo to give notice of
  ...(MOCK
    ? [
        {
          what: t`The sample photos in Mepedia`,
          text: t`Sylo’s own created examples from the sylo.im Mepedia demo, not anyone’s private data.`,
        },
      ]
    : []),
];

export function AboutScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const shown = notices().filter((n) => !n.only || n.only.includes(Platform.OS));
  const [open, setOpen] = useState(false);
  return (
    <SettingsPage title={t`About Sylo`} footer={MOCK ? t`A preview of Sylo, so you can see how it will work.` : undefined}>
      <View style={styles.hero} accessible accessibilityLabel={t`Sylo, version ${VERSION}`}>
        {/* the brand: the same hedgehog Arrival opens with, in the same round frame */}
        <View style={[styles.mark, { backgroundColor: colors.bg.sunken, borderColor: colors.separator }]}>
          <Image source={clipAssets.idle.still} style={styles.markImage} contentFit="cover" accessible={false} />
        </View>
        <Text variant="title.2">
          <Trans>Sylo</Trans>
        </Text>
        <Text variant="subheadline" color="secondary" style={styles.tabular}>{t`Version ${VERSION}`}</Text>
      </View>
      <UpdatesGroup />
      <DesktopUpdatesGroup />
      {shown.length ? (
        <Group title={t`Credits and notices`} plain>
          {shown.map((n) => {
            const { what, text } = n;
            return (
              <View key={n.what} style={styles.notice} accessible accessibilityLabel={t`${what}. ${text}`}>
                <Text variant="body">{n.what}</Text>
                {/* whole words: a notice names its source exactly, and at AX5 "AndroidLiquidGlass" broke inside itself */}
                <Text variant="footnote" color="secondary" selectable wholeWords>
                  {n.text}
                </Text>
              </View>
            );
          })}
        </Group>
      ) : null}
      <Group title={t`Open source`} plain>
        <Row
          title={t`Open-source licences`}
          detail={count(OPEN_SOURCE.length)}
          expanded={open}
          onPress={() => setOpen((o) => !o)}
          accessibilityHint={open ? t`Hides the list` : t`Shows what Sylo is built with`}
        />
        {open
          ? OPEN_SOURCE.map((l) => (
              <Row key={`${l.name} ${l.version}`} title={l.name} line={`${l.license} · ${l.version}`} external onPress={() => openSite(l.url)} />
            ))
          : null}
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", paddingTop: BLOCK_AIR, paddingBottom: 4, gap: 6 },
  mark: { width: 72, height: 72, borderRadius: 36, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  markImage: { width: "100%", height: "100%" },
  tabular: { fontVariant: ["tabular-nums"] },
  notice: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
});
