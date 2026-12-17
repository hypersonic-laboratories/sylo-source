/**
 * Settings: a sheet over the app with its own stack (a sheet
 * with Close, swiped down to dismiss on iOS; pages push inside it). A content-heavy sheet
 * is opaque on the grouped ground.
 *
 * No system header on any platform: each page draws its own top (features/settings/parts, nav/PageTop): a large title, Close on the root and on
 * any page a link opened Settings on (the first of the stack has no Back), Back on the rest, the header fade over what scrolls under it. The swipe
 * back is the stack's own and stays on with the header gone.
 * The web: SettingsShell draws the founder's overlay, a two-pane modal from 840 wide (the tabs on
 * the left, this stack in the right pane), the phone's pages below that; one tree at every width.
 * The root Stack presents this group as a modal (app/_layout.tsx).
 *
 * The tabs are routes (General is the index): computer (the desktop app's window only), connectors, wallet,
 * logins, autonomy, messaging, phone, devices, data, help, legal. Pushed inside them: plan, pod, appearance,
 * account, name, your-name, custom-words, computer-app, vault/*, voice-clone, calls/*, feedback, about. Over them (a dialog on the web, a
 * sheet or a page on the phone): report, logout, disconnect, computer-setup, chrome, custom-word, and the shared connect-sheet.
 */
import { t } from "@lingui/core/macro";
import { type Href, Redirect, router, Stack, useSegments } from "expo-router";
import { useEffect, useState } from "react";
import { Platform } from "react-native";

import { useTheme } from "@/design";
import { CallsSoonSheet } from "@/features/calls/CallsSoonSheet";
import { useCallsTurnedAway } from "@/features/calls/live";
import { dialogOptions } from "@/features/settings/shell/dialog";
import { takePlace } from "@/features/settings/shell/place";
import { SettingsShell } from "@/features/settings/shell/SettingsShell";
import { HIDDEN_SETTINGS_ROUTES } from "@/features/settings/shell/tabs";
import { useLanguageUpdates } from "@/i18n/updates";
import { SETTINGS_SHEETS } from "@/nav/settings-links";
import { entryRoute, useAgentName, useOnboarding } from "@/state/onboarding";

// why: a link straight to a page (/settings/plan from a notification, the web address bar, a dev
// launch) still opens with Settings beneath it, so iOS shows "‹ Settings" and Back never strands you
export const unstable_settings = { anchor: "index" };

/** The pages of phone calls (and the pages pushed inside them): turned away while calls are coming soon for this account. */
const CALLS_PAGES: ReadonlySet<string> = new Set(["phone", "voice-clone", "calls"]);

export default function SettingsLayout() {
  // a page this build doesn't have (release.ts: Wallet, Connectors, Pod, …) goes where the app opens
  // (signed in: Chat; signed out: Arrival), like every other cut route
  const onboarded = useOnboarding((s) => s.onboarded);
  const consentedAt = useOnboarding((s) => s.consentedAt);
  const segments = useSegments() as string[];
  const page = segments[segments.indexOf("settings") + 1];
  // a person a row sent out of Settings (Data controls → a page in Mepedia) comes back to the page they left: once, as Settings opens
  // at its first page, and only for a while (features/settings/shell/place). Opened anywhere else, the place is let go.
  useEffect(() => {
    const place = takePlace(Date.now());
    if (place !== undefined && page === undefined) router.push(place as Href);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // a page of calls reached with no row (a typed address, history, a deep link) while calls are coming soon for this account goes back to
  // Settings with the Coming soon sheet, as the greyed rows do (features/calls/live): once the first sync says the edge offers none
  const callsAway = useCallsTurnedAway() && page !== undefined && CALLS_PAGES.has(page);
  const [callsSheet, setCallsSheet] = useState(false);
  useEffect(() => {
    if (!callsAway) return;
    setCallsSheet(true);
    router.dismissTo("/settings" as Href);
  }, [callsAway]);
  if (page && HIDDEN_SETTINGS_ROUTES.has(page)) return <Redirect href={entryRoute({ onboarded, consentedAt }) as Href} />;
  return (
    <SettingsShell>
      <SettingsStack />
      {callsSheet ? <CallsSoonSheet onClose={() => setCallsSheet(false)} /> : null}
    </SettingsShell>
  );
}

function SettingsStack() {
  const { colors } = useTheme();
  const name = useAgentName();
  useLanguageUpdates();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg.grouped },
      }}
    >
      <Stack.Screen name="index" options={{ title: t`Settings` }} />
      <Stack.Screen name="plan" options={{ title: t`Plan & Sparks` }} />
      <Stack.Screen name="sparks-usage" options={{ title: t`Where your Sparks went` }} />
      <Stack.Screen name="sparks-usage-apps" options={{ title: t`Hub apps` }} />
      <Stack.Screen name="add-device" options={{ title: t`Add a device` }} />
      <Stack.Screen name="pod" options={{ title: t`Pod` }} />
      <Stack.Screen name="installed" options={{ title: t`Apps, skills & souls` }} />
      <Stack.Screen name="installed-item" options={{ title: t`Apps, skills & souls` }} />
      {/* a card or a login: the page sets its own title (the card's name, the site) */}
      <Stack.Screen name="vault/[id]" options={{ title: "" }} />
      <Stack.Screen name="vault/add-login" options={{ title: t`Add a login` }} />
      <Stack.Screen name="vault/add-code" options={{ title: t`Add an authenticator code` }} />
      <Stack.Screen name="vault/add-card" options={{ title: t`Add a card` }} />
      <Stack.Screen name="vault/details" options={{ title: t`Personal details` }} />
      <Stack.Screen name="autonomy" options={{ title: t`Autonomy` }} />
      <Stack.Screen name="connectors" options={{ title: t`Connectors` }} />
      {/* a connector's accounts, from its View */}
      <Stack.Screen name="connector" options={{ title: t`Connector` }} />
      <Stack.Screen name="appearance" options={{ title: t`Appearance` }} />
      {/* the background editor, from Appearance */}
      <Stack.Screen name="background" options={{ title: t`Background` }} />
      <Stack.Screen name="language" options={{ title: t`Language` }} />
      {/* Look became Appearance: its route redirects there */}
      <Stack.Screen name="look" options={{ title: t`Appearance` }} />
      <Stack.Screen name="about" options={{ title: t`About Sylo` }} />
      {/* the founder's tabs: each a page on the phone, a tab of the web's modal */}
      <Stack.Screen name="account" options={{ title: t`Account` }} />
      <Stack.Screen name="recovery-words" options={{ title: t`Recovery words` }} />
      {/* the designed Kit on the account's real words, from the Tasks starter "Save your Emergency Kit" */}
      <Stack.Screen name="emergency-kit" options={{ title: t`Emergency Kit`, headerShown: false }} />
      <Stack.Screen name="unlock-log" options={{ title: t`Unlock Log` }} />
      {/* the plain page Connectors replaced: its route redirects there */}
      <Stack.Screen name="accounts" options={{ title: t`Connectors` }} />
      <Stack.Screen name="routines" options={{ title: t`Routines` }} />
      <Stack.Screen name="name" options={{ title: t`Name` }} />
      <Stack.Screen name="your-name" options={{ title: t`Your name` }} />
      <Stack.Screen name="custom-words" options={{ title: t`Custom words` }} />
      <Stack.Screen name="details" options={{ title: t`Personal Info` }} />
      <Stack.Screen name="learned" options={{ title: t`What ${name} learned` }} />
      {/* this Mac's tab, in the desktop app's window: an app's or a folder's page sets its own title, and setup is a dialog over the tab */}
      <Stack.Screen name="computer" options={{ title: t`Computer use` }} />
      <Stack.Screen name="computer-app" options={{ title: "" }} />
      <Stack.Screen name="wallet" options={{ title: t`Wallet` }} />
      <Stack.Screen name="logins" options={{ title: t`Logins` }} />
      <Stack.Screen name="never-fill" options={{ title: t`Sites never signed in to` }} />
      {/* Permissions became Autonomy: its route redirects there */}
      <Stack.Screen name="permissions" options={{ title: t`Autonomy` }} />
      <Stack.Screen name="messaging" options={{ title: t`Messaging channels` }} />
      <Stack.Screen name="model" options={{ title: t`Model` }} />
      <Stack.Screen name="phone" options={{ title: t`Phone calls` }} />
      <Stack.Screen name="voice-clone" options={{ title: t`Your voice` }} />
      <Stack.Screen name="calls/index" options={{ title: t`Calls` }} />
      {/* one call: the page sets its own title (the business) */}
      <Stack.Screen name="calls/[id]" options={{ title: "" }} />
      <Stack.Screen name="devices" options={{ title: t`Devices` }} />
      {/* one device, Mac or web login: the page sets its own title */}
      <Stack.Screen name="device/[id]" options={{ title: "" }} />
      <Stack.Screen name="data" options={{ title: t`Data controls` }} />
      <Stack.Screen name="ai-data" options={{ title: t`AI & your data` }} />
      <Stack.Screen name="ai-consent" options={{ title: t`Sharing with AI services` }} />
      <Stack.Screen name="activity" options={{ title: t`Activity` }} />
      <Stack.Screen name="help" options={{ title: t`Help & support` }} />
      <Stack.Screen name="feedback" options={{ title: t`Submit feedback` }} />
      <Stack.Screen name="legal" options={{ title: t`Legal info` }} />
      <Stack.Screen name="privacy" options={{ title: t`Privacy` }} />
      <Stack.Screen name="blocked" options={{ title: t`Blocked people` }} />
      <Stack.Screen name="sharing" options={{ title: t`Sharing` }} />
      {/* People (multiplayer): the list, a contact's page (its title is their name) and My card */}
      <Stack.Screen name="people/index" options={{ title: t`People` }} />
      <Stack.Screen name="people/[id]" options={{ title: "" }} />
      <Stack.Screen name="people/card" options={{ title: t`My card` }} />
      {/* every route that draws its own sheet, the app's one sheet (a transparent modal), from the one list a link reads to open Settings over the page
          the person was on (nav/settings-links): a route is a sheet by being in it. Before a provider's sign-in (connect-sheet), a disconnect, a custom
          word, a detail, Computer use's setup, Sylo in Chrome, adding / fixing / removing a model and a connection's detail, one event of Activity, a
          messaging channel's setup, Log out */}
      {[...SETTINGS_SHEETS].map((name) => (
        <Stack.Screen key={name} name={name} options={dialogOptions(colors.bg.canvas)} />
      ))}
      {/* Report an issue: a page on the phone; on the web a dialog over Settings, or over the app when
          the web shell’s menu opens it alone */}
      <Stack.Screen name="report" options={Platform.OS === "web" ? dialogOptions(colors.bg.canvas) : { title: t`Report an issue` }} />
    </Stack>
  );
}
