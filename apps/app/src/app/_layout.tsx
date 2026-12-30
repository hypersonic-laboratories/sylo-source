/**
 * Root layout: providers + the root Stack.
 * GestureHandlerRootView > KeyboardProvider > ThemeProvider > NavTheme (canvas everywhere, so no
 * system grey leaks in either theme) > Stack (headers off; screens bring their own chrome).
 * Dev launch routes (-SyloRoute) are honoured by app/index.tsx.
 */
import * as Application from "expo-application";
import { DarkTheme, DefaultTheme, type ErrorBoundaryProps, ThemeProvider as NavThemeProvider, Redirect, Stack, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import { Linking, LogBox, Platform, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { ReducedMotionConfig, ReduceMotion } from "react-native-reanimated";
import { MOCK } from "@/api/config";
import { firstFrame } from "@/core/chat/first-frame";
import { useWindowTint } from "@/core/desktop/tint";
import { DEV_APPLICATION_ID } from "@/core/dev-build/native-build-gate";
import { useNavLog } from "@/core/diagnostics/nav-log";
import { ErrorBoundary as AppErrorBoundary } from "@/core/errors/boundary";
import { ErrorScreen, RouteErrorBoundary } from "@/core/errors/route-boundary";
import { guestMayVisit, useGuest } from "@/core/guest";
import { markStart } from "@/core/perf/marks";
import { useScreenOrientation } from "@/core/platform/orientation";
import { ThemeProvider, useA11yBootstrap, useTheme } from "@/design";
import { useDrawnPhoto } from "@/design/drawn-photo";
import { LaunchCover } from "@/design/LaunchCover";
import { holdSplash, onRootLaidOut } from "@/design/splash";
import { followOtherTabs } from "@/design/sync-tabs";
import { startJsStress } from "@/dev/js-stress";
import { getLaunchRoute, watchLinkState } from "@/dev/launch-route";
import { PaySheetHost } from "@/features/chat/cards/requests/PaySheet";
import { BriefChangedNotice } from "@/features/feed/BriefChangedNotice";
import { OwnerOnly } from "@/features/guest/OwnerOnly";
import { startJoinWatch } from "@/features/hands/join";
import { startHands } from "@/features/hands/store";
import { useHomePlace } from "@/features/hands/usePlace";
import { sweepKitCopy } from "@/features/kit/kitCopy";
import { sweepPickerCache } from "@/features/library/sweep-picker-cache";
import { JoinAskHost } from "@/features/pairing/JoinAskSheet";
import { bindBackgrounds, keepChosen } from "@/features/settings/background/keep";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { SignedOutGate } from "@/features/signed-out/SignedOut";
import { CelebrationCover } from "@/features/stickers/celebrate/CelebrationCover";
import { DesktopUpdateFrame } from "@/features/update/DesktopUpdateFrame";
import { UpdateFrame } from "@/features/update/UpdateFrame";
import { UpdatePill } from "@/features/update/UpdatePill";
import { UpdateRequiredGate } from "@/features/update/UpdateRequired";
import { useWebReload } from "@/features/update/use-web-reload";
import { useFillStatus } from "@/features/vault/use-fill-status";
import { KeyFrameHost } from "@/features/web-device/KeyFrameHost";
import { LanguageProvider } from "@/i18n/Provider";
import { lateComponent } from "@/lazy";
import { preloadWalk, useWalkReady } from "@/lazy/walk-screen";
import { useChromeReady } from "@/nav/chrome-ready";
import { DESKTOP, installDesktopWindow, onMenuBar } from "@/nav/desktop";
import { SkyBackdrop } from "@/ui/SkyBackdrop";
import "@/nav/history-take";
import { useBackdrop } from "@/design/backdrop-store";
import { useSky } from "@/design/sky-store";
import { AppArrival } from "@/features/onboarding/StepFade";
import { resumePlace } from "@/nav/resume-place";
import { holdRouterLinks } from "@/nav/router-internals";
import { opensOnlySheet, type State, settingsRouteId } from "@/nav/settings-links";
import { useAppUnder } from "@/nav/use-app-under";
import { useLaunchPlace } from "@/nav/use-launch-place";
import { useKeepPlace } from "@/nav/use-resume-place";
import { EmptyArt, useEmptyArt } from "@/presence/media/EmptyArt";
import { sessionOwner } from "@/session/owner";
import { SessionBridge } from "@/session/SessionBridge";
import { holdsForCache, sessionPhase, useSession } from "@/session/session";
import { useAgentName, useAppOpen } from "@/state/onboarding";
import { detailOptions } from "@/ui/DetailSheet";
import { PageInsets } from "@/ui/page-insets";

// The measuring rig only (EXPO_PUBLIC_SYLO_PERF_BUSY at export): a JS thread that is always busy. Not in any shipped bundle.
if (process.env.EXPO_PUBLIC_SYLO_PERF_BUSY) startJsStress();
// Dev noise from third-party internals (not our code); keeps headless screenshots clean.
if (__DEV__)
  LogBox.ignoreLogs(["[Reanimated] Dependencies should only be used on the web", "DrawerLayoutAndroid is deprecated", "Reduced motion setting is overwritten"]);
// Headless agent runs (launched with -SyloRoute): keep the LogBox toast out of screenshots; warnings
// still print to the Metro log (.expo/metro-<port>.log).
// (EXPO_PUBLIC_HEADLESS is set by scripts/dev/metro.sh)
watchLinkState();
if (__DEV__ && (getLaunchRoute() || process.env.EXPO_PUBLIC_HEADLESS === "1")) LogBox.ignoreAllLogs(true);
// The backgrounds a person keeps on this device open with the cache's keys and are wiped with them (features/settings/background/keep.ts)
bindBackgrounds();
// A developer's built-in picture as the background (`?backdrop=sunset` on the web, `-SyloBackdrop sunset` on an iPhone): looked up and painted only in a
// development build (dev/backdrop-fixture.ts), and never kept
if (__DEV__) {
  const fixture: typeof import("@/dev/backdrop-fixture") = require("@/dev/backdrop-fixture");
  const name = fixture.devBackdropName();
  const photo = name === null ? null : fixture.fixturePhoto(name);
  if (photo !== null) useBackdrop.getState().set(photo, true);
  // keeping, in a browser on sample data (`?backdrop-keep=1`)
  void fixture.devBackdropKeepOnWeb();
  // and a picture file on a simulator, made into a background the way a chosen one is (`-SyloBackdropFile <address>`)
  const file = fixture.devBackdropFile();
  // a few seconds in, so its timing is the import's and not the app's own start
  if (file !== null)
    setTimeout(() => {
      void fixture.filePhoto(file).then(
        (made) => {
          if (made === null) return;
          if (fixture.devBackdropKeep()) void keepChosen(made);
          else useBackdrop.getState().set(made.photo, true);
        },
        (e: unknown) => console.warn("[backdrop]", e),
      );
    }, 6000);
}
// Sylo Dev on sample data is the walkthrough build: its LogBox toast sat over "Get started" on first launch. Warnings still go to Metro's log.
if (__DEV__ && MOCK && Application.applicationId === DEV_APPLICATION_ID) LogBox.ignoreAllLogs(true);
// Android: babel inlines EXPO_PUBLIC_* at transform time and Metro's shared transform cache can hold a
// copy made without it (it read undefined on the emulator), so scripts/dev/android.sh also marks its
// deep links with `_headless=1`
if (__DEV__ && Platform.OS === "android") {
  Linking.getInitialURL()
    .then((url) => {
      if (url?.includes("_headless=1")) LogBox.ignoreAllLogs(true);
    })
    .catch(() => {});
}

/** The router's error boundary (src/core), with the filmed creatures' scene for it above its words. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  const art = useEmptyArt();
  return <RouteErrorBoundary {...props} art={art ? <EmptyArt name="error" /> : undefined} />;
}

/** What stands where the app was when the root boundary (below) caught a render error: the same screen as the router's. */
function RootFallback({ retry }: { retry: () => void }) {
  const art = useEmptyArt();
  return <ErrorScreen retry={retry} art={art ? <EmptyArt name="error" /> : undefined} />;
}

// the call, the deletion notice and the celebration are drawn once the page has settled on the web (src/lazy), so the first screen is lighter
const CallDock = lateComponent("CallDock");
const GlobalPlayerSlot = lateComponent("GlobalPlayerSlot");
const DeletionNotice = lateComponent("DeletionNotice");
const CelebrationHost = lateComponent("CelebrationHost");
const BannerHost = lateComponent("BannerHost");
const TermsSheetHost = lateComponent("TermsSheetHost");

// The launch screen holds until the first screen has drawn (Arrival releases it itself where a dev launch opens on it).
holdSplash();
// the session lives outside the layout, so a layout that mounts again (Android bringing the task back) finds it as it was (session/owner.ts)
if (!MOCK) sessionOwner.start();
installDesktopWindow();
// the desktop app's window, in a build with Computer use: this Mac's status is read from here on (nothing is asked anywhere else)
startHands();
// a copy of the Emergency Kit's PDF a killed app left in the cache (the share sheet's work is cleaned up when it finishes, which a kill skips)
if (Platform.OS !== "web") sweepKitCopy();
// the plain copies the file and photo pickers made for an upload into Locked, which a kill between the pick and the seal leaves in the cache
sweepPickerCache();
// the Sylo extension on this Mac hands the app its pairing code by itself: the approval sheet opens for it (the person's tap approves)
startJoinWatch();
// the Mac's menus: "Computer use settings…" opens that tab in the window it just showed, and "Check for Updates…" checks in About
onMenuBar((place) => (place === "updates" ? openSettingsPage("about", { check: String(Date.now()) }) : openSettingsPage("computer")));

// a link queued before the navigator is ready waits for it (nav/held-links.ts, nav/router-internals.ts): Android mounts the screens again when the text size changes, and a
// screen that links in its first commit would throw before the navigator is up, a white screen
holdRouterLinks();

// the speed suite's mark: a cold start runs from here to the first tab frame (core/perf/marks)
markStart("cold");

export default function RootLayout() {
  // a root mounted again in the same run (Android took the window and left the app running) opens where the person was (nav/resume-place.ts)
  useState(() => resumePlace.mounted());
  useA11yBootstrap();
  // the web: a look chosen in another tab or window of the app is this one's too (design/sync-tabs.web.ts)
  useEffect(() => followOtherTabs(), []);
  useScreenOrientation();
  // the web build: a tab left open moves onto a newer deploy when nothing would be lost (features/update/web-reload.ts)
  useWebReload();
  // a browser that drives the web build (the login runner's companion page) asks it for the level the server acts at (features/vault/fill-status.ts)
  useFillStatus(useSession((s) => s.chat));
  // the menu bar says where the Sylo lives; the name of a computer it lives on is the person's, from the device list (features/hands/usePlace.ts)
  useHomePlace();
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* why Never: every primitive picks its own calm twin from the live setting (useReducedMotion);
          Reanimated’s System default would turn those twins (fades, the press beat) into hard cuts */}
      <ReducedMotionConfig mode={ReduceMotion.Never} />
      <LanguageProvider>
        <KeyboardProvider>
          <ThemeProvider>
            {MOCK ? null : <SessionBridge />}
            {/* the web build's key page: one frame for the page's life, shown only while a set-up or an unlock is pending (features/web-device) */}
            <KeyFrameHost />
            {/* the app's own boundary: a render error anywhere under it is reported with React's component stack (core/errors), which the router's boundary never gets */}
            <AppErrorBoundary fallback={(retry) => <RootFallback retry={retry} />}>
              {/* a build whose crypto core can't follow the account's chain any more (a head it predates) shows only "Update Sylo" over the
              app, and does nothing else (features/update/UpdateRequired.tsx) */}
              <UpdateRequiredGate>
                {/* a device "Remove and lock out" on another one signed out says so over the app until the person goes on to pair it again
                (features/signed-out/SignedOut.tsx) */}
                <SignedOutGate>
                  <OwnerOnly>
                    <BriefChangedNotice />
                  </OwnerOnly>
                  {/* a build that updates itself (Sylo Dev) says so in a strip over the app, and the desktop app's window in a line of its own; any
            other build renders its children as they are */}
                  <View style={FILL}>
                    {/* the Sylo sky or the person's picture, under everything from the window's own top: an update's strip (below) lies on it, and
                    the fades, placed in the window's own coordinates, line up with it however tall that strip is */}
                    <RootBackdrop />
                    <UpdateFrame>
                      <DesktopUpdateFrame>
                        <PageInsets>
                          <RootStack />
                        </PageInsets>
                      </DesktopUpdateFrame>
                    </UpdateFrame>
                  </View>
                  <UpdatePill />
                </SignedOutGate>
              </UpdateRequiredGate>
            </AppErrorBoundary>
          </ThemeProvider>
        </KeyboardProvider>
      </LanguageProvider>
    </GestureHandlerRootView>
  );
}

/** The guest page (core/guest.ts): every route but Code and the sign-in routes goes to Code. The one place that rule lives. */
function GuestGuard() {
  const [first, second] = useSegments().filter((x) => x !== "(app)");
  if (!useGuest() || guestMayVisit(first, second)) return null;
  return <Redirect href="/code" />;
}

const FILL = { flex: 1 } as const;

/** The Sylo appearance's time-of-day sky or the person's picture: the page is clear over it, and it is drawn under everything. */
function RootBackdrop() {
  const { sky } = useTheme();
  return sky ? <SkyBackdrop /> : null;
}

function RootStack() {
  const { colors, isDark, sky, background, scheme } = useTheme();
  // where the person goes, one entry per screen, in the app's own log
  useNavLog();
  // and the last place under the tabs is kept, for a root that is mounted again (nav/resume-place.ts)
  useKeepPlace();
  // the desktop window's title bar, the colour of the page under it: on the sky or a picture the page is clear, so its top colour (a clear colour
  // is never sent, and the window kept the last mode's colour)
  const photoTop = useDrawnPhoto((p) => (sky && background === "photo" ? (p?.colors[scheme].top ?? null) : null));
  const skyTop = useSky((st) => (sky && background === "sky" ? (st.sky?.colors[0] ?? null) : null));
  useWindowTint(photoTop ?? skyTop ?? colors.bg.canvas, 0);
  // The gate, at the router: the app opens only to someone signed in, past the phone check, whose Sylo has a
  // name, and who has agreed on this device; anyone else reaches onboarding alone, whatever path they took
  // here (a returning sign-in, a deep link, a reload). Every route that is not onboarding is protected.
  const open = useAppOpen();
  const agent = useAgentName();
  // at launch, what this device kept is still being read: the routes wait for it, so a link into the app (a reload,
  // a deep link) isn't turned away by a gate that's only closed because the session hasn't loaded yet
  const settling = useSession((s) => !MOCK && (sessionPhase(s) === "loading" || holdsForCache(s, Platform.OS)));
  // and the shell's chrome (the icon font, the face's picture) is held with them on the web: the first frame has its glyphs and its face (nav/chrome-ready.ts)
  const chrome = useChromeReady();
  const loading = settling || !chrome;
  // an address of the sign-in walk opened as it is (a link to the code step, a reload mid-walk) waits for the walk's screens as well, which the web fetches
  // as a chunk of their own (src/lazy/walk-screen): its first frame is the step itself, never the canvas a screen still on its way draws
  const walk = useWalkReady(useSegments()[0] === "(onboarding)");
  // why: only the first read holds the routes; a later loading (sign-in's standing check) must never unmount the
  // screen under the person
  const [started, setStarted] = useState(!loading && walk);
  if (!loading && walk && !started) setStarted(true);
  // the session's phase settled on anything but the chat's (signed out, verifying, joining, meeting): no kept chat to wait for
  const away = useSession((s) => MOCK || (sessionPhase(s) !== "loading" && sessionPhase(s) !== "ready"));
  useEffect(() => {
    if (away) firstFrame.send({ kind: "away" });
  }, [away]);
  // and the sign-in walk is where it goes next (signed out, a browser's login, a Sylo still to meet): the web fetches the walk's screens now (src/lazy/walk-screen)
  useEffect(() => {
    if (away && !open) preloadWalk();
  }, [away, open]);
  // a launch onto another app (a link into the Hub, Drive or a Feed card, a notification) never mounts the chat the launch screen waits for; and why
  // the launch screen left is written down (nav/use-launch-place.ts)
  useLaunchPlace(started);
  // a route over the app opened by its address (a reload) has the chat under it, as it had before the reload
  useAppUnder(started, open);
  const navTheme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.bg.canvas,
        card: colors.bg.canvas,
        text: colors.text.primary,
        border: colors.separator,
        primary: colors.accent.solid,
      },
    };
  }, [isDark, colors]);

  return (
    <NavThemeProvider value={navTheme}>
      <StatusBar style={isDark ? "light" : "dark"} />
      <GuestGuard />
      <View style={{ flex: 1, backgroundColor: colors.bg.canvas }} onLayout={onRootLaidOut}>
        {/* everything a sticker's celebration covers: hidden from screen readers and the keyboard while a card shows */}
        <CelebrationCover>
          {started ? (
            <Stack
              screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg.canvas } }}
              // the web's stack draws no transition: the app opening after the walk fades in there as it does on a phone (features/onboarding/StepFade.tsx)
              screenLayout={({ route, children }) => (route.name === "(app)" ? <AppArrival>{children}</AppArrival> : children)}
            >
              <Stack.Screen name="index" options={{ animation: "none" }} />
              <Stack.Screen name="(onboarding)" options={{ animation: "none" }} />
              <Stack.Protected guard={open}>
                {/* why: leaving onboarding is a change of place, not depth: a cross-fade, no back swipe */}
                <Stack.Screen name="(app)" options={{ animation: "fade", gestureEnabled: false }} />
                {/* Settings: a sheet over the app (pages push inside it; swipe down to close on iOS). The web:
                transparent, so the app stays in view under the overlay’s dimmed backdrop (SettingsShell) */}
                <Stack.Screen
                  name="settings"
                  // a sheet-only link gets its own route, never the copy mounted ahead (it keeps the presentation it was mounted with: nav/settings-links)
                  dangerouslySingular={(_name, params) => settingsRouteId(params as { state?: State } | undefined)}
                  options={({ route }) =>
                    Platform.OS === "web"
                      ? { presentation: "transparentModal", animation: "none", contentStyle: { backgroundColor: "transparent" } }
                      : // a link that opens only a sheet of Settings (a receipt's View, Connect email, a model's notice: nav/settings-links) lies over the page the
                        // person was on, as the web does; a page opens as the modal
                        opensOnlySheet((route.params as { state?: State } | undefined)?.state)
                        ? detailOptions
                        : { presentation: "modal" }
                  }
                />
                {/* Your Sylo: Sylo's own page, a sheet from tapping Sylo (Chat's header, Today's chip). The web:
                transparent (its page paints its own canvas), so it lies over the page you’re on */}
                <Stack.Screen
                  name="sylo"
                  options={
                    Platform.OS === "web" ? { presentation: "transparentModal", contentStyle: { backgroundColor: "transparent" } } : { presentation: "modal" }
                  }
                />
                {/* All notes (Mepedia → All notes): the app's one sheet (@/ui/DetailSheet) over the
                globe, presented from this root stack on every platform */}
                <Stack.Screen name="notes" options={detailOptions} />
                {/* Feed instructions (the Feed's "Customize feed" control): what the feed covers, in the person's words */}
                <Stack.Screen name="feed-instructions" options={detailOptions} />
                {/* An idea, opened (a card on the Ideas tab): the app's detail panel (@/ui/DetailSheet) over the list, on every platform */}
                <Stack.Screen name="idea" options={detailOptions} />
                {/* A task, opened from anywhere (Tasks, Chat, the Journal, a search, a link): the one task detail, a sheet over the page it came from */}
                <Stack.Screen name="task/[id]" options={detailOptions} />
                {/* The chats with people: the list, one chat, and a new message, which is a sheet over the list. All three go to Chat where there are none */}
                <Stack.Screen name="chats/index" />
                <Stack.Screen name="chats/[id]" />
                <Stack.Screen name="chats/new" options={detailOptions} />
                {/* Groups: one group, and three sheets: a new group, an invite before joining, and a group's page */}
                <Stack.Screen name="chats/groups/[id]" />
                <Stack.Screen name="chats/groups/new" options={detailOptions} />
                <Stack.Screen name="chats/groups/invite/[id]" options={detailOptions} />
                <Stack.Screen name="chats/groups/page/[id]" options={detailOptions} />
                {/* A routine, opened from Tasks' Routines (or the Journal): its edit page, the app's one sheet over the page it came from */}
                <Stack.Screen name="routine/[id]" options={detailOptions} />
                {/* the pod's live browser: full screen, a true modal across folds. The web lies it over the page you are on: a wide window
                draws it as a right-hand panel beside the chat (takeover/TakeoverPanel.tsx), a narrow one paints its own full screen */}
                <Stack.Screen
                  name="browser"
                  options={
                    Platform.OS === "web"
                      ? { presentation: "transparentModal", animation: "none", contentStyle: { backgroundColor: "transparent" } }
                      : { presentation: "fullScreenModal" }
                  }
                />
                {/* a call Sylo makes for you (features/call): full screen, minimised to the mini call over the app */}
                <Stack.Screen name="call" options={{ presentation: "fullScreenModal" }} />
                {/* a document Sylo wrote, to read (chat's document card; artifacts/DocumentScreen): pushed over what opened it, so Back lands
                where you were. The web lies it over the page you are on (it paints its own canvas), so the chat under it keeps its scroll */}
                <Stack.Screen
                  name="document"
                  options={
                    Platform.OS === "web" ? { presentation: "transparentModal", animation: "none", contentStyle: { backgroundColor: "transparent" } } : {}
                  }
                />
                {/* a file of your Drive, full screen on its dark stage (features/library/FilePreview): a task over the shell, so the tab bar is not under it.
                The web lies it over the page you are on, like a document */}
                <Stack.Screen
                  name="file/[id]"
                  options={
                    Platform.OS === "web"
                      ? { presentation: "transparentModal", animation: "none", contentStyle: { backgroundColor: "transparent" } }
                      : { presentation: "fullScreenModal", animation: "fade" }
                  }
                />
                {/* an email on its own screen (the draft card's expand control, or the composer's "+"): full screen, over the chat it came from */}
                <Stack.Screen name="email-draft" options={{ presentation: "fullScreenModal", animation: "fade" }} />
                {/* Chat history: your conversations and New chat (a sheet on the phone, a dialog on the web) */}
                <Stack.Screen name="history" options={detailOptions} />
                {/* Report a reply: Google Play and the App Store ask for it inside the app (a sheet / a dialog) */}
                <Stack.Screen name="report-reply" options={detailOptions} />
                {/* Report a person: App Store 1.2 and Google Play's user-content policy ask for it inside the app (a sheet / a dialog) */}
                <Stack.Screen name="report-person" options={detailOptions} />
                {/* Computer use's setup over the app, in the desktop window: its first run, and the sidebar's This Mac row (a dialog) */}
                <Stack.Screen name="mac-setup" options={detailOptions} />
                {/* moving your Sylo to the cloud, over Pod in the window of the computer that leaves: the move goes on, so no swipe back */}
                <Stack.Screen name="moving-to-cloud" options={{ gestureEnabled: false }} />
                {/* Manage apps (the Hub's own page opens it): which apps sit in the tab bar, which in the sidebar and which nowhere */}
                <Stack.Screen name="manage-apps" options={detailOptions} />
                <Stack.Screen name="lab" />
                <Stack.Screen name="clamp-vectors" />
                <Stack.Screen name="apps-host-probe" />
                <Stack.Screen name="app-card" />
              </Stack.Protected>
            </Stack>
          ) : null}
          {/* the owner's own, over every page: a guest's page has none of it (features/guest/OwnerOnly.tsx) */}
          <OwnerOnly>
            {/* the call while you use the app: the call nav in the bar's place, or a card you drag anywhere (it hides itself otherwise) */}
            <CallDock />
            {/* the one player for every sound that is not a voice message: Music, a chat card, Drive (src/audio); on Chat it is part of the composer */}
            {started ? <GlobalPlayerSlot /> : null}
            {/* a deletion that waits, on every screen of every device of the account, with the way to keep the account (src/core/deletion) */}
            {started ? <DeletionNotice /> : null}
            {/* the desktop app: a device asking to join, a sheet over the conversation (features/pairing/JoinAskSheet.tsx); a phone's notice opens Add a device */}
            {started && open && DESKTOP ? <JoinAskHost /> : null}
            {/* a purchase waiting on you: the card, its security code and Pay, one sheet over whatever you are looking at, the live view of the task too (features/chat/cards/requests/PaySheet.tsx) */}
            {started && open ? <PaySheetHost name={agent} /> : null}
            {/* the updated Terms, once, over whatever the person is looking at, where this device can record the agreement (features/people/TermsSheet.tsx) */}
            {started && open && !MOCK ? <TermsSheetHost /> : null}
          </OwnerOnly>
        </CelebrationCover>
        <OwnerOnly>
          {/* a sticker earned, celebrated over everything, when nothing is in the way (features/stickers/celebrate) */}
          {started ? <CelebrationHost /> : null}
          {/* a task finished while the app is open: a banner from the top, ahead of any sticker's card (features/notify) */}
          {started ? <BannerHost /> : null}
        </OwnerOnly>
        {/* the launch screen again, over the chat, until its kept messages are drawn (core/chat/first-frame.ts) */}
        <LaunchCover />
      </View>
    </NavThemeProvider>
  );
}
