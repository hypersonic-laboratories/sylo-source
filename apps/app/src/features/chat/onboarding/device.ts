/** What the guided-start cards' taps do things with on this device (./actions says what they do). */
import { router } from "expo-router";

import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import { installedAssistantApps, noteSiteOpened, openAddress, openAssistantApp } from "@/features/mepedia/assistant-apps";
import { connectIntent } from "@/features/onboarding/connect/use-connectors";

import { type CardPorts, CONNECT_SHEET, cardActions } from "./actions";
import { liveOnboarding } from "./live";

const DEVICE_PORTS: CardPorts = {
  intend: (provider, again) => connectIntent.set(again === undefined ? { provider } : { provider, again }),
  push: (href) => router.push(href),
  copy: writeDeviceClipboard,
  installed: () => installedAssistantApps(),
  openApp: (word) => openAssistantApp(word),
  openSite: (url) => openAddress(url),
  noteSite: (from) => noteSiteOpened(from),
  skip: (step) => liveOnboarding.skip(step),
  tellPlace: (text) => liveOnboarding.tellPlace(text),
  locatePlace: () => liveOnboarding.locatePlace(),
  typePlace: (prefill) => liveOnboarding.typePlace(prefill),
};

/**
 * `Connect("email")`: the connect sheet for the person's email, not for one mailbox. Where their Sylo offers one mailbox the sheet opens on it,
 * as ./actions `connect` does; where it offers more, the sheet asks which first, and nothing here picks for them (the sheet reads what is
 * offered: features/onboarding/connect/ConnectSheet). A card that names an app (`connectApp`) still opens that app's sheet.
 */
function connectEmail(): void {
  connectIntent.set({ email: true });
  router.push(CONNECT_SHEET);
}

export const act = Object.assign(cardActions(DEVICE_PORTS), { connect: connectEmail });
