/**
 * One device's page (Settings → Devices → a device, a Mac or a web login): its icon, what it is, and what can be done with it. A long name
 * goes under the icon and the page is titled by what it is, as Apple's Settings does.
 *
 *   ┌ [📱] ──────────────────────────────────┐
 *   │ System          Android 17             │
 *   │ Last used       Now, on this device    │
 *   │ Where           San Francisco, CA      │
 *   ├────────────────────────────────────────┤
 *   │ Rename                                 │
 *   │ Remove from account                    │   asks first, in place, then for Face ID, a fingerprint or the passcode
 *   └────────────────────────────────────────┘
 *
 * A Mac adds Pause, Stop while it acts, and where it has them, Coding sessions; a web login says End this login. What each press asks of the
 * core is device-items.ts's; the page decides nothing. Once the device is gone from the list the page leaves to the list.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api/config";
import type { DevicesState } from "@/core/devices/use-devices";
import { useDevices, useFreshDevices } from "@/core/devices/use-devices";
import { radius, useTheme } from "@/design";
import { Note } from "@/features/hands/parts";
import { RemoteToggle } from "@/features/hands/RemoteRow";
import { isThisMac } from "@/features/hands/remote";
import { HANDS_HERE, useHands } from "@/features/hands/store";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Text } from "@/ui";
import { DeviceMark, MarkPlate } from "./DeviceMark";
import { openItem, RenameEditor } from "./DevicesScreen";
import { type DeviceItem, ITEM_WORDS } from "./device-items";
import { LockOutPanel, LockOutRow, useLockOut } from "./LockOut";
import { heldItem } from "./lock-out";
import { BLOCK_AIR, LEDE } from "./page-air";
import { ErrorLine, Group, PLATE_INSET, Row, SettingsPage } from "./parts";
import { useDeviceItems } from "./use-device-items";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ && MOCK ? (require("@/features/pairing/device-samples") as typeof import("@/features/pairing/device-samples")) : undefined;

/** A name longer than this is the page's first line under the icon, not its title. */
const LONG_NAME = 26;

export function DeviceScreen() {
  useLanguageUpdates();
  const { id } = useLocalSearchParams<{ id?: string }>();
  return MOCK ? <SampleDevice id={id} /> : <LiveDevice id={id} />;
}

function LiveDevice({ id }: { id: string | undefined }) {
  const core = useSession((s) => s.devices);
  useFreshDevices(core);
  return <DevicePage id={id} state={useDevices(core)} />;
}

function SampleDevice({ id }: { id: string | undefined }) {
  const params = useLocalSearchParams<{ state?: string }>();
  const now = useNow();
  return samples && <DevicePage id={id} state={samples.sampleDevices(samples.sampleChoice(params.state), now)} />;
}

const LIST = "/settings/devices" as Href;
const MACS_READ_MS = 2500;

function DevicePage({ id, state }: { id: string | undefined; state: DevicesState }) {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ confirm?: string; rename?: string }>();
  const { items } = useDeviceItems(
    state,
    __DEV__ ? { ...(params.confirm === "1" ? { asking: id ?? "" } : {}), ...(params.rename === "1" ? { renaming: id ?? "" } : {}) } : {},
  );
  const listed = items.all.find((each) => each.key === id || each.aliases?.includes(id ?? "") === true);
  // "Remove and lock out" removes the device this page is about: the page stays until the person has read how it went, and any new
  // recovery words, which are shown only once
  const [isHeld, setHeld] = useState(false);
  const last = useRef(listed);
  if (listed !== undefined) last.current = listed;
  const item = heldItem(listed, last.current, isHeld);
  const gone = state.state === "ready" && item === undefined;
  // a device removed or a login that left the list: there is nothing here any more. A Mac's page opened first (a reload, a link) waits a moment for
  // the Macs to be read before it decides the Mac is not there.
  useEffect(() => {
    if (!gone) return;
    const leave = () => (router.canGoBack() ? router.back() : router.replace(LIST));
    if (id?.startsWith("mac:") !== true) return leave();
    const timer = setTimeout(leave, MACS_READ_MS);
    return () => clearTimeout(timer);
  }, [gone, id]);
  if (item === undefined) {
    return (
      <SettingsPage title={t`Device`}>
        {state.state === "ready" ? null : (
          <Text variant="body" color="secondary" style={styles.reading}>
            <Trans>Reading your devices…</Trans>
          </Text>
        )}
      </SettingsPage>
    );
  }
  return <ItemPage item={item} state={state} onLocking={setHeld} />;
}

function ItemPage({ item, state, onLocking }: { item: DeviceItem; state: DevicesState; onLocking: (locking: boolean) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // "Remove and lock out" sits beside the plain removal of another phone or computer: it removes every other device, this one among them
  const locks = item.what === "device" && !item.isThis && item.main !== undefined;
  const lockOut = useLockOut(state, locks);
  const locking = locks && lockOut.snapshot.step !== "closed";
  useEffect(() => onLocking(locking), [locking, onLocking]);
  const long = item.name.length > LONG_NAME;
  const editing = item.rename?.editing;
  // the one switch for Remote lives on the page of this Mac, in the desktop app, where the person says yes
  const here = useHands((s) => HANDS_HERE && isThisMac(s.state, item));
  return (
    <SettingsPage title={long ? ITEM_WORDS.titleOf[item.what] : item.name}>
      <View style={styles.head}>
        <View style={[styles.bigPlate, { backgroundColor: colors.bg.sunken }]}>
          <DeviceMark kind={item.kind} size={30} tint={colors.text.secondary} />
        </View>
        {long ? (
          <Text variant="headline" align="center">
            {item.name}
          </Text>
        ) : null}
      </View>
      <Group>
        {item.facts.map((fact) => (
          <Row key={fact.label} title={fact.label} detail={fact.value} />
        ))}
      </Group>
      {[
        { title: ITEM_WORDS.logins, parts: (item.parts ?? []).filter((part) => part.kind !== "extension") },
        { title: ITEM_WORDS.extensions, parts: (item.parts ?? []).filter((part) => part.kind === "extension") },
      ].map(({ title, parts }) =>
        parts.length === 0 ? null : (
          <Group key={title} title={title} inset={PLATE_INSET}>
            {parts.map((part) => {
              const partName = part.name;
              return (
                <Row
                  key={part.key}
                  leading={<MarkPlate kind={part.kind} />}
                  title={part.name}
                  line={part.meta}
                  lineOne
                  chevron
                  onPress={() => openItem(part.key)}
                  accessibilityHint={t`Opens ${partName}`}
                />
              );
            })}
          </Group>
        ),
      )}
      {item.problem ? <ErrorLine text={item.problem} /> : null}
      {here ? (
        <>
          <Group plain>
            <RemoteToggle note="device" />
          </Group>
          <Note at="device" />
        </>
      ) : null}
      {locking ? (
        // Done closes the flow, which lets go of the page: its device is gone from the list, so the page leaves to the list as any removed one's does
        <LockOutPanel flow={lockOut.flow} snapshot={lockOut.snapshot} />
      ) : null}
      {item.actions.length > 0 && item.confirm === undefined && !editing && !locking ? (
        <Group plain {...(item.note ? { note: item.note } : {})}>
          {item.actions.map((action) => (
            <Row
              key={action.label}
              tone="action"
              title={action.label}
              onPress={action.press}
              busy={action.isBusy === true}
              {...(action.hint ? { accessibilityHint: action.hint } : {})}
              {...(action.label === ITEM_WORDS.codingSessions ? { chevron: true } : {})}
            />
          ))}
        </Group>
      ) : null}
      {locking ? null : item.confirm ? (
        <Group plain>
          <Row title={item.confirm.title} line={item.confirm.body} />
          <Row tone="danger" title={item.confirm.yes.label} onPress={item.confirm.yes.press} />
          <Row tone="action" title={item.confirm.no.label} onPress={item.confirm.no.press} />
        </Group>
      ) : editing ? null : item.rename || item.main ? (
        <Group plain {...(item.actions.length === 0 && item.note ? { note: item.note } : {})}>
          {item.rename ? <Row tone="action" title={item.rename.open.label} onPress={item.rename.open.press} /> : null}
          {item.main ? (
            <Row tone="danger" title={item.main.label} onPress={item.main.press} busy={item.main.isBusy === true} accessibilityHint={hintOf(item)} />
          ) : null}
        </Group>
      ) : null}
      {locks && !locking && item.confirm === undefined && !editing ? <LockOutRow flow={lockOut.flow} snapshot={lockOut.snapshot} /> : null}
      {editing ? <RenameEditor key={`${item.key}:name`} editing={editing} /> : null}
    </SettingsPage>
  );
}

/** A device's removal (a computer joined to its Mac included) asks for the person's presence after the question; the rest ask the question alone. */
function hintOf(item: DeviceItem): string {
  return item.what === "device" || item.aliases !== undefined ? t`Asks you first, then for Face ID, your fingerprint or your passcode.` : t`Asks you first`;
}

const styles = StyleSheet.create({
  reading: LEDE,
  head: { alignItems: "center", gap: 8, paddingBottom: 4, paddingTop: BLOCK_AIR },
  bigPlate: { width: 56, height: 56, borderRadius: radius.row, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
