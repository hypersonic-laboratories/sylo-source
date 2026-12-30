// The web: a page opened by address on a route whose screen is in the late chunk (./late) asks for the chunk the moment the entry runs, while the rest
// of the app is still being read, instead of when the route first draws (after every module has loaded). The entry (index.ts) imports this first.
// Chat's address (and "/", which is Chat or onboarding) asks for nothing when signed in: Chat's first load is the one this split exists for.
import { CREDENTIAL_KEY } from "@/core/auth/credentials";
import { LOGIN_KEY } from "@/core/companion/login";

import { loadLate, loadRemote } from "./index";
import { isWalkAddress } from "./walk-addresses";
import { preloadWalk } from "./walk-screen";

/** The first segment of every address whose screen comes in the late chunk (src/app without Chat and onboarding: lazy/screens.test.ts holds this list to the routes). */
export const LATE_FIRST_SEGMENTS: readonly string[] = [
  "app-card",
  "apps",
  "apps-host-probe",
  "browser",
  "call",
  "chats",
  "clamp-vectors",
  "code",
  "document",
  "email-draft",
  "feed",
  "file",
  "feed-instructions",
  "history",
  "hub",
  "music",
  "idea",
  "ideas",
  "lab",
  "drive",
  "mac-setup",
  "manage-apps",
  "mepedia",
  "moving-to-cloud",
  "notes",
  "pairing",
  "report-person",
  "report-reply",
  "routine",
  "settings",
  "sylo",
  "task",
  "things",
  "today",
];

/**
 * Chat's own pages past its first whose screens come in the late chunk, by their second segment: the desktop window's chats with people
 * (app/(app)/chat/people). Chat's own address asks for nothing ahead; one of these does (lazy/screens.test.ts holds this list to the routes too).
 */
export const LATE_CHAT_PAGES: readonly string[] = ["people"];

/** Asks for the chunk when `path` is one of those addresses, and for the walk's (./walk-screen) when the walk is what opens. */
export function prefetchLate(path: string): void {
  const first = path.split("/")[1] ?? "";
  // Remote's screens are a chunk of their own: an address there waits for those alone, and the late chunk comes when the page has settled
  if (first === "code" || first === "remote") loadRemote().catch(() => undefined);
  else if (LATE_FIRST_SEGMENTS.includes(first) || (first === "chat" && LATE_CHAT_PAGES.includes(path.split("/")[2] ?? ""))) loadLate().catch(() => undefined);
  // the sign-in walk's screens, which a signed-in load never asks for: on an address of the walk (a link to the code step, a reload mid-walk), and wherever the
  // address points when this browser keeps no sign-in (the root sends it into the walk), so they come beside the app's instead of after it
  if (isWalkAddress(path) || !keepsSignIn()) preloadWalk();
}

/** Whether this browser keeps a sign-in, its own or a login through a phone (each a key of local storage); storage that can't be read keeps none. */
function keepsSignIn(): boolean {
  try {
    const storage = globalThis.localStorage;
    return storage.getItem(CREDENTIAL_KEY) !== null || storage.getItem(LOGIN_KEY) !== null;
  } catch {
    return false;
  }
}

if (typeof location !== "undefined") prefetchLate(location.pathname);
