/**
 * The linked computers and browsers your Sylo can use, each once, grouped by computer: the computer's own row with how it stands, and inside it the
 * browser it holds ("Chrome" in a Mac's, your Sylo's Browser in its cloud Computer). The words and the grouping are computers.ts's.
 *
 *   ┌──────────────────────────────────────┐
 *   │ (▭) Bison                ● Connected │
 *   │     (◎) Chrome           ● Connected │
 *   ├──────────────────────────────────────┤
 *   │ (▢) Dex’s Computer       ● Connected │
 *   │     (☁) Dex’s Browser    ● Ready     │
 *   └──────────────────────────────────────┘
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { ChromeMark } from "./ChromeMark";
import { type DevicePart, type DeviceRow, type Link, type TileTone, thisDevice } from "./computers";
import { MarkDisc } from "./parts";

const ICON: Record<DeviceRow["kind"], SymbolViewProps["name"]> = {
  mac: { ios: "desktopcomputer", android: "desktop_windows", web: "desktop_windows" },
  chrome: { ios: "desktopcomputer", android: "desktop_windows", web: "desktop_windows" },
  computer: { ios: "shippingbox", android: "deployed_code", web: "deployed_code" },
};
const CLOUD: SymbolViewProps["name"] = { ios: "cloud", android: "cloud", web: "cloud" };
const DISC = 36;
const GAP = 12;

export function LinkedComputers({ devices }: { devices: readonly DeviceRow[] }) {
  const { colors, elevation } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      {devices.map((device, at) => (
        <View key={device.id} style={[styles.device, at > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator } : null]}>
          <Row device={device} />
        </View>
      ))}
    </View>
  );
}

/** The dot before a state: the tile's colour for a task that runs there (amber needs you, blue yours, green working), else green while it can be used, grey while it can't. */
function StateDot({ link, tone }: { link: Link; tone?: TileTone }) {
  const { colors } = useTheme();
  const fill =
    tone === "needs"
      ? colors.status.warningSolid
      : tone === "yours"
        ? colors.accent.solid
        : tone === "working" || link === "on"
          ? colors.status.successSolid
          : colors.presence.offline;
  return <View style={[styles.dot, { backgroundColor: fill }]} />;
}

function Row({ device }: { device: DeviceRow }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View>
      <View
        style={[styles.head, device.disconnected ? styles.quiet : null]}
        accessible
        accessibilityLabel={`${device.title}. ${device.here === true ? t`${thisDevice()}. ` : ""}${device.state}`}
      >
        <MarkDisc size={DISC}>
          {device.kind === "chrome" && device.parts.length === 0 ? (
            <ChromeMark size={20} />
          ) : (
            <SymbolView name={ICON[device.kind]} size={18} weight="regular" tintColor={colors.text.secondary} />
          )}
        </MarkDisc>
        <Text variant="headline" wholeWords style={styles.name}>
          {device.title}
        </Text>
        <State link={device.link} word={device.state} tone={device.tone} />
      </View>
      {device.here === true ? (
        <Text variant="footnote" color="tertiary" style={styles.here}>
          {thisDevice()}
        </Text>
      ) : null}
      {device.parts.length > 0 ? (
        <View style={styles.parts}>
          {device.parts.map((part) => (
            <Part key={part.id} part={part} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function State({ link, word, tone }: { link: Link; word: string; tone?: TileTone }) {
  return (
    <View style={styles.state}>
      <StateDot link={link} tone={tone} />
      <Text variant="subheadline" color="secondary">
        {word}
      </Text>
    </View>
  );
}

function Part({ part }: { part: DevicePart }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View
      style={[styles.part, part.link === "off" ? styles.quiet : null]}
      accessible
      accessibilityLabel={t`${{ label: part.label }}. ${{ state: part.state }}`}
    >
      <View style={styles.partMark}>
        {part.kind === "chrome" ? <ChromeMark size={18} /> : <SymbolView name={CLOUD} size={16} weight="regular" tintColor={colors.text.secondary} />}
      </View>
      <Text variant="subheadline" wholeWords style={styles.name}>
        {part.label}
      </Text>
      <State link={part.link} word={part.state} tone={part.tone} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, overflow: "hidden" },
  device: { paddingHorizontal: 14, paddingVertical: 12 },
  quiet: { opacity: 0.8 },
  head: { flexDirection: "row", alignItems: "center", gap: GAP },
  name: { flex: 1, minWidth: 0 },
  state: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  dot: { width: 8, height: 8, borderRadius: radius.full },
  // inside a computer: indented to the name's column, so the browser reads as what the computer holds and never as a device beside it
  // under the name, in its column: which one in the list is the device in hand
  here: { marginTop: 2, marginLeft: DISC + GAP },
  parts: { marginTop: 10, marginLeft: DISC + GAP, gap: 10 },
  part: { flexDirection: "row", alignItems: "center", gap: 8 },
  partMark: { width: 20, alignItems: "center" },
});
