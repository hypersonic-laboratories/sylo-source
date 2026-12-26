// Which link opened the app, read from the Android activity's own record and never from how fast JavaScript started. A tap on a notification
// that brings the killed app's task back to the front hands its link to the activity as a new intent while the app is still loading: React
// Native's getInitialURL() answers the launcher's intent (no link) and Expo's activity wrapper drops a new intent until the app has loaded, so
// the router sees only the root. MainActivity keeps that link in expo-linking's record first (plugins/with-sylo-android-new-intent.js), and
// expo-linking keeps the link of every other intent and says so as an event; that record is the source here. Where the binary has no such
// module (iOS, the web, tests) there is no record: nothing is held and every link is the router's, as before.
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import { holdChatTap } from "../notifications/chat-tap.ts";
import { type MessageTarget, readNoticeLink, routeNoticeLink } from "../notifications/notice-link.ts";

/** The part of expo-linking's native module this reads. */
interface LinkingRecord {
  // biome-ignore lint/style/useNamingConvention: expo-linking's own names.
  getLinkingURL(): string | null;
  // biome-ignore lint/style/useNamingConvention: expo-linking's own names.
  clearInitialURL(): void;
  addListener(event: "onURLReceived", listener: (event: { url?: string | null }) => void): { remove(): void };
}

const record: LinkingRecord | null = Platform.OS === "android" ? requireOptionalNativeModule<LinkingRecord>("ExpoLinking") : null;

type Listener = (link: string) => void;

const listeners = new Set<Listener>();
/** The last link that arrived while nothing listened: the first listener to come is told it. */
let unheard: string | undefined;

// subscribed as this file loads, the earliest moment JavaScript can: a link that arrives later is heard whenever the app gets to listen
record?.addListener("onURLReceived", ({ url }) => {
  if (typeof url !== "string" || url === "") {
    return;
  }
  if (listeners.size === 0) {
    unheard = url;
    return;
  }
  for (const listener of [...listeners]) {
    listener(url);
  }
});

/** A link without its scheme and leading slash: the router may hand a path where the record holds the whole address. */
function bare(link: string): string {
  return link.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^\//, "");
}

/** The link the activity holds now, or null where there is no record or it holds none. */
export function heldLink(): string | null {
  return record?.getLinkingURL() ?? null;
}

/**
 * Whether `link` is to be opened by the caller: true once for the link the record holds, which it then clears so no other channel and no later
 * start opens it again; false for a link the record no longer holds (another channel took it). Where there is no record, always true.
 */
export function takeHeld(link: string): boolean {
  if (record === null) {
    return true;
  }
  const held = record.getLinkingURL();
  if (held === null || bare(held) !== bare(link)) {
    return false;
  }
  record.clearInitialURL();
  return true;
}

/** Tells `listener` of each link that arrives, and of the last one that arrived before anything listened. Returns how to stop. */
export function onLinkArrived(listener: Listener): () => void {
  listeners.add(listener);
  const waiting = unheard;
  unheard = undefined;
  if (waiting !== undefined) {
    listener(waiting);
  }
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The route a notification link opens, with its target handed to `open` only by the first channel to take the link (`takeHeld`); undefined for a
 * link that is not a notification's, which is left alone and kept. Every channel that hears a notice link goes through here.
 */
export function routeNotice(link: string, open: (target: MessageTarget) => void): string | undefined {
  if (readNoticeLink(link) === undefined) {
    return undefined;
  }
  const first = takeHeld(link);
  return routeNoticeLink(
    link,
    (target) => {
      if (first) {
        open(target);
      }
    },
    (account) => {
      if (first) {
        holdChatTap(account);
      }
    },
  );
}
