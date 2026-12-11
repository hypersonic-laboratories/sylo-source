/**
 * A pod app's screen (`/apps/a-<id>`): the app your Sylo made or the person installed, in the AppHost every app runs in. The files come from the pod (`bundle_get`) and become a
 * bundle only after they hash to the registry's hash; the grant sheet comes first, on the first open and when a new version asks for more; every call the app makes that the device
 * does not answer goes to the pod as `app_call`. A build without the flag, or an account whose mode does not offer pod apps, finds nothing here.
 */

import { t } from "@lingui/core/macro";
import { router, useIsFocused, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, Share, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { podArtOf, podForwarder, sheetCapabilities } from "@/apps/pod";
import { AppDetailPage } from "@/apps/pod/AppDetailPage";
import { AppKeysHost } from "@/apps/pod/AppKeysHost";
import { keysAsk } from "@/apps/pod/ask";
import { watchDay } from "@/apps/pod/day";
import { asksDrive, driveFolders, grantFolders } from "@/apps/pod/drive-pick";
import { usageFiles, usageFixture } from "@/apps/pod/fixture";
import { heldRedraw, readEditing } from "@/apps/pod/redraw";
import { readThemeColor, wantsLightInk } from "@/apps/pod/theme";
import { UpdateSheet } from "@/apps/pod/UpdateSheet";
import { UPDATE_MORE_FIXTURE, updateMoreItem } from "@/apps/pod/update-fixture";
import { type PodChat, usePodApp } from "@/apps/pod/use-pod-app";
import { type PodInfoChat, usePodInfo } from "@/apps/pod/use-pod-info";
import { readViewReport, showsStrip, tellsPod, type ViewReport } from "@/apps/pod/view-report";
import { watchTables } from "@/apps/pod/watch";
import { type PodApp, podAppById, setPodApps, setPodOffered, sourceLine, usePodApps } from "@/apps/registry";
import type { AppRoutineDraft } from "@/core/routines/routine-device";
import { haptic, useTheme } from "@/design";
import { type Building, useBuilding } from "@/features/apps/building";
import { PodTile } from "@/features/apps/PodTile";
import { AppHost } from "@/features/apps-host/AppHost";
import type { BridgeHandler } from "@/features/apps-host/bridge";
import { openBundle } from "@/features/apps-host/bundle";
import { GrantSheet } from "@/features/apps-host/GrantSheet";
import { taskHref } from "@/features/background/task";
import { Tile } from "@/features/hub/look";
import { useDriveItems } from "@/features/library/store";
import { useLanguageUpdates } from "@/i18n/updates";
import { useYieldBar } from "@/nav/bar-yield";
import { TabHeaderRow } from "@/nav/TabHeader";
import { TITLE_BELOW } from "@/nav/tab-edge";
import { useTabHeadRoom } from "@/nav/tab-head";
import { useWideShell } from "@/nav/use-wide";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { Button, Text } from "@/ui";
import { Toast } from "@/ui/Toast";

// The floating tab bar sits over the screen's bottom edge on a phone: the problem strip rides above it, as the toast does, so its Reload is never covered.
const STRIP_ABOVE_BAR = 96;
const HAPTICS = { select: "select", success: "success", warning: "warning", error: "error", tap: "commit" } as const;

const needsDeviceLine = (title: string | undefined): string => {
  const line = t`Apps open in the Sylo app on your phone or computer.`;
  return title === undefined ? line : `${title}\n${line}`;
};
const problemLine = (message: string): string => (message === "" ? t`This app hit a problem.` : t`This app hit a problem: ${message}`);
const declinedLine = (title: string): string => t`${title} stays closed until you allow what it asks for.`;

/**
 * The page of an app your Sylo is still making (features/apps/building.ts): its tile, "Building <name>" and that it will be ready soon, with the task one tap
 * away. Once the app is installed the page moves on by itself (it opens, or asks first). A task that ended without installing it says so and opens the task,
 * which says why.
 */
function BuildingPage({ building }: { building: Building }) {
  const name = building.state === "building" ? building.app.name : building.name;
  const runId = building.state === "building" ? building.app.runId : building.runId;
  const open = { label: t`Open the task`, onPress: () => router.push(taskHref(runId)) };
  const head = (
    <>
      <Tile size={72} kind="app">
        <Text variant="title.1" color="secondary">
          {name.charAt(0).toUpperCase()}
        </Text>
      </Tile>
      <Text variant="title.3" align="center" accessibilityRole="header">
        {building.state === "building" ? t`Building ${name}` : t`Couldn’t make ${name}`}
      </Text>
    </>
  );
  if (building.state === "building") return <Waiting head={head} line={t`Your app will be ready soon.`} action={open} testID="pod-app-building" />;
  return <Waiting head={head} line={building.why ?? t`The task ended before the app was ready.`} action={open} testID="pod-app-building-ended" />;
}

function Waiting({
  line,
  action,
  head,
  testID = "pod-app-waiting",
}: {
  line: string;
  action?: { label: string; onPress: () => void };
  /** What stands over the line: the app's tile and a title, on the page of an app your Sylo is still making. */
  head?: ReactNode;
  testID?: string;
}) {
  const { colors } = useTheme();
  const rail = useWideShell();
  return (
    <View style={[styles.center, { backgroundColor: colors.bg.canvas }]} testID={testID}>
      {head}
      <Text variant="body" color="secondary" align="center">
        {line}
      </Text>
      {action === undefined ? null : <Button label={action.label} variant="soft" block={false} onPress={action.onPress} />}
      {/* a phone: the sidebar opens from here while the app is opening, closed or unavailable */}
      {rail ? null : <TabHeaderRow />}
    </View>
  );
}

/**
 * An app your Sylo made. On a phone its page has the top every page has: the sidebar's ☰ at the top left and your Sylo's face in the middle
 * (nav/TabHeader.tsx `TabHeaderRow`), over the running app (which starts under the row) and over the plain waiting states. The bar holds apps only, so
 * this is where the sidebar opens from an app's page. The pages that ask first (allow, update, details) are whole pages with their own heads and their
 * own way out, so the row is not drawn over them. A wide window has both on its rail.
 */
export default function PodAppScreen() {
  useLanguageUpdates();
  const {
    id: given,
    fixture,
    view,
    keys: keysParam,
    as,
    run,
  } = useLocalSearchParams<{ id: string; fixture?: string; view?: string; keys?: string; as?: string; run?: string }>();
  const registryId = String(given ?? "").replace(/^a-/u, "");
  const session = useSession((s) => s.chat) as unknown as (PodChat & PodInfoChat) | undefined;
  // `?fixture=usage` (a testing build only, as the flag is) is the usage example served by a scripted pod, to look at the screen without one; `keys` adds keys, a Drive grant and activity (`keys-ask`: nothing allowed yet); `&as=companion` is a browser whose welcome named `pod_apps_any_client`
  const scripted = RELEASE.podBundles
    ? usageFixture(fixture === "usage" || fixture === "keys" || fixture === "keys-ask" ? fixture : undefined, as === "companion")
    : undefined;
  const chat = scripted ?? session;
  // the session's own sync empties the registry a pretend pod never fills, so the scripted app is put back whenever it is missing
  const listed = usePodApps();
  useEffect(() => {
    if (scripted === undefined || listed.some((each) => each.id === "a-usage")) return;
    setPodOffered(true);
    setPodApps([{ id: "a-usage", name: "Usage", kind: "view", source: { kind: "own" }, ...podArtOf(usageFiles()) }]);
  }, [scripted, listed]);
  // Allow signs the app's schedules with this device's key (client protocol, rule 1094); a device with no routines core grants and signs nothing
  const routines = useSession((s) => s.routines);
  const sign = useMemo(
    () =>
      routines === undefined ? undefined : (app: string, version: number, run: string, draft: AppRoutineDraft) => routines.signApp(app, version, run, draft),
    [routines],
  );
  const state = usePodApp(RELEASE.podBundles ? chat : undefined, registryId, sign);
  const info = usePodInfo(RELEASE.podBundles ? chat : undefined, registryId);
  // the Keys sheet: opened by the person (`?keys=1`, the detail page, the grant sheet) or by the app's own secrets-ask call, which resolves when the sheet closes
  const [keysFocus, setKeysFocus] = useState<string | null>(keysParam === undefined ? null : keysParam === "1" ? "" : keysParam);
  const asked = useRef(keysAsk());
  const closeKeys = useCallback(() => {
    setKeysFocus(null);
    asked.current.settle();
  }, []);
  const folders = useDriveItems();
  const [whole, setWhole] = useState(false);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  // the colour the frame said the app's screen is (view.theme), for this app only: another app starts from its own manifest's
  const [told, setTold] = useState<string | undefined>(undefined);
  const toldAt = useRef(0);
  useEffect(() => setTold(undefined), [registryId]);
  // a phone: the running app starts under the header row, drawn over the page below
  const rail = useWideShell();
  const head = useTabHeadRoom();
  const headRoom = rail ? 0 : head + TITLE_BELOW;
  // how the page wears Sylo's frame around the app (bundle rule 48): the header and the room under the bar on the app's own colour, and no bar over an app that
  // draws its own bottom navigation (the page's bottom is then the plain safe area: app/(app)/_layout.tsx)
  const chrome = state.phase === "ready" ? state.chrome : undefined;
  const surround = told ?? chrome?.background ?? colors.bg.canvas;
  // the app's own title (ui.setTitle) reads on that colour, whichever the app picked
  const appColour = told ?? chrome?.background;
  const titleInk = appColour === undefined ? colors.text.primary : wantsLightInk(appColour) ? "#ffffff" : "#1c1c1e";
  // the phone's clock and battery read on that colour too, while this page is in front (a page behind it in the stack leaves the bar to the one on top)
  const focused = useIsFocused();
  const barInk = focused && appColour !== undefined ? (wantsLightInk(appColour) ? "light" : "dark") : undefined;
  // only over the running app: its details page (and the pages that ask first) keep the bar
  useYieldBar("pod-app", state.phase === "ready" && view !== "details" && chrome?.nav === "own");
  const [title, setTitle] = useState<string | undefined>(undefined);
  const [note, setNote] = useState<string | null>(null);
  // the first problem the app's screen reported: shown over it until the person reloads (the pod is told the kind only)
  const [problem, setProblem] = useState<ViewReport | null>(null);
  const declares = useMemo(() => {
    const manifest = state.phase === "ready" ? openBundle(state.bundle)?.manifest : undefined;
    return Object.keys(manifest?.tables ?? {}).length > 0 || (manifest?.capabilities ?? []).length > 0;
  }, [state]);
  // the app is drawn again when its own tables change from outside (a run logged in chat); the screen's own writes only move the baseline (apps/pod/watch.ts).
  // A redraw from outside waits while the person is typing in the app (apps/pod/redraw.ts); their own Reload is at once
  const [reloadKey, setReloadKey] = useState(0);
  const redraws = useMemo(() => heldRedraw(() => setReloadKey((n) => n + 1)), []);
  const reload = useCallback(() => {
    setProblem(null);
    redraws.now();
  }, [redraws]);
  const writes = useRef(0);
  const forward = useMemo(() => (chat === undefined ? undefined : podForwarder(chat, registryId)), [chat, registryId]);
  useEffect(() => () => forward?.dispose(), [forward]);
  const handlers = useMemo<Record<string, BridgeHandler>>(
    () => ({
      ...forward?.handlers,
      ...Object.fromEntries(
        (["db.add", "db.update", "db.remove"] as const).flatMap((method) => {
          const send = forward?.handlers[method];
          return send === undefined
            ? []
            : [
                [
                  method,
                  (args: unknown) => {
                    writes.current += 1;
                    return send(args);
                  },
                ],
              ];
        }),
      ),
      "view.report": (args) => {
        const report = readViewReport(args);
        if (showsStrip(report)) setProblem((now) => now ?? report);
        return tellsPod(report, declares) ? (forward?.handlers["view.report"]?.({ kind: report.kind, message: report.message.slice(0, 160) }) ?? null) : null;
      },
      "secrets.ask": (args) => {
        const name = (args as { name?: unknown } | undefined)?.name;
        if (typeof name !== "string") throw new Error("invalid");
        setKeysFocus(name);
        return asked.current.wait();
      },
      "ui.haptic": (args) => {
        const kind = (args as { kind?: unknown } | undefined)?.kind;
        haptic(typeof kind === "string" && kind in HAPTICS ? HAPTICS[kind as keyof typeof HAPTICS] : "select");
        return null;
      },
      "ui.share": async (args) => {
        const text = (args as { text?: unknown } | undefined)?.text;
        if (typeof text === "string" && text !== "") await Share.share({ message: text.slice(0, 4000) });
        return null;
      },
      "ui.toast": (args) => {
        const text = (args as { text?: unknown } | undefined)?.text;
        if (typeof text === "string") setNote(text.slice(0, 120));
        return null;
      },
      "ui.setTitle": (args) => {
        const text = (args as { text?: unknown } | undefined)?.text;
        if (typeof text === "string") setTitle(text.slice(0, 40));
        return null;
      },
      // the frame tells by itself whether the person is typing: a redraw from outside waits for them; never sent on to the pod
      "view.editing": (args) => {
        const on = readEditing(args);
        if (on !== undefined) redraws.editing(on);
        return null;
      },
      // the frame tells the screen's own background by itself (bundle rule 48): the page around the app wears it; never sent on to the pod. At most a change
      // every half second, so an app can't make the header flash
      "view.theme": (args) => {
        const color = readThemeColor(args);
        const now = Date.now();
        if (color !== undefined && now - toldAt.current >= 500) {
          toldAt.current = now;
          setTold(color);
        }
        return null;
      },
    }),
    [forward, declares, redraws],
  );
  const readyBundle = state.phase === "ready" ? state.bundle : undefined;
  // other code in the frame is a new document, with nothing typed in it yet; a new bundle of the same code (a grant changed) is the same document
  const readyCode = useMemo(() => (readyBundle === undefined ? undefined : openBundle(readyBundle)?.code), [readyBundle]);
  useEffect(() => redraws.showing(readyCode), [redraws, readyCode]);
  const tablesKey = useMemo(() => (readyBundle === undefined ? "" : Object.keys(openBundle(readyBundle)?.manifest.tables ?? {}).join(",")), [readyBundle]);
  useEffect(() => {
    if (forward === undefined || tablesKey === "") return undefined;
    const read = forward.handlers["db.list"];
    if (read === undefined) return undefined;
    return watchTables({
      tables: tablesKey.split(","),
      read: async (table) => await read({ table, query: { limit: 200 } }),
      writes: () => writes.current,
      onChange: redraws.want,
      visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
    });
  }, [forward, tablesKey, redraws]);
  // the person's day turns over while the app is open (midnight, or the app returns to the foreground on a new day): the app is drawn again so it asks `context` for the new day,
  // once the person is not typing in it
  useEffect(() => {
    const read = forward?.handlers.context;
    if (read === undefined || readyBundle === undefined) return undefined;
    return watchDay({
      read: async () => await read({}),
      now: Date.now,
      onChange: redraws.want,
      onForeground: (listener) => {
        if (Platform.OS === "web") {
          const seen = () => document.visibilityState === "visible" && listener();
          document.addEventListener("visibilitychange", seen);
          return () => document.removeEventListener("visibilitychange", seen);
        }
        const sub = AppState.addEventListener("change", (state) => state === "active" && listener());
        return () => sub.remove();
      },
    });
  }, [forward, readyBundle, redraws]);
  const row: PodApp | undefined = podAppById(`a-${registryId}`);
  // an app your Sylo is still making (or whose task ended without it): its page says so, until the app is among the person's
  const { building, ready: madeId } = useBuilding({ run, id: `a-${registryId}` });
  // a page opened from the sidebar before the app had an id (/apps/_making?run=…) moves to the app once it is installed, and is never left on a dead page
  useEffect(() => {
    if (madeId !== undefined && madeId !== `a-${registryId}`) router.replace(`/apps/${madeId}` as never);
  }, [madeId, registryId]);

  const keysSheet =
    keysFocus === null ? null : <AppKeysHost chat={chat} registryId={registryId} focus={keysFocus === "" ? undefined : keysFocus} onClose={closeKeys} />;

  if (!RELEASE.podBundles) return <Waiting line={t`This app is not available here.`} />;
  if (fixture === "update-more") {
    return (
      <UpdateSheet
        item={updateMoreItem(registryId)}
        update={UPDATE_MORE_FIXTURE}
        busy={false}
        failed={false}
        onUpdate={() => router.back()}
        onNotNow={() => router.back()}
      />
    );
  }
  if (view === "details" && state.phase !== "update") {
    return (
      <>
        <AppDetailPage
          chat={chat}
          registryId={registryId}
          onKeys={() => setKeysFocus("")}
          onOpen={() => router.replace(`/apps/a-${registryId}` as never)}
          onDone={() => (router.canGoBack() ? router.back() : router.replace("/chat" as never))}
        />
        {keysSheet}
      </>
    );
  }
  if (state.phase === "update") {
    return <UpdateSheet item={state.item} update={state.update} busy={state.saving} failed={state.failed} onUpdate={state.accept} onNotNow={state.notNow} />;
  }
  // on its way to the app's own address (the effect above): no "can't open" for the one frame before it moves
  if (madeId !== undefined && madeId !== `a-${registryId}`) return <Waiting line={t`Opening…`} />;
  if (building !== undefined && (state.phase === "loading" || state.phase === "unavailable")) return <BuildingPage building={building} />;
  if (state.phase === "loading") return <Waiting line={t`Opening…`} />;
  if (state.phase === "needs_device") {
    const leave = () => (router.canGoBack() ? router.back() : router.replace("/chat" as never));
    return <Waiting line={needsDeviceLine(state.title)} action={{ label: t`Back`, onPress: leave }} />;
  }
  if (state.phase === "unavailable") return <Waiting line={t`This app can't open right now. Try again in a moment.`} />;
  if (state.phase === "declined") return <Waiting line={declinedLine(state.item.title)} action={{ label: t`Review`, onPress: state.review }} />;
  if (state.phase === "sheet") {
    const { item, manifest, art } = state;
    const shown: PodApp = { id: `a-${item.id}`, name: item.title, kind: "view", source: row?.source ?? { kind: "own" }, ...art };
    const secrets = manifest.app.secrets ?? [];
    const drivePick = asksDrive(manifest.app.capabilities.map((each) => each.api));
    const waiting = drivePick && !whole && picked.length === 0;
    return (
      <>
        <GrantSheet
          title={item.title}
          subtitle={manifest.subtitle}
          source={row === undefined ? item.label : sourceLine(row.source)}
          tile={<PodTile app={shown} size={96} />}
          can={manifest.can}
          cannot={manifest.cannot}
          capabilities={sheetCapabilities(manifest)}
          {...(secrets.length === 0 || !info.takesKeys
            ? {}
            : {
                keys: secrets.map((each) => ({ name: each.name, label: each.label, set: info.keys[each.name]?.set === true })),
                onKeys: () => setKeysFocus(""),
              })}
          {...(drivePick
            ? {
                drive: {
                  folders: driveFolders(folders),
                  whole,
                  picked,
                  onWhole: setWhole,
                  onToggle: (folder: string) =>
                    setPicked((now) => (now.includes(folder) ? now.filter((each) => each !== folder) : [...now, folder].slice(0, 16))),
                },
              }
            : {})}
          busy={state.saving}
          {...(state.failed ? { error: t`Couldn't save, try again` } : {})}
          onAllow={() => {
            if (!waiting)
              state.allow(
                grantFolders(
                  manifest.app.capabilities.map((each) => each.api),
                  whole,
                  picked,
                ),
              );
          }}
          onNotNow={state.notNow}
        />
        {keysSheet}
      </>
    );
  }
  return (
    <View style={[styles.fill, { backgroundColor: surround, paddingTop: insets.top + headRoom, paddingBottom: insets.bottom }]} testID="pod-app">
      {barInk === undefined ? null : <StatusBar style={barInk} />}
      {title === undefined ? null : (
        <Text variant="headline" style={[styles.title, { color: titleInk }]} accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
      )}
      <AppHost app={state.bundle} handlers={handlers} title={title ?? state.item.title} reloadKey={reloadKey} style={styles.fill} />
      {problem === null ? null : (
        <View
          style={[styles.strip, { backgroundColor: colors.bg.canvas, borderColor: colors.text.secondary, bottom: insets.bottom + STRIP_ABOVE_BAR }]}
          testID="pod-app-problem"
          accessibilityRole="alert"
        >
          <Text variant="footnote" style={styles.stripText} numberOfLines={3}>
            {problemLine(problem.message)}
          </Text>
          <Button label={t`Reload`} variant="soft" block={false} onPress={reload} />
        </View>
      )}
      <Toast message={note} onDone={() => setNote(null)} bottom={insets.bottom + 84} />
      {rail ? null : <TabHeaderRow />}
      {keysSheet}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  title: { paddingHorizontal: 20, paddingVertical: 8 },
  strip: {
    position: "absolute",
    left: 12,
    right: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stripText: { flex: 1 },
});
