// What Share does on an item's page: the platform's share sheet where there is one, otherwise a copy of the link to the item. The link opens the item's own
// page (`/hub/page?id=…`) in the web app: on the web it is the address the person is on, on a phone it is this environment's web app host.
import { Platform, Share } from "react-native";

import { buildSettings } from "@/core/config/build-settings";
import { endpointsFor } from "@/core/config/endpoints";
import { webHostFor } from "@/core/pairing/link";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import type { HubEntry } from "./catalogue";
import { hubLink } from "./share-link";

export type Shared = "shared" | "copied" | "dismissed" | "failed";

/** The origin a link to the web app takes on this device: the page's own on the web, this environment's web host on a phone. */
export function webOrigin(): string | undefined {
  if (Platform.OS === "web") return typeof location === "undefined" ? undefined : location.origin;
  try {
    const host = webHostFor(endpointsFor(buildSettings(), Platform.OS === "ios" ? "ios" : "android").env);
    return host === undefined ? undefined : `https://${host}`;
  } catch {
    return undefined;
  }
}

/** Whether the browser's own share sheet is the right answer: a touch device that has one. A desktop browser's is a poor way to share a link, so it copies. */
function webSheet(): boolean {
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  return touch && typeof navigator !== "undefined" && typeof navigator.share === "function";
}

export async function shareEntry(entry: HubEntry, origin: string | undefined = webOrigin()): Promise<Shared> {
  const link = hubLink(entry.id, origin);
  const text = `${entry.title}. ${entry.subtitle}`;
  if (Platform.OS === "web") {
    if (webSheet()) {
      try {
        await navigator.share({ title: entry.title, text, ...(link === undefined ? {} : { url: link }) });
        return "shared";
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return "dismissed";
      }
    }
    return (await writeDeviceClipboard(link ?? text)) ? "copied" : "failed";
  }
  try {
    const result = await Share.share(
      Platform.OS === "ios" ? { message: text, ...(link === undefined ? {} : { url: link }) } : { message: link === undefined ? text : `${text}\n${link}` },
    );
    return result.action === Share.dismissedAction ? "dismissed" : "shared";
  } catch {
    return (await writeDeviceClipboard(link ?? text)) ? "copied" : "failed";
  }
}
