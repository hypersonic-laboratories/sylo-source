/**
 * Settings' tabs (the founder's list, Sylo's words): the web's two-pane modal lists them on its left,
 * the phone lists them as rows. One table, so the two never drift.
 *
 *   General · Appearance
 *   <your Sylo's name>   Connectors · Autonomy · Computer use · Messaging channels · Phone calls
 *   Vault                Wallet · Logins · Personal Info
 *   Security             Devices · Data controls
 *                        Help & support · Legal info          (then Sign out, at the foot)
 *
 * In groups, each under a quiet label (`TAB_GROUPS`), so thirteen tabs read as four kinds of thing: what your Sylo does and where it reaches, what
 * it keeps for you, who and what can open your account, and help. The most important still come first (Connectors). General is the tab Settings
 * opens on (Usage, Language, Security), and Appearance has its tab under it (one place for how the app looks,
 * rather than a group of General that opened a page with more of it); Personal Info shows once this build has its page (`RELEASE.settings.details`).
 *
 * Computer use is this Mac's tab: only in the desktop app's window, in a build that has it, and only once the Mac's native host says it
 * has hands (`useSettingsTabs`). The Macs linked to your Sylo are in Devices, with the rest. Otherwise the list is the same on every screen.
 *
 * Every tab is a route (selection lives in the URL): General is /settings itself, the rest
 * /settings/<id>. A page pushed from a tab (Plan & Sparks from General, a card from Wallet, Submit
 * feedback from Help & support) keeps its tab lit: `tabOfRoute` says whose it is.
 */
import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";
import type { SymbolViewProps } from "expo-symbols";

import { MOCK } from "@/api/config";
import { HANDS_HERE, useHands } from "@/features/hands/store";
import { AI_CONSENT_ASKED } from "@/features/onboarding/ai-consent";
import { RELEASE } from "@/release";

import { SETTINGS_SHEETS } from "../../../nav/settings-links";

export type SettingsTabId =
  | "general"
  | "appearance"
  | "computer"
  | "connectors"
  | "wallet"
  | "logins"
  | "details"
  | "autonomy"
  | "messaging"
  | "slack"
  | "phone"
  | "devices"
  | "data"
  | "help"
  | "legal";

export type SettingsTab = {
  id: SettingsTabId;
  title: string;
  href: Href;
  /** Outline glyphs (the reference's sidebar; SF Symbols on iOS, Material Symbols elsewhere). */
  icon: SymbolViewProps["name"];
};

const ALL_SETTINGS_TABS: readonly SettingsTab[] = [
  { id: "general", title: "General", href: "/settings", icon: { ios: "gearshape", android: "settings", web: "settings" } },
  { id: "appearance", title: "Appearance", href: "/settings/appearance" as Href, icon: { ios: "paintbrush", android: "palette", web: "palette" } },
  { id: "connectors", title: "Connectors", href: "/settings/connectors", icon: { ios: "app.connected.to.app.below.fill", android: "hub", web: "hub" } },
  { id: "autonomy", title: "Autonomy", href: "/settings/autonomy", icon: { ios: "dial.medium", android: "tune", web: "tune" } },
  { id: "computer", title: "Computer use", href: "/settings/computer" as Href, icon: { ios: "macbook", android: "laptop_mac", web: "laptop_mac" } },
  { id: "messaging", title: "Messaging channels", href: "/settings/messaging", icon: { ios: "bubble.left.and.bubble.right", android: "forum", web: "forum" } },
  { id: "slack", title: "Slack", href: "/settings/slack" as Href, icon: { ios: "number", android: "tag", web: "tag" } },
  { id: "phone", title: "Phone calls", href: "/settings/phone", icon: { ios: "phone", android: "call", web: "call" } },
  { id: "wallet", title: "Wallet", href: "/settings/wallet", icon: { ios: "creditcard", android: "credit_card", web: "credit_card" } },
  { id: "logins", title: "Logins", href: "/settings/logins", icon: { ios: "key", android: "key", web: "key" } },
  {
    id: "details",
    title: "Personal Info",
    href: "/settings/details" as Href,
    icon: { ios: "person.text.rectangle", android: "badge", web: "badge" },
  },
  { id: "devices", title: "Devices", href: "/settings/devices", icon: { ios: "laptopcomputer.and.iphone", android: "devices", web: "devices" } },
  { id: "data", title: "Data controls", href: "/settings/data", icon: { ios: "externaldrive", android: "database", web: "database" } },
  { id: "help", title: "Help & support", href: "/settings/help", icon: { ios: "questionmark.circle", android: "help", web: "help" } },
  { id: "legal", title: "Legal info", href: "/settings/legal", icon: { ios: "doc.text", android: "description", web: "description" } },
];

/**
 * The tabs' groups, in order, each under a quiet label: none over General or over help, your Sylo's name over what it does, then the Vault and
 * Security. The tab list above is in the same order, so the arrow keys walk the tabs as they are seen.
 */
export type SettingsTabGroup = { key: "general" | "sylo" | "vault" | "safety" | "help"; ids: readonly SettingsTabId[] };
export const TAB_GROUPS: readonly SettingsTabGroup[] = [
  { key: "general", ids: ["general", "appearance"] },
  { key: "sylo", ids: ["connectors", "autonomy", "computer", "messaging", "slack", "phone"] },
  { key: "vault", ids: ["wallet", "logins", "details"] },
  { key: "safety", ids: ["devices", "data"] },
  { key: "help", ids: ["help", "legal"] },
];

/** A group's label in the language on screen (none for General and help): `name` is your Sylo's. */
export function groupTitle(key: SettingsTabGroup["key"], name: string): string | null {
  switch (key) {
    case "sylo":
      return name;
    case "vault":
      return t`Vault`;
    case "safety":
      return t`Security`;
    default:
      return null;
  }
}

/** The tabs to show, in their groups: a group whose tabs this build or this window leaves out is left out whole. */
export function groupTabs(tabs: readonly SettingsTab[]): { key: SettingsTabGroup["key"]; tabs: SettingsTab[] }[] {
  return TAB_GROUPS.map((g) => ({ key: g.key, tabs: g.ids.flatMap((id) => tabs.filter((tab) => tab.id === id)) })).filter((g) => g.tabs.length > 0);
}

/** Whether a tab is in this build (release.ts). Data controls is in every build: who receives what you write, the notes your Sylo keeps where Mepedia is real, and Delete account. */
const TAB_ON: Record<SettingsTabId, boolean> = {
  general: true,
  appearance: true,
  computer: HANDS_HERE,
  connectors: RELEASE.settings.connectors,
  wallet: true,
  logins: RELEASE.settings.logins,
  details: RELEASE.settings.details,
  autonomy: true,
  messaging: RELEASE.settings.messaging,
  slack: RELEASE.slack,
  phone: true,
  devices: true,
  data: true,
  help: true,
  legal: true,
};

/**
 * The tabs this build can have, in order. Computer use is among them only in the desktop app's window, and shows only on a Mac with hands.
 */
export const SETTINGS_TABS: readonly SettingsTab[] = ALL_SETTINGS_TABS.filter((t) => TAB_ON[t.id]);
const PLAIN: readonly SettingsTab[] = SETTINGS_TABS.filter((t) => t.id !== "computer");

/**
 * The tabs to show now: the web's left pane and the phone's rows both read this list. Computer use joins once this Mac says it has hands.
 */
export function useSettingsTabs(): readonly SettingsTab[] {
  const hasHands = useHands((s) => !!s.state);
  return hasHands ? SETTINGS_TABS : PLAIN;
}

/**
 * First segments under /settings that this build doesn't have (a hidden tab, or a page pushed from
 * one). The layout redirects them to General, so a stale link or address never opens a hidden page.
 */
export const HIDDEN_SETTINGS_ROUTES: ReadonlySet<string> = new Set([
  // not the desktop app's window, or a build without Computer use; a Mac without hands is turned away by the pages themselves
  ...(HANDS_HERE ? [] : ["computer", "computer-app", "computer-setup"]),
  // Sylo in Chrome: a build that has it (the dialog itself turns away a window that is not the desktop app's)
  ...(RELEASE.chromeExtension ? [] : ["chrome"]),
  ...(RELEASE.settings.connectors ? [] : ["connectors", "connector", "connector-permissions", "connect-sheet", "disconnect", "accounts"]),
  ...(RELEASE.settings.logins ? [] : ["vault", "logins", "never-fill"]),
  ...(RELEASE.settings.messaging ? [] : ["messaging", "channel"]),
  ...(RELEASE.slack ? [] : ["slack"]),
  ...(RELEASE.settings.details ? [] : ["details", "detail"]),
  ...(RELEASE.settings.recoveryWords ? [] : ["recovery-words", "emergency-kit"]),
  ...(RELEASE.settings.unlockLog ? [] : ["unlock-log"]),
  // People (multiplayer): only in a build that links people, with Privacy's Sharing
  ...(RELEASE.people ? [] : ["people", "sharing"]),
  // the AI consent's page, where the app asks it (the iPhone app); a dev build on sample data opens it anywhere, to look at it
  ...(AI_CONSENT_ASKED || MOCK ? [] : ["ai-consent"]),
]);

export const TAB: Record<SettingsTabId, SettingsTab> = Object.fromEntries(ALL_SETTINGS_TABS.map((t) => [t.id, t])) as Record<SettingsTabId, SettingsTab>;

/** A tab's title in the language on screen: `title` above is the English source the table is written in. */
export function tabTitle(id: SettingsTabId): string {
  switch (id) {
    case "general":
      return t`General`;
    case "appearance":
      return t`Appearance`;
    case "computer":
      return t`Computer use`;
    case "connectors":
      return t`Connectors`;
    case "wallet":
      return t`Wallet`;
    case "logins":
      return t`Logins`;
    case "details":
      return t`Personal Info`;
    case "autonomy":
      return t`Autonomy`;
    case "messaging":
      return t`Messaging channels`;
    case "slack":
      return t`Slack`;
    case "phone":
      return t`Phone calls`;
    case "devices":
      return t`Devices`;
    case "data":
      return t`Data controls`;
    case "help":
      return t`Help & support`;
    case "legal":
      return t`Legal info`;
  }
}

/** The glyph at the foot of the tabs. */
export const LOG_OUT_ICON: SymbolViewProps["name"] = { ios: "rectangle.portrait.and.arrow.right", android: "logout", web: "logout" };

/** Routes that lay over the page beneath them (a dialog on the web, a sheet on the phone): the tab is the page's below. */
export const OVERLAY_ROUTES: ReadonlySet<string> = new Set([...SETTINGS_SHEETS, "report"]);

/** Which tab a page in Settings' stack belongs to (its own, or the one it was pushed from). */
const ROUTE_TAB: Record<string, SettingsTabId> = {
  index: "general",
  plan: "general",
  "sparks-usage": "general",
  "sparks-usage-apps": "general",
  pod: "general",
  installed: "general",
  "installed-item": "general",
  backups: "general",
  appearance: "appearance",
  // the background's editor, opened from Appearance
  background: "appearance",
  language: "general",
  look: "appearance",
  account: "general",
  privacy: "general",
  blocked: "general",
  "recovery-words": "general",
  "emergency-kit": "general",
  "unlock-log": "general",
  accounts: "connectors",
  routines: "general",
  name: "general",
  "custom-words": "general",
  "custom-word": "general",
  learned: "general",
  computer: "computer",
  "computer-app": "computer",
  "computer-setup": "computer",
  chrome: "computer",
  "your-mac": "devices",
  connectors: "connectors",
  connector: "connectors",
  "connector-permissions": "connectors",
  "connect-sheet": "connectors",
  disconnect: "connectors",
  wallet: "wallet",
  "vault/add-card": "wallet",
  logins: "logins",
  "never-fill": "logins",
  "vault/add-login": "logins",
  "vault/add-code": "logins",
  "vault/details": "logins",
  details: "details",
  detail: "details",
  autonomy: "autonomy",
  permissions: "autonomy",
  messaging: "messaging",
  channel: "messaging",
  slack: "slack",
  phone: "phone",
  "voice-clone": "phone",
  "calls/index": "phone",
  "calls/[id]": "phone",
  devices: "devices",
  "device/[id]": "devices",
  "add-device": "devices",
  data: "data",
  "ai-data": "data",
  activity: "data",
  "activity-event": "data",
  help: "help",
  feedback: "help",
  report: "help",
  legal: "legal",
  about: "legal",
  "ai-consent": "legal",
};

/**
 * The tab for a route by its name in Settings' stack. A Vault item is a card (Wallet) or a login
 * (Logins): `isCard` answers for its id.
 */
export function tabOfRoute(name: string, params: Record<string, unknown> | undefined, isCard: (id: string) => boolean): SettingsTabId {
  if (name === "vault/[id]") {
    const id = typeof params?.id === "string" ? params.id : "";
    return isCard(id) ? "wallet" : "logins";
  }
  return ROUTE_TAB[name] ?? "general";
}

/**
 * Pages opened from the app rather than from a tab (the Emergency Kit, from Tasks): the sidebar lights none of its tabs for them, as a
 * page that is not any tab's would otherwise leave General lit.
 */
export const NO_TAB_ROUTES: ReadonlySet<string> = new Set(["emergency-kit"]);

/** The pages a tab opens at (no Back: you got there from the tabs). */
export const TAB_ROUTES: ReadonlySet<string> = new Set([
  "index",
  "appearance",
  "computer",
  "connectors",
  "wallet",
  "logins",
  "details",
  "autonomy",
  "messaging",
  "slack",
  "phone",
  "devices",
  "data",
  "help",
  "legal",
]);
