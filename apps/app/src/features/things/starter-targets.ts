/**
 * Where every starter's button goes, in one map. A starter with no entry here has no button.
 *
 * - `chat`: Chat, with the starter's message in the composer (never sent by itself); sending it completes the starter once it is acknowledged.
 * - `route`: a screen of the app. `tab` names the tab whose own stack it is a page of (Import is in Mepedia's): it opens on that stack's home with
 *   the page above it, and Back returns to the page the button was pressed on (nav/origin.ts), so the other tab is never left standing on it.
 * - `connect`: the connect sheet Settings → Connectors opens, for its provider (the sheet over a page of the Tasks tab keeps it watched: `opensConnect`).
 *
 * The name and the look are changed in the Sylo detail view's Customize tab.
 */
import type { Href } from "expo-router";

export type StarterTarget =
  | { readonly kind: "chat" }
  | { readonly kind: "route"; readonly href: string; readonly tab?: "mepedia" }
  | { readonly kind: "connect"; readonly provider: string };

export const STARTER_TARGETS: Readonly<Record<string, StarterTarget>> = {
  "connect-email": { kind: "connect", provider: "gmail" },
  import: { kind: "route", href: "/mepedia/import", tab: "mepedia" },
  "kept-words": { kind: "route", href: "/settings/emergency-kit" },
  autonomy: { kind: "route", href: "/settings/autonomy" },
  "own-face": { kind: "chat" },
  feed: { kind: "chat" },
  card: { kind: "route", href: "/settings/wallet" },
  brief: { kind: "chat" },
  named: { kind: "route", href: "/sylo?section=customize" },
  hatched: { kind: "route", href: "/sylo?section=customize" },
};

/**
 * Starters whose row, tapped, does its button's work at once rather than opening the task: the Emergency Kit is a thing to do, and a
 * detour through a page that only says "Save" is one tap too many. Only while it is to do and has its button.
 */
const DIRECT: ReadonlySet<string> = new Set(["kept-words"]);

export function opensDirect(todo: { state: string; todo?: { starter?: string; cta?: { label: string } | null } }): boolean {
  const starter = todo.todo?.starter;
  return todo.state !== "done" && starter !== undefined && DIRECT.has(starter) && !!todo.todo?.cta;
}

/**
 * Starters that only their own work completes, never a tick by hand: the Emergency Kit is done by the words being saved (the device's
 * claim), so a box ticked on it would say "covered" over no words. Its box opens the Kit, as its row does.
 */
const NOT_BY_HAND: ReadonlySet<string> = new Set(["kept-words"]);

/** The thing is such a starter. */
export function notByHand(thing: { state?: string; todo?: { starter?: string } }): boolean {
  const starter = thing.todo?.starter;
  return starter !== undefined && NOT_BY_HAND.has(starter);
}

/** The thing's button opens the connect sheet: wherever it is drawn, the connect source is watched (use-connectors `ConnectWatch`). */
export function opensConnect(thing: { state?: string; todo?: { starter?: string } }): boolean {
  const starter = thing.todo?.starter;
  return thing.state !== "done" && starter !== undefined && STARTER_TARGETS[starter]?.kind === "connect";
}

/** The route a target opens, as the router takes it. */
export function hrefOf(target: StarterTarget): Href | null {
  switch (target.kind) {
    case "route":
      return target.href as Href;
    case "connect":
      return "/settings/connect-sheet" as Href;
    case "chat":
      return null;
  }
}
