/**
 * The desktop window's own ways into Computer use, beside Settings:
 *
 *   FirstRunOffer   after sign-in on a Mac, setup's first page opens over the app once (Set up · Not now); the answer is kept on this Mac
 *   ThisMacRow      the sidebar's quiet row at its foot:  ▭ Cody MacBook             ● Ready
 *
 * The row is called what the person named this Mac in Devices (else the name System Settings gives it, else "This Mac": macState.ts `macName`),
 * and says Set up (Continue setup where it was left part-way), Ready, what is missing ("Needs Accessibility") or Paused (macState.ts `macRow`).
 * A linked Mac has a dot: green connected, amber while it connects again by itself (a sleep, a network that moved, a server that restarted),
 * grey only when it will not connect (`macLink`). It opens setup over the app, or Computer use in Settings (Ready too: the permissions, a pause and this
 * Mac's activity are all there). It reads what macOS says now, again when the window comes forward (store.ts), never a memory of it.
 * Neither shows on a phone, in a browser tab, in a build without Computer use, or on Windows and Linux, whose host has no hands.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useSegments } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { useComputerNames } from "@/core/devices/use-computer-names";
import { useDevices } from "@/core/devices/use-devices";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { greetingDue, useAppOpen, useOnboarding } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";
import { comesBack, GREETING_WAIT_MAX_MS, greetingPending, macLink, macName, macRow, offersSetup, watchLinkGrace } from "./macState";
import { lackTitle } from "./model";
import { firstRunAnswer, HANDS_HERE, setupProgress, useHands } from "./store";
import { THIS_MAC } from "./words";

/** Setup over the app (app/mac-setup.tsx), closing back to where the person was. */
export const MAC_SETUP_ROUTE = "/mac-setup" as Href;
const SETTINGS_ROUTE = "/settings/computer" as Href;
/** The offer comes a moment after the app has drawn, not with its first frame. */
const OFFER_AFTER_MS = 1200;
/** After your Sylo's first message of the opening, which comes in beats of a couple of seconds, the offer waits for the rest of it. */
const OPENING_AFTER_MS = 7000;

// once a launch at most, whatever happens to the dialog: the kept answer covers every launch after
let offered = false;

/** Whether your Sylo has said anything in the chat yet: the opening has begun. */
function useSyloSpoke(): boolean {
  const chat = useSession((s) => s.chat);
  return useSyncExternalStore(
    (listener) => chat?.subscribe(listener) ?? (() => undefined),
    () => chat?.getSnapshot().items.some((item) => item.kind === "sylo") ?? false,
    () => false,
  );
}

/**
 * Opens setup over the app once, the first time a Mac with hands and nothing set up reaches the app signed in. It waits for your Sylo's opening
 * (the greeting, on a device that has just set it up) so the app opens on Sylo, not on a dialog. Draws nothing.
 */
export function FirstRunOffer() {
  const state = useHands((s) => s.state);
  const progress = useHands((s) => s.setup);
  const open = useAppOpen();
  const dueAt = useOnboarding((s) => s.greetingDueAt);
  const spoke = useSyloSpoke();
  // a greeting that never comes stops holding the offer after GREETING_WAIT_MAX_MS: the clock is read again then
  const [now, setNow] = useState(Date.now);
  const waiting = greetingPending({ due: greetingDue(), dueAt, spoke, now });
  useEffect(() => {
    if (!waiting || dueAt === null) return;
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, dueAt + GREETING_WAIT_MAX_MS - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [waiting, dueAt]);
  // Settings, a dialog or a sheet over the app: the offer waits for the page itself
  const over = useSegments()[0] !== "(app)";
  useEffect(() => {
    if (offered || !offersSetup({ here: HANDS_HERE, state, answered: firstRunAnswer(), progress, open, over, greeting: waiting })) return;
    const t = setTimeout(
      () => {
        if (offered || (firstRunAnswer() !== undefined && !comesBack(firstRunAnswer(), setupProgress()))) return;
        offered = true;
        router.push(MAC_SETUP_ROUTE);
      },
      spoke && dueAt !== null ? OPENING_AFTER_MS : OFFER_AFTER_MS,
    );
    return () => clearTimeout(t);
  }, [state, open, over, progress, waiting, spoke, dueAt]);
  return null;
}

/** The link as the row shows it: "reconnecting" only after it has been down for macState.ts RECONNECT_GRACE_MS. */
function useGracedLink(link: ReturnType<typeof macLink>): ReturnType<typeof macLink> {
  const [shown, setShown] = useState(link);
  const [grace] = useState(() => watchLinkGrace(setShown));
  useEffect(() => {
    grace.set(link);
  }, [grace, link]);
  useEffect(() => grace.stop, [grace]);
  return shown;
}

/** The sidebar's This Mac row, or nothing where this window has no hands. */
export function ThisMacRow() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const state = useHands((s) => s.state);
  const setup = useHands((s) => s.setup);
  // the name the person gave this Mac in Devices: the same one the Computers tab and Devices say
  const names = useComputerNames(useDevices(useSession((s) => s.devices)).devices);
  const shown = useGracedLink(macLink(state));
  const row = HANDS_HERE ? macRow(state, setup) : null;
  if (!row) return null;
  const title = macName(state, names, THIS_MAC.title);
  const link = row.kind === "setUp" ? null : shown;
  const word =
    row.kind === "needsPermission"
      ? THIS_MAC.needs(row.lacks.map(lackTitle))
      : row.kind === "setUp" && row.resumes
        ? THIS_MAC.resume
        : // a Mac that is ready but not connected says so, in place of Ready: it is trying again by itself
          row.kind === "ready" && link !== null && link !== "online"
          ? THIS_MAC.link[link]
          : THIS_MAC.state[row.kind];
  const needs = row.kind === "needsPermission";
  const dot =
    needs || row.kind === "paused"
      ? colors.status.warningSolid
      : link === "online"
        ? colors.status.successSolid
        : link === "reconnecting"
          ? colors.status.warningSolid
          : link === "offline"
            ? colors.presence.offline
            : undefined;
  return (
    <PressableScale
      onPress={() => router.push(row.opens === "setup" ? MAC_SETUP_ROUTE : SETTINGS_ROUTE)}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${word}`}
      accessibilityHint={row.opens === "setup" ? t`Sets up Computer use` : t`Opens Computer use`}
      style={styles.row}
    >
      <SymbolView name={{ ios: "laptopcomputer", android: "laptop_mac", web: "laptop_mac" }} size={20} tintColor={colors.text.secondary} />
      <Text variant="subheadline" numberOfLines={1} style={[styles.title, { color: colors.text.primary }]}>
        {title}
      </Text>
      <View style={styles.end}>
        {dot === undefined ? null : <View testID="this-mac-dot" style={[styles.dot, { backgroundColor: dot }]} />}
        <Text variant="footnote" numberOfLines={needs ? 2 : 1} style={[styles.word, { color: needs ? colors.status.warningText : colors.text.tertiary }]}>
          {word}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  // the name keeps its room and is cut at its end when it is long; the state word gives way first, down to its dot
  title: { flexShrink: 1, minWidth: 0 },
  end: { flexShrink: 0, maxWidth: "55%", flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, marginLeft: "auto" },
  // what is missing may need a second line in a narrow sidebar: it is cut only after two
  word: { flexShrink: 1, textAlign: "right" },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
});
