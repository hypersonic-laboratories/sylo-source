/**
 * One event of the Activity log, opened: what happened, who did it, when (the full date and time), whether it went through, and what it touched
 * (a kind and a site). The shared detail panel (@/ui/DetailSheet) through Settings' dialog: a bottom sheet on the phone, a card on the web.
 * Route: /settings/activity-event?seq=<number in the log> (read from what the list holds, never carried in the address).
 *
 *   You added a login for example.com
 *   Today, 9:41 AM
 *   Who      You
 *   When     Tuesday, October 20, 2026 at 9:41 AM
 *   Result   Done
 *   Kind     Login
 *   Site     example.com
 *   Device   This device
 *   This record holds no passwords, card numbers or text. Only that it happened.
 *
 * Only what the event holds is shown: a line is left out when the event has none, an item's id is never shown, and the device is named in
 * plain words ("This device", its name in the person's device list, else "Another device"), never by its id. The time under the title is plain
 * text for every event: a decline is not an error.
 */
import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { MOCK } from "@/api";
import { useDevices } from "@/core/devices/use-devices";
import { duration, ms, useTheme } from "@/design";
import { clockNow } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Text } from "@/ui";

import { SettingsDialog } from "../shell/dialog";
import { ACTIVITY_WORDS, activityDetail, type KnownDevice } from "./model";
import { SAMPLE_KNOWN_DEVICES } from "./sample";
import { useActivity } from "./store";

const LIST = "/settings/activity";

/** The person's devices by name, for the Device line: the device list's own, or the sample's in the sample-data build. */
function useKnownDevices(): readonly KnownDevice[] {
  const listed = useDevices(useSession((s) => s.devices)).devices;
  return MOCK ? SAMPLE_KNOWN_DEVICES : listed;
}

export function ActivitySheet() {
  useLanguageUpdates();
  const name = useAgentName();
  const { seq } = useLocalSearchParams<{ seq?: string }>();
  const entries = useActivity((s) => s.entries);
  const status = useActivity((s) => s.status);
  const load = useActivity((s) => s.load);
  const devices = useKnownDevices();
  useEffect(() => {
    if (status === "idle") void load();
  }, [status, load]);
  const entry = entries.find((each) => String(each.seq) === seq);
  const [leaving, setLeaving] = useState(false);
  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    const go = () => {
      // a link straight to the sheet (the address bar, a reload) has nothing under it: the list takes its place
      if (router.canGoBack()) router.back();
      else router.replace(LIST as never);
    };
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };
  const detail = entry === undefined ? undefined : activityDetail(entry.event, clockNow(), devices, sentenceCase(name));
  return (
    <SettingsDialog label={detail?.title ?? t`Activity`} leaving={leaving} onDismiss={close} maxWidth={440}>
      {detail === undefined ? <Missing loading={status === "idle" || status === "loading"} /> : <Body detail={detail} />}
    </SettingsDialog>
  );
}

function Body({ detail }: { detail: ReturnType<typeof activityDetail> }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.body}>
      <View style={styles.head}>
        <Text variant="title.3" accessibilityRole="header" wholeWords>
          {detail.title}
        </Text>
        <Text variant="subheadline" color="secondary">
          {detail.when}
        </Text>
      </View>
      <View accessibilityRole="list">
        {detail.lines.map((line, index) => {
          const { label, value } = line;
          return (
            <View key={line.label}>
              {index > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
              <View style={styles.line} accessible accessibilityLabel={t`${label}: ${value}`}>
                <Text variant="subheadline" color="secondary" style={styles.label}>
                  {line.label}
                </Text>
                <Text variant="body" style={styles.value}>
                  {line.value}
                </Text>
              </View>
            </View>
          );
        })}
      </View>
      <Text variant="footnote" color="tertiary">
        {ACTIVITY_WORDS.safe}
      </Text>
    </View>
  );
}

function Missing({ loading }: { loading: boolean }) {
  useLanguageUpdates();
  return (
    <View style={styles.body} accessibilityLiveRegion="polite">
      <Text variant="title.3" accessibilityRole="header">
        {loading ? ACTIVITY_WORDS.loading : ACTIVITY_WORDS.none}
      </Text>
      {loading ? null : (
        <Text variant="subheadline" color="secondary">
          {ACTIVITY_WORDS.noneLine}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  head: { gap: 4 },
  line: { flexDirection: "row", alignItems: "baseline", gap: 12, paddingVertical: 11 },
  label: { width: 76 },
  value: { flex: 1 },
  hairline: { height: StyleSheet.hairlineWidth },
});
