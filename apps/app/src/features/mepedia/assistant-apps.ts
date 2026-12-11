/**
 * Which AI apps are on this phone, and opening one: where the import (the Import card in Chat, Mepedia's Import) sends the person to ask
 * another app what it remembers about them.
 *
 *   const apps = await installedAssistantApps();   // ["chatgpt", "gemini"]: the ones that can be opened, in the list's order
 *   const app = preferredAssistantApp(apps);       // the first installed, else ChatGPT
 *   await openAssistantApp(app);                   // the app when it is here, else its web page: "app" or "link"
 *
 * - Android asks the `sylo-apps` module (modules/sylo-apps), which holds the packages itself: the words here are the only thing it is given.
 * - iOS asks `canOpenURL` of each app's scheme, which app.json declares in `LSApplicationQueriesSchemes`. The three schemes are not
 *   documented by their apps and are unconfirmed on a device: a wrong one reads as "not installed", and opening still works, as the app's
 *   https address opens the installed app through its universal link and Safari otherwise.
 * - The web has none: opening is a new tab on the app's https address (`openInNewTab`, core/links/new-tab.ts: `noopener,noreferrer`), never the
 *   chat's own tab.
 * - Every address opened comes from ./assistants.ts, never from a message, a block or a page.
 */
import * as Linking from "expo-linking";
import { Platform } from "react-native";
import { SyloApps } from "../../../modules/sylo-apps";
import { openInNewTab } from "../../core/links/new-tab";
import { openApp, openSystem } from "../../core/links/open-url";
import { ASSISTANTS, type ImportFrom } from "./assistants";

export const ASSISTANT_APP_WORDS = ["chatgpt", "claude", "gemini"] as const;
export type AssistantApp = (typeof ASSISTANT_APP_WORDS)[number];

/** The listed apps, in the order the first installed one is picked, with the assistant each is and the URL scheme iOS asks about. */
export const ASSISTANT_APPS: readonly { readonly word: AssistantApp; readonly from: ImportFrom; readonly scheme: string }[] = [
  { word: "chatgpt", from: "ChatGPT", scheme: "chatgpt" },
  { word: "claude", from: "Claude", scheme: "claude" },
  { word: "gemini", from: "Gemini", scheme: "googlegemini" },
];

/** What this platform can do about apps: swapped for a fake in tests. */
export type AppPorts = {
  readonly os: string;
  readonly native: { installed(): string[]; open(word: string): boolean } | null;
  canOpenURL(url: string): Promise<boolean>;
  openURL(url: string): Promise<unknown>;
  /** Opens the app by its address when it answers to it, else the web address (core/links/open-url.ts `openApp`). */
  openApp(appUrl: string | undefined, webUrl: string): Promise<unknown>;
};

/** What opening an address does things with: swapped for fakes in tests. */
export type LinkIo = {
  openTab(url: string): unknown;
  openLink(url: string): Promise<unknown>;
};

const DEVICE_LINKS: LinkIo = {
  openTab: (url) => openInNewTab(url),
  openLink: (url) => openSystem(url),
};

/** Opens an https address: on the web a NEW tab (the chat's own tab stays where it is), elsewhere the system's way to open a link. */
export function openAddress(url: string, os: string = Platform.OS, io: LinkIo = DEVICE_LINKS): Promise<unknown> {
  return os === "web" ? Promise.resolve(io.openTab(url)) : io.openLink(url);
}

const DEVICE: AppPorts = {
  os: Platform.OS,
  native: SyloApps,
  canOpenURL: (url) => Linking.canOpenURL(url),
  openURL: (url) => openAddress(url),
  openApp: (appUrl, webUrl) => openApp(appUrl, webUrl),
};

function isApp(word: string): word is AssistantApp {
  return (ASSISTANT_APP_WORDS as readonly string[]).includes(word);
}

/** The listed apps this device can open, in the list's order; none on the web, and none when asking fails. */
export async function installedAssistantApps(ports: AppPorts = DEVICE): Promise<AssistantApp[]> {
  try {
    if (ports.os === "android") {
      const have = new Set(ports.native?.installed() ?? []);
      return ASSISTANT_APPS.filter((app) => have.has(app.word)).map((app) => app.word);
    }
    if (ports.os === "ios") {
      const asked = await Promise.all(ASSISTANT_APPS.map((app) => ports.canOpenURL(`${app.scheme}://`).catch(() => false)));
      return ASSISTANT_APPS.filter((_, i) => asked[i]).map((app) => app.word);
    }
  } catch {
    // an app that can't be asked about is one that isn't there
  }
  return [];
}

/** The app to open: the first of the installed ones in the list's order, ChatGPT when none is or none could be told. */
export function preferredAssistantApp(installed: readonly string[]): AssistantApp {
  return ASSISTANT_APPS.find((app) => installed.includes(app.word))?.word ?? "chatgpt";
}

/** The assistant a word is, for the import's `from`. */
export function assistantOfApp(word: AssistantApp): ImportFrom {
  return ASSISTANT_APPS.find((app) => app.word === word)?.from ?? "ChatGPT";
}

let lastOpened: { app: AssistantApp; at: number } | undefined;

/** When an AI app was last opened from here (this run of the app), or undefined: the paste check reads it as a sign a memory dump is coming back. */
export function assistantAppOpenedAt(): number | undefined {
  return lastOpened?.at;
}

/** The AI app last opened from here, which the paste check names a dump as coming from; undefined if none was opened this run of the app. */
export function assistantAppOpened(): { app: AssistantApp; at: number } | undefined {
  return lastOpened;
}

let lastSite: { from: ImportFrom; at: number } | undefined;

/** Remembers that `from`'s site (an assistant with no app of its own to open, such as Muse) was opened from here, as `assistantOpened` says. */
export function noteSiteOpened(from: ImportFrom): void {
  lastSite = { from, at: Date.now() };
}

/** The assistant opened last from here, an app or a site, for the paste check to name a dump as coming from; undefined if none was this run. */
export function assistantOpened(): { from: ImportFrom; at: number } | undefined {
  const app = lastOpened === undefined ? undefined : { from: assistantOfApp(lastOpened.app), at: lastOpened.at };
  if (app === undefined || (lastSite !== undefined && lastSite.at >= app.at)) return lastSite;
  return app;
}

/**
 * Opens `word`'s app, or its web page when the app isn't here or can't be opened: "app" when Android launched it, "link" for the https
 * address (which iOS and Android may hand to the installed app themselves). Never throws for a link that can't open: it says "link" anyway.
 */
export async function openAssistantApp(word: string, ports: AppPorts = DEVICE): Promise<"app" | "link"> {
  if (!isApp(word)) return "link";
  lastOpened = { app: word, at: Date.now() };
  if (ports.os === "android" && ports.native !== null) {
    try {
      if (ports.native.open(word)) return "app";
    } catch {
      // the link below is the way in when the app won't open
    }
  }
  const assistant = ASSISTANTS[assistantOfApp(word)];
  await (ports.os === "ios" || ports.os === "android" ? ports.openApp(assistant.app, assistant.url) : ports.openURL(assistant.url)).catch(() => undefined);
  return "link";
}
