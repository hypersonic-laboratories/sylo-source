import * as Application from "expo-application";
import { useEffect, useState } from "react";
import { ActivityIndicator, AppRegistry, AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { devMinBuildSetting } from "../config/build-settings.ts";
import { openSystem } from "../links/open-url.ts";
import { bundleUrl } from "../self-update/bundle-url.ts";
import type { UpdaterCore, UpdateSnapshot } from "../self-update/updater-core.ts";
import { type GateAction, type GateView, gateView, type NativeUpdateNeed, nativeUpdateNeed, updatePageUrl } from "./native-build-gate.ts";

const MIN_BUILD = devMinBuildSetting();

function installedNeed(): NativeUpdateNeed | null {
  try {
    return nativeUpdateNeed({
      applicationId: Application.applicationId,
      nativeBuildVersion: Application.nativeBuildVersion,
      minBuild: MIN_BUILD,
    });
  } catch {
    // The numbering module itself is missing: a build far too old for this JavaScript.
    return MIN_BUILD === undefined ? null : { have: 0, need: Number(MIN_BUILD) || 0 };
  }
}

interface InApp {
  readonly updater: UpdaterCore;
  readonly useUpdater: () => UpdateSnapshot;
}

/** The in-app updater, or null in a build too old to load it (its modules are what is missing): that one falls back to the update page. */
function loadUpdater(): InApp | null {
  try {
    // biome-ignore lint/style/noCommonJs: the updater's modules load only here, where a build lacking one can be caught, not at the entry.
    const loaded = require("../self-update/updater.ts") as InApp;
    return loaded.updater.enabled ? loaded : null;
  } catch {
    return null;
  }
}

function UpdateScreen({ need }: { readonly need: NativeUpdateNeed }) {
  const url = updatePageUrl(bundleUrl());
  const [inApp] = useState(loadUpdater);
  return (
    <View style={styles.root}>
      <Text style={styles.title}>Update Sylo Dev</Text>
      <Text style={styles.body}>
        This preview has new parts that your installed Sylo Dev does not have yet (yours is build {need.have}, this needs {need.need}).
      </Text>
      {inApp === null ? <LinkOnly need={need} url={url} /> : <InAppUpdate inApp={inApp} need={need} url={url} />}
    </View>
  );
}

function LinkOnly({ need, url }: { readonly need: NativeUpdateNeed; readonly url: string | null }) {
  const view = gateView(need, { enabled: false, phase: "idle", published: undefined, progress: 0, error: undefined, checkError: undefined }, url !== null);
  return <Body view={view} onAction={() => (url === null ? undefined : openSystem(url))} />;
}

function InAppUpdate({ inApp, need, url }: { readonly inApp: InApp; readonly need: NativeUpdateNeed; readonly url: string | null }) {
  const { updater, useUpdater } = inApp;
  const s = useUpdater();
  useEffect(() => {
    void updater.check({ force: true });
    // back from Settings with installs allowed, the install carries on by itself
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        updater.foreground();
      }
    });
    return () => sub.remove();
  }, [updater]);
  const view = gateView(
    need,
    { enabled: true, phase: s.phase, published: s.manifest?.versionCode, progress: s.progress, error: s.error, checkError: s.checkError },
    url !== null,
  );
  const run = (kind: GateAction) => {
    switch (kind) {
      case "update":
        void updater.update();
        break;
      case "install":
        updater.install();
        break;
      case "openPermission":
        updater.openPermission();
        break;
      case "check":
        void updater.check({ force: true });
        break;
      default:
        if (url !== null) {
          void openSystem(url);
        }
    }
  };
  return <Body view={view} onAction={run} url={url} />;
}

function Body({ view, onAction, url }: { readonly view: GateView; readonly onAction: (kind: GateAction) => unknown; readonly url?: string | null }) {
  return (
    <>
      <Text style={styles.body}>{view.status}</Text>
      {view.busy ? <ActivityIndicator style={styles.spinner} color="#111111" /> : null}
      {view.action === undefined ? null : (
        <Pressable accessibilityRole="button" onPress={() => onAction(view.action?.kind ?? "check")} style={styles.button}>
          <Text style={styles.buttonText}>{view.action.label}</Text>
        </Pressable>
      )}
      {view.page && url !== null && url !== undefined ? (
        <Pressable accessibilityRole="link" onPress={() => openSystem(url)} style={styles.link}>
          <Text style={styles.linkText}>Or open the update page</Text>
        </Pressable>
      ) : null}
    </>
  );
}

/**
 * Runs `start` (the app's normal boot) unless this Sylo Dev build is too old for the JavaScript, in which case it shows the update
 * screen and does not load the app, whose modules would throw. Any other build runs `start` straight away. The screen installs the newest
 * build itself when this build can (core/self-update), and otherwise sends the person to the update page.
 */
export function startUnlessNativeBuildIsStale(start: () => void): void {
  const need = installedNeed();
  if (need === null) {
    start();
    return;
  }
  AppRegistry.registerComponent("main", () => () => <UpdateScreen need={need} />);
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "center", padding: 28, gap: 14, backgroundColor: "#ffffff" },
  title: { fontSize: 30, fontWeight: "700", color: "#111111" },
  body: { fontSize: 17, lineHeight: 24, color: "#333333" },
  spinner: { alignSelf: "flex-start" },
  button: { marginTop: 12, paddingVertical: 16, borderRadius: 16, alignItems: "center", backgroundColor: "#111111" },
  buttonText: { fontSize: 17, fontWeight: "600", color: "#ffffff" },
  link: { paddingVertical: 8, alignItems: "center" },
  linkText: { fontSize: 15, color: "#555555" },
});
