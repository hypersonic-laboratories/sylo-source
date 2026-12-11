/**
 * The update card (a build that updates itself, Android): a quiet glass card under the status bar whenever a newer build is ready. It sits above
 * the app as an inset, never over a page's header: the app below it is told the status bar is already covered. It shows the moment a build is found,
 * on any screen, until the build is installed: "Later" hides it for that build (a newer one brings it back). The one tap, Install, downloads, checks and hands the file to Android's installer.
 *
 *   ┌──────────────────────────────────────────┐
 *   │  ↓  New version ready                    │   available
 *   │     Sylo Dev build 5184                  │
 *   │                          Later   Install │
 *   └──────────────────────────────────────────┘
 *   Downloading the update · 42% (a hairline of progress), Allow Sylo Dev to install updates (Open Settings, once), Try again.
 *
 * Install hands the download to Android, which carries it on with Sylo switched away from or closed (a progress notification shows it); the
 * card is back, with Install, when the app next comes to the front, and a notification says when the build has landed.
 * The first sight of a build also posts one system notification (update-notice.native.ts). Nothing shows while current, while checking with
 * nothing on offer, or in a build that does not update itself. New JavaScript needs no card: coming to the front downloads it
 * (core/self-update/js-updates-core.ts) and the next launch runs it. Settings → About offers the same update and a Check for updates.
 */
import { type ReactNode, useEffect, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeInUp } from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { jsUpdates } from "@/core/self-update/js-updates";
import { APP_NAME, updater, useUpdater } from "@/core/self-update/updater";
import { actionFor, cardShows, laterHolds, shouldAnnounce, stripPhase } from "@/core/self-update/words";
import { FloatScope, useReducedMotion, useTheme, z } from "@/design";
import { kv } from "@/state/storage";
import { UpdateCardView } from "./UpdateCard";
import { announceUpdate } from "./update-notice";

const KNOWN_KEY = "sylo.update.known";
const ANNOUNCED_KEY = "sylo.update.announced";
const LATER_KEY = "sylo.update.later";
/** The gap under the status bar (pt), the same as the in-app banner's. */
const TOP_GAP = 6;

/** What the action in this phase does (shared with Settings → About). */
export function runUpdateAction(phase: Parameters<typeof actionFor>[0]) {
  const action = actionFor(phase);
  if (action === "update") void updater.update();
  else if (action === "install") updater.install();
  else if (action === "openPermission") updater.openPermission();
}

/** Starts the checks (a launch, then each time the app comes to the front) and wraps the app; the card is empty space when there is nothing to say. */
export function UpdateFrame({ children }: { children: ReactNode }) {
  useState(restoreOffer);
  useEffect(() => startUpdateChecks(), []);
  const s = useUpdater();
  const code = s.manifest?.versionCode;
  const [laterCode, setLaterCode] = useState(() => kv.getNumber(LATER_KEY));
  useEffect(() => keepOffer(s.manifest), [s.manifest]);
  useEffect(() => {
    if (updater.enabled && shouldAnnounce(s.phase, code, kv.getNumber(ANNOUNCED_KEY)) && code !== undefined) {
      kv.set(ANNOUNCED_KEY, code);
      void announceUpdate(APP_NAME, code);
    }
  }, [s.phase, code]);
  const show = updater.enabled && cardShows(s.phase, updater.hasUpdate, laterHolds(code, laterCode));
  const insets = useSafeAreaInsets();
  const later = () => {
    if (code === undefined) return;
    kv.set(LATER_KEY, code);
    setLaterCode(code);
  };
  // the card takes the status bar's room, so the pages below it do not leave it again above their header
  return (
    <View style={styles.fill}>
      {show ? (
        // a floating layer's ground, over the sky or a picture that is drawn under it
        <FloatScope>
          <Card onLater={later} />
        </FloatScope>
      ) : null}
      <SafeAreaInsetsContext.Provider value={show ? { ...insets, top: 0 } : insets}>
        <View style={styles.fill}>{children}</View>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}

/** Before the first frame: the newer build an earlier run found, so the card is there from the start of a launch. */
function restoreOffer(): boolean {
  if (!updater.enabled) return false;
  const known = kv.getString(KNOWN_KEY);
  if (known !== undefined) {
    try {
      updater.restoreKnown(JSON.parse(known));
    } catch {
      kv.remove(KNOWN_KEY);
    }
  }
  return updater.hasUpdate;
}

/** Kept for the next launch: the newest build a check found (none once nothing newer is published). */
function keepOffer(manifest: ReturnType<typeof updater.getSnapshot>["manifest"]) {
  if (!updater.enabled) return;
  if (manifest === null) kv.remove(KNOWN_KEY);
  else kv.set(KNOWN_KEY, JSON.stringify(manifest));
}

function startUpdateChecks(): () => void {
  if (updater.enabled) updater.start();
  return foregroundChecks();
}

/** New JavaScript (Sylo Dev only; store builds check at launch alone) and a newer build (one that updates itself), each time the app comes to the front. */
function foregroundChecks(): () => void {
  const sub = AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    void jsUpdates.foreground();
    if (updater.enabled) updater.foreground();
  });
  return () => {
    updater.stop();
    sub.remove();
  };
}

function Card({ onLater }: { onLater: () => void }) {
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const snapshot = useUpdater();
  // a check reading behind the offer leaves the card as it is
  const phase = stripPhase(snapshot.phase);
  const { progress, error, manifest, waiting } = snapshot;
  return (
    <Animated.View
      entering={reduced ? FadeIn.duration(150) : FadeInUp.duration(260)}
      style={[styles.wrap, { paddingTop: insets.top + TOP_GAP, backgroundColor: colors.bg.canvas }]}
      accessibilityLiveRegion="polite"
      testID="update-card"
    >
      <UpdateCardView
        phase={phase}
        app={APP_NAME}
        progress={progress}
        error={error}
        waiting={waiting}
        build={manifest?.versionCode}
        onLater={onLater}
        onAction={() => runUpdateAction(phase)}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  wrap: { paddingHorizontal: 12, paddingBottom: 6, alignItems: "center", zIndex: z.toast },
});
