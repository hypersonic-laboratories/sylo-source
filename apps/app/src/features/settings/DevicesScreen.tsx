/**
 * Devices (Settings → Devices): the phones, computers and Macs on your account, and the browsers you logged in to your Sylo. This device is
 * its own block at the top; the others follow, new ones first and then by when each was last used; a row says one short line and opens the
 * device's own page (DeviceScreen.tsx), where its facts, Rename and Remove are, so nothing on a row can wrap or collide.
 *
 *   Phones, computers, the browsers signed in to Sylo on the web, and Chrome extensions.
 *   ┌ [📱] Galaxy Z Fold8 Ultra ──────────────────── › ┐   This device
 *   │      Android 17 · San Francisco                   │
 *   └───────────────────────────────────────────────────┘
 *   OTHER DEVICES
 *   ┌ [💻] Bison ─────────────────────────────────── › ┐   one entry for a Mac: the Mac and the app on it
 *   │      On · San Francisco                           │
 *   │ [📱] Motorola razr fold 2026 ───────────────── › │
 *   │      Yesterday · San Francisco                    │
 *   └───────────────────────────────────────────────────┘
 *   SIGNED IN ON THE WEB
 *   ┌ [Chrome] Sylo on the web · Chrome on Mac ───── › ┐
 *   │      Open now · Ends in 29 days                   │
 *   └───────────────────────────────────────────────────┘
 *   CHROME EXTENSIONS                                      only those on no computer above
 *   ┌ [puzzle] Chrome extension on Studio ────────── › ┐
 *   └───────────────────────────────────────────────────┘
 *   Add a device · Sign out of this device
 *
 * What each row says and what each press asks of the core is device-items.ts's view of `useDevices` and the Macs; this draws it. A device added
 * or a browser logged in since this one last showed the list is marked "New" until the page is left. Read from the signed list this device
 * holds, read again each time the page opens, and told at once when this device approves a device or a browser, and by your Sylo when
 * another one does.
 *
 * Sample-data build, dev only: the page in each of the core's states (?state=, features/pairing/device-samples.ts) and with sample Macs
 * (?macs=, features/yourmac/devSample.ts; `?state=machine&macs=bison` is a Mac joined to its device).
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api/config";
import type { DevicesState } from "@/core/devices/use-devices";
import { useDevices, useFreshDevices } from "@/core/devices/use-devices";
import { RENAME_WORDS } from "@/core/devices/words";
import { waitingRoutines } from "@/core/rotation/after";
import { AFTER_WORDS, REMOVED_LOCK_WORDS } from "@/core/rotation/words";
import { radius, useTheme } from "@/design";
import type { DeviceListView, RenameView } from "@/features/pairing/device-list";
import { useNow } from "@/features/things/useNow";
import { useKeyPage } from "@/features/web-device/use-key-page";
import { WEB_KEY_WORDS } from "@/features/web-device/words";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Field, PressableScale, Text } from "@/ui";
import { DeviceMark, MarkPlate } from "./DeviceMark";
import { type DeviceItem, factLabel, ITEM_WORDS, type Mark } from "./device-items";
import { LockOutPanel, LockOutRow, NewWords, useLockOut } from "./LockOut";
import { LEDE } from "./page-air";
import { ErrorLine, Group, GroupTitle, PLATE_INSET, Row, SettingsPage, TextAction } from "./parts";
import type { HeaderAction } from "./SettingsHeader";
import { useSettingsShell } from "./shell/context";
import { TalkNotice } from "./TalkNotice";
import { useDeviceItems } from "./use-device-items";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ && MOCK ? (require("@/features/pairing/device-samples") as typeof import("@/features/pairing/device-samples")) : undefined;

const CHEVRON = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" } as const;
const PLUS = { ios: "plus", android: "add", web: "add" } as const;

// the web's wide Settings is an overlay over the app: the add page opens inside it, as the Devices page does, not under it
const ADD = "/pairing/add" as Href;
const ADD_IN_SETTINGS = "/settings/add-device" as Href;

/** Devices' own act, at its header's end: "+" adds a device. */
function useAddDevice(): HeaderAction {
  const wide = useSettingsShell().wide;
  return {
    icon: PLUS,
    label: t`Add a device`,
    onPress: () => router.push(wide ? ADD_IN_SETTINGS : ADD),
    testID: "devices-add",
  };
}

/** The page of the device, Mac or login `key`. */
export function openItem(key: string): void {
  router.push({ pathname: "/settings/device/[id]", params: { id: key } } as Href);
}

export function DevicesScreen() {
  useLanguageUpdates();
  return MOCK ? <SampleDevices /> : <LiveDevices />;
}

function LiveDevices() {
  const core = useSession((s) => s.devices);
  // read as the page opens and every few seconds while it is open, so a removal or an ending on another device is on it
  useFreshDevices(core);
  return <DevicesPage state={useDevices(core)} />;
}

function SampleDevices() {
  const params = useLocalSearchParams<{ state?: string }>();
  const now = useNow();
  const state = useMemo(() => samples?.sampleDevices(samples.sampleChoice(params.state), now), [params.state, now]);
  return state && <DevicesPage state={state} />;
}

/** What is new on the list is marked on its row while the page is open, and is old once the person leaves it. */
function useSeenOnLeave(view: DeviceListView) {
  const seen = useRef<(ids: readonly string[]) => void>(undefined);
  // only what was new as the list first showed: one that arrives while the page is open is still new on the next look
  const shown = useRef<readonly string[]>(undefined);
  seen.current = view.state === "ready" ? view.seen : undefined;
  if (view.state === "ready" && shown.current === undefined) {
    shown.current = view.fresh;
  }
  useFocusEffect(useCallback(() => () => seen.current?.(shown.current ?? []), []));
}

function DevicesPage({ state }: { state: DevicesState }) {
  useLanguageUpdates();
  const add = useAddDevice();
  const { items } = useDeviceItems(state);
  const { view } = items;
  useSeenOnLeave(view);
  switch (view.state) {
    case "loading":
      return (
        <SettingsPage title={ITEM_WORDS.title} action={add}>
          <Lede text={view.line} live />
          <AddGroup />
        </SettingsPage>
      );
    case "failed":
      // the page around it stays: the person can still add a device or sign out, and try the read again
      return (
        <SettingsPage title={ITEM_WORDS.title} action={add}>
          <Lede text={view.line} />
          <Group plain>
            <Row tone="action" title={view.retry.label} onPress={view.retry.press} />
          </Group>
          <AddGroup />
        </SettingsPage>
      );
    case "unavailable":
      return (
        <SettingsPage title={ITEM_WORDS.title}>
          <Lede text={view.line} />
          {/* a browser signed in as a companion lists no devices, and is the one place its own key page is joined from */}
          <ThisComputerKey />
          {items.others.length > 0 ? <Others items={items.others} /> : null}
          <Group plain>
            <Row tone="action" title={view.retry.label} onPress={view.retry.press} />
          </Group>
          <AddGroup canAdd={false} />
        </SettingsPage>
      );
    case "removed":
      return (
        <SettingsPage title={view.title}>
          <Lede text={view.body} />
          {view.canLockOut ? <RemovedLockOut state={state} /> : null}
          {view.kept ? (
            <>
              <Lede text={view.kept.line} />
              <Group plain>
                <Row tone="action" title={view.kept.retry.label} onPress={view.kept.retry.press} />
              </Group>
            </>
          ) : view.erase ? (
            <Group plain>
              <Row tone="danger" title={view.erase.label} onPress={view.erase.press} busy={view.erase.isBusy} />
            </Group>
          ) : (
            <Text variant="body" style={styles.lede}>
              {view.erased}
            </Text>
          )}
        </SettingsPage>
      );
    default:
      break;
  }
  return (
    <SettingsPage title={ITEM_WORDS.title} action={add}>
      <Lede text={ITEM_WORDS.lede} />
      {items.problem ? <ErrorLine text={items.problem} style={styles.problem} /> : null}
      <TalkNotice state={state} />
      {state.rotated === undefined ? null : <AfterLockOut rotated={state.rotated} onDismiss={() => state.dismissRotated()} onSeen={() => state.seenWords()} />}
      {items.mine ? <ThisDevice item={items.mine} /> : null}
      <ThisComputerKey />
      {items.others.length > 0 ? <Others items={items.others} /> : null}
      {items.logins.length === 0 ? (
        <>
          <GroupTitle>{ITEM_WORDS.logins}</GroupTitle>
          <Text variant="footnote" color="tertiary" style={styles.none}>
            {ITEM_WORDS.noLogins}
          </Text>
        </>
      ) : (
        <Group title={ITEM_WORDS.logins} inset={PLATE_INSET} note={ITEM_WORDS.loginsNote}>
          {items.logins.map((item) => (
            <ItemRow key={item.key} item={item} />
          ))}
        </Group>
      )}
      {items.extensions.length > 0 ? (
        <Group title={ITEM_WORDS.extensions} inset={PLATE_INSET} note={ITEM_WORDS.extensionsNote}>
          {items.extensions.map((item) => (
            <ItemRow key={item.key} item={item} />
          ))}
        </Group>
      ) : null}
      <AddGroup />
    </SettingsPage>
  );
}

/**
 * On a phone another device removed, before anything is erased: its owner locks the other devices out from here, with its own trusted key
 * or the recovery words (crypto objects spec, rules 331 and 343). Where this phone can't, the line says why and nothing is offered.
 */
function RemovedLockOut({ state }: { state: DevicesState }) {
  useLanguageUpdates();
  const { flow, snapshot } = useLockOut(state, true);
  if (snapshot.step !== "closed") return <LockOutPanel flow={flow} snapshot={snapshot} />;
  if (snapshot.standing?.can !== true) return null;
  return (
    <>
      <Lede text={REMOVED_LOCK_WORDS.lede} />
      <LockOutRow flow={flow} snapshot={snapshot} label={REMOVED_LOCK_WORDS.action} />
    </>
  );
}

const NO_CHAT = (): (() => void) => () => undefined;

/**
 * What "Remove and lock out" from this device ended, until the person puts it away (core/rotation/after.ts): the routines that wait for
 * their OK again, each signed again with the check a routine's edit asks; that the other devices pair again; and that computers and
 * browsers need linking again, both from this page.
 */
function AfterLockOut({ rotated, onDismiss, onSeen }: { rotated: NonNullable<DevicesState["rotated"]>; onDismiss: () => void; onSeen: () => void }) {
  useLanguageUpdates();
  const chat = useSession((s) => s.chat);
  const routines = useSession((s) => s.routines);
  const listed = useSyncExternalStore(
    chat?.subscribe ?? NO_CHAT,
    () => chat?.getSnapshot().routines?.routines,
    () => undefined,
  );
  const waiting = waitingRoutines(listed);
  const [isAsking, setAsking] = useState(false);
  const approve = async () => {
    if (isAsking || routines === undefined) return;
    setAsking(true);
    // one after the other: each asks the person, and a check dismissed leaves the rest for another press
    for (const each of waiting) {
      const signed = await routines.edit(each.routine, { replaces: each.root, schedule: each.schedule }).catch(() => undefined);
      if (signed?.outcome !== "done") break;
    }
    setAsking(false);
  };
  return (
    <Group title={AFTER_WORDS.title} note={`${AFTER_WORDS.devices} ${AFTER_WORDS.links}`}>
      {rotated.words === undefined ? null : (
        <View style={styles.afterWords}>
          <NewWords words={rotated.words} note={AFTER_WORDS.wordsNote} />
        </View>
      )}
      {rotated.words === undefined ? null : <Row tone="action" title={AFTER_WORDS.wordsSeen} onPress={onSeen} />}
      {rotated.wordsLost === true ? (
        <Row title={AFTER_WORDS.wordsLost} action={{ label: AFTER_WORDS.wordsRemake, onPress: () => router.push("/settings/recovery-words" as Href) }} />
      ) : null}
      {waiting.length > 0 ? (
        <Row
          title={AFTER_WORDS.routines(waiting.length)}
          action={{
            label: isAsking ? AFTER_WORDS.approving : AFTER_WORDS.approve,
            onPress: () => void approve(),
            hint: AFTER_WORDS.approveHint,
            busy: isAsking,
            disabled: routines === undefined,
          }}
        />
      ) : null}
      {/* new words still on screen are put away by saying they are saved, never by the card's own Got it */}
      {rotated.words === undefined ? <Row tone="action" title={AFTER_WORDS.dismiss} onPress={onDismiss} /> : null}
    </Group>
  );
}

/**
 * This browser's key page (web only; features/web-device): the one row that lets this computer sign in to sites for you without your phone. Set up
 * once with the phone's approval; then locked or unlocked, and it unlocks with the computer's own Touch ID, Windows Hello or passkey. Where it cannot
 * be offered (a shared computer, no platform authenticator, a browser without PRF) and none is set up, nothing is shown: no disabled row.
 */
function ThisComputerKey() {
  useLanguageUpdates();
  const key = useKeyPage();
  const working = key.panel !== undefined;
  let row: ReactNode = null;
  if (key.state === "joining" || key.panel === "join") {
    row = <Row title={WEB_KEY_WORDS.joiningTitle} line={WEB_KEY_WORDS.joiningLine} busy />;
  } else if (key.state === "empty" && key.offer) {
    row = (
      <Row title={WEB_KEY_WORDS.offerTitle} line={WEB_KEY_WORDS.offerLine} action={{ label: WEB_KEY_WORDS.offerAction, onPress: key.join, busy: working }} />
    );
  } else if (key.state === "locked") {
    row = <Row title={WEB_KEY_WORDS.readyTitle} line={WEB_KEY_WORDS.lockedLine} action={{ label: WEB_KEY_WORDS.unlock, onPress: key.unlock, busy: working }} />;
  } else if (key.state === "unlocked") {
    row = <Row title={WEB_KEY_WORDS.readyTitle} line={WEB_KEY_WORDS.unlockedLine} action={{ label: WEB_KEY_WORDS.lock, onPress: key.lock }} />;
  }
  if (row === null && key.problem === undefined) return null;
  return (
    <>
      {row === null ? null : <Group plain>{row}</Group>}
      {key.problem === undefined ? null : <ErrorLine text={key.problem} style={styles.problem} />}
    </>
  );
}

function Lede({ text, live = false }: { text: string; live?: boolean }) {
  useLanguageUpdates();
  return (
    <Text variant="body" color="secondary" style={styles.lede} {...(live ? { accessibilityLiveRegion: "polite" as const } : {})}>
      {text}
    </Text>
  );
}

function Others({ items }: { items: readonly DeviceItem[] }) {
  useLanguageUpdates();
  return (
    <Group title={ITEM_WORDS.others} inset={PLATE_INSET}>
      {items.map((item) => (
        <ItemRow key={item.key} item={item} />
      ))}
    </Group>
  );
}

/** The row's tile, with an accent dot on it while the device or browser is new: the row's line says "New" for what the dot shows. */
export function Lead({ kind, isNew }: { kind: Mark; isNew: boolean }) {
  const { colors } = useTheme();
  return (
    <View>
      <MarkPlate kind={kind} />
      {isNew ? <View style={[styles.dot, { backgroundColor: colors.accent.solid, borderColor: colors.bg.surface }]} /> : null}
    </View>
  );
}

/** One device, Mac or login: its name, one short line, and a chevron to its page. A long name is cut at two lines, never mid-word beside a button. */
function ItemRow({ item }: { item: DeviceItem }) {
  useLanguageUpdates();
  const itemName = item.name;
  return (
    <Row
      leading={<Lead kind={item.kind} isNew={item.isNew} />}
      title={item.name}
      titleLines={{ max: 2, reserve: false }}
      line={item.meta}
      lineOne
      chevron
      onPress={() => openItem(item.key)}
      accessibilityHint={t`Opens ${itemName}`}
    />
  );
}

/** This device, on its own: a card above the rest. */
function ThisDevice({ item }: { item: DeviceItem }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const system = item.facts.find((fact) => fact.label === factLabel.system() || fact.label === factLabel.type())?.value;
  const itemName = item.name;
  const mineWord = ITEM_WORDS.mine;
  const where = item.facts.find((fact) => fact.label === factLabel.where())?.value;
  return (
    <View style={styles.heroWrap}>
      <PressableScale
        onPress={() => openItem(item.key)}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={t`${itemName}, ${mineWord}`}
        accessibilityHint={t`Opens this device`}
        style={[styles.hero, { backgroundColor: colors.bg.surface }]}
      >
        <View style={[styles.bigPlate, { backgroundColor: colors.bg.sunken }]}>
          <DeviceMark kind={item.kind} size={28} tint={colors.text.secondary} />
        </View>
        <View style={styles.heroText}>
          <Text variant="footnote" color="accent">
            {ITEM_WORDS.mine}
          </Text>
          <Text variant="headline" numberOfLines={2}>
            {item.name}
          </Text>
          <Text variant="footnote" color="secondary" numberOfLines={1}>
            {[system, where?.split(",")[0]].filter((part): part is string => part !== undefined && part !== "").join(" · ")}
          </Text>
        </View>
        <SymbolView name={CHEVRON} size={13} weight="semibold" tintColor={colors.text.tertiary} />
      </PressableScale>
    </View>
  );
}

/** Rename's edit, under the rows it changes: the name, Save and Cancel. A name that didn't go is said where it broke. */
export function RenameEditor({ editing }: { editing: NonNullable<RenameView["editing"]> }) {
  useLanguageUpdates();
  const [text, setText] = useState(editing.start);
  const [isSaving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const save = async () => {
    if (isSaving) return;
    setSaving(true);
    setProblem(undefined);
    const line = await editing.save(text);
    setSaving(false);
    setProblem(line);
  };
  return (
    <View style={styles.editor}>
      <Field
        label={RENAME_WORDS.name}
        value={text}
        onChangeText={setText}
        autoFocus
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={() => void save()}
        helper={editing.hint ?? RENAME_WORDS.rule}
        error={problem ?? null}
        accessibilityLabel={RENAME_WORDS.name}
      />
      <View style={styles.editorButtons}>
        <TextAction label={RENAME_WORDS.cancel} onPress={editing.cancel} disabled={isSaving} />
        <TextAction label={isSaving ? RENAME_WORDS.saving : RENAME_WORDS.save} onPress={() => void save()} disabled={isSaving} />
      </View>
    </View>
  );
}

/**
 * Under the list: Add a device, the header's "+" said in words where the list ends, so the way to add one is plain on the page too; then Sign out
 * of this device. `canAdd`: where the page offers "+" (not on a browser that adds none, nor a device that was removed).
 */
function AddGroup({ canAdd = true }: { canAdd?: boolean }) {
  useLanguageUpdates();
  const add = useAddDevice();
  return (
    <>
      {canAdd ? (
        <Group>
          <Row
            icon={PLUS}
            tone="action"
            title={t`Add a device`}
            line={t`A phone, a computer, a browser or Chrome`}
            onPress={add.onPress}
            accessibilityHint={t`Shows how to add a phone, a computer, a browser or Chrome`}
          />
        </Group>
      ) : null}
      <SignOutGroup />
    </>
  );
}

function SignOutGroup() {
  useLanguageUpdates();
  return (
    <Group plain note={t`To leave this device, use Sign out.`}>
      <Row
        key="logout"
        tone="action"
        title={t`Sign out of this device`}
        onPress={() => router.push("/settings/logout" as Href)}
        accessibilityHint={t`Asks first. Your keys stay.`}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  afterWords: { paddingHorizontal: 16, paddingBottom: 8 },
  lede: LEDE,
  problem: { marginTop: 8 },
  none: { marginHorizontal: 16 },
  editor: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  editorButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  dot: { position: "absolute", top: -3, right: -3, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  heroWrap: { marginTop: 20 },
  hero: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16, borderRadius: radius.card, borderCurve: "continuous" },
  heroText: { flex: 1, minWidth: 0, gap: 2 },
  bigPlate: { width: 56, height: 56, borderRadius: radius.row, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
