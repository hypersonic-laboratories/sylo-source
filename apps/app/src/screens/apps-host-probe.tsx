/**
 * /apps-host-probe, dev builds only: an app that tries to leave (../features/apps-host/probe.ts) held in the real AppHost, on a device. Every line the app said through
 * the bridge is drawn as `key=value`, with what the host itself saw (`blocked`, `direct`, `calls`), so a rig reads the verdicts from the screen. "Probe" loads
 * the app; "Navigate" loads it again and has it send its own frame to an address (the policy must refuse it); "Reload" is the way back from the blank frame it leaves.
 */
import { Redirect, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppHost } from "@/features/apps-host/AppHost";
import type { BridgeHandler } from "@/features/apps-host/bridge";
import { isDevBuild } from "@/features/apps-host/devBuild";
import { NetCheck } from "@/features/apps-host/NetCheck";
import { type ProbePhase, probeBundle, probeOnly, probeTarget } from "@/features/apps-host/probe";

// The probe is the app the host is tested with, so by default it is a bundle with a review, one every host runs (as a Hub app's bundle carries its entry's `reviewed`). `?reviewed=0` makes it
// one with none. The bundle is made by ../features/apps-host/probe.ts, which only a development build can do: in any other build the screen is a redirect and makes nothing.
// dev builds only: a development bundle, or the side-by-side Sylo Dev build (its release bundle has no __DEV__)
export default function AppsHostProbeScreen() {
  return isDevBuild() ? <AppsHostProbe /> : <Redirect href="/" />;
}

function AppsHostProbe() {
  // `?target=http://localhost:PORT`: where the app's attempts reach for (a rig's listener); the default is a real address, which the policy refuses all the same
  const { target, only, reviewed, netcheck } = useLocalSearchParams<{ target?: string; only?: string; reviewed?: string; netcheck?: string }>();
  const [phase, setPhase] = useState<ProbePhase>("escape");
  const [run, setRun] = useState(0);
  // "Close app" takes the app's view away (its native view is dropped); "Net check" mounts a plain WebView on `?netcheck=<address>` and says whether it loaded
  const [open, setOpen] = useState(true);
  const [check, setCheck] = useState(0);
  const [said, setSaid] = useState<Record<string, string>>({});
  const [blocked, setBlocked] = useState<string[]>([]);
  const [calls, setCalls] = useState<string[]>([]);
  // the probe's maker checks both itself (probeApp throws on a `target` or `only` it cannot take), so a bad one here is dropped, not run
  const app = useMemo(
    () => probeBundle(phase, { target: probeTarget(target), only: probeOnly(only) ?? "", run, reviewed: reviewed !== "0" }),
    [phase, run, target, only, reviewed],
  );
  const handlers = useMemo<Record<string, BridgeHandler>>(
    () => ({
      "ui.toast": (args) => {
        const text = String((args as { text?: unknown }).text ?? "");
        const at = text.indexOf("=");
        if (at > 0) setSaid((s) => ({ ...s, [text.slice(0, at)]: text.slice(at + 1) }));
        return null;
      },
      "kv.get": () => "v",
      "kv.set": (args) => {
        const key = (args as { key?: unknown } | null)?.key;
        if (typeof key === "string" && key.startsWith("direct")) setCalls((c) => [...c, key]);
        return null;
      },
    }),
    [],
  );
  const start = useCallback((next: ProbePhase) => {
    setSaid({});
    setBlocked([]);
    setCalls([]);
    setPhase(next);
    setOpen(true);
    setRun((n) => n + 1);
  }, []);
  const lines = [
    `phase=${phase} run=${run}`,
    `blocked=${blocked.join(",") || "none"}`,
    `direct=${calls.join(",") || "none"}`,
    ...Object.entries(said)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`),
  ];
  return (
    <View style={styles.page}>
      <View style={styles.buttons}>
        <Pressable accessibilityRole="button" accessibilityLabel="Probe" style={styles.button} onPress={() => start("escape")}>
          <Text style={styles.label}>Probe</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Navigate" style={styles.button} onPress={() => start("navigate")}>
          <Text style={styles.label}>Navigate</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Reload" style={styles.button} onPress={() => start(phase)}>
          <Text style={styles.label}>Reload</Text>
        </Pressable>
      </View>
      <View style={styles.buttons}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close app" style={styles.button} onPress={() => setOpen(false)}>
          <Text style={styles.label}>Close app</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Net check" style={styles.button} onPress={() => setCheck((n) => n + 1)}>
          <Text style={styles.label}>Net check</Text>
        </Pressable>
      </View>
      {check > 0 && typeof netcheck === "string" && /^https?:\/\/[\w.:/-]+$/u.test(netcheck) ? <NetCheck key={check} uri={netcheck} /> : null}
      <View style={styles.app}>
        {open ? (
          <AppHost app={app} handlers={handlers} title="Probe app" onBlocked={(directive) => setBlocked((b) => [...b, directive])} style={styles.host} />
        ) : null}
      </View>
      <ScrollView style={styles.lines}>
        {/* one text node, so a rig's dump holds every line whatever is scrolled out of view */}
        <Text style={styles.line}>{lines.join("\n")}</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#ffffff", paddingTop: 48 },
  buttons: { flexDirection: "row", gap: 8, padding: 8 },
  button: { flex: 1, padding: 12, backgroundColor: "#dde", alignItems: "center" },
  label: { fontSize: 16, color: "#111111" },
  app: { height: 220, borderWidth: 1, borderColor: "#999999" },
  host: { flex: 1 },
  lines: { flex: 1, paddingHorizontal: 8 },
  line: { fontSize: 13, lineHeight: 18, color: "#111111", fontFamily: "monospace" },
});
