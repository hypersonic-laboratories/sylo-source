// An invite link, read on this device (the people spec, rules 21 to 23): one the system opened the app with, read before the router sees it
// (src/app/+native-intent.ts), and one the person pastes on the invite screen. Invites can't be redeemed yet (redemption comes with the route
// between two people's Sylos), so only what a link reads as is kept, in memory, for the screen to say: never its secret, its id or its
// inviter, which no route, param or store here holds. The router gets the bare path, so the fragment never reaches a route's params.
import { type InviteLinkError, readInviteLink } from "@sylo/protocol/invite-link";
import { buildSettings } from "@/core/config/build-settings";
import { linkHostFor } from "@/core/pairing/backend";

/** What a link reads as: a person's invite for this build, or the refusal rule 23 gives first. */
export type InviteReading = "invite" | InviteLinkError;

/** The routes an invite link opens: a person's invite, and a group's, which says groups are coming. */
export const INVITE_ROUTES = { person: "/i", group: "/g" } as const;

/**
 * What `text` reads as, as this build's invite link, around any spaces a paste brings. A build with no link host (a local one) has no invite
 * links, so nothing reads as one there.
 */
export function readInviteHere(text: string, environment: string): InviteReading {
  const host = linkHostFor(environment);
  if (host === undefined) {
    return "not_an_invite_link";
  }
  const read = readInviteLink(text.trim(), host);
  return read.ok ? "invite" : read.code;
}

/** A route an invite link opens. */
export type InviteRoute = (typeof INVITE_ROUTES)[keyof typeof INVITE_ROUTES];

/** What the last link the app was opened with read as, for its route's screen; undefined for one that carried no fragment. */
let opened: { readonly route: InviteRoute; readonly reading: InviteReading | undefined } | undefined;
const listeners = new Set<() => void>();

/**
 * Keeps what a link the app was opened with read as, for the screen its route opens; one kept before and not taken is replaced, so a later
 * link never shows an earlier one's line. A screen of that route already on top hears it (the router keeps that screen rather than opening
 * another).
 */
export function handOpenedInvite(route: InviteRoute, reading: InviteReading | undefined): void {
  opened = { route, reading };
  for (const listener of listeners) {
    listener();
  }
}

/** What the opened link read as, once, for a screen of `route`: a second call gives nothing until another link opens the app. */
export function takeOpenedInvite(route: InviteRoute): InviteReading | undefined {
  const taken = opened;
  opened = undefined;
  return taken?.route === route ? taken.reading : undefined;
}

/**
 * Tells a screen of `route` that's on top what each link opened while it is read as (taken, as {@link takeOpenedInvite} takes it); a link for
 * the other route is left for that route's screen. Returns the way to stop listening.
 */
export function onOpenedInvite(route: InviteRoute, listener: (reading: InviteReading | undefined) => void): () => void {
  const heard = () => {
    if (opened?.route === route) {
      listener(takeOpenedInvite(route));
    }
  };
  listeners.add(heard);
  return () => {
    listeners.delete(heard);
  };
}

/**
 * Where the router takes a link this build was opened with, when it is one of this build's invite links (`/i` or `/g` on its own link host,
 * with or without a fragment): the bare route, with what the link read as handed on (nothing to say when it carried no fragment). Undefined for any other link,
 * which goes on to the pairing link's reader.
 */
export function routeOpenedInvite(
  url: string,
  environment: string,
  hand: (route: InviteRoute, reading: InviteReading | undefined) => void = handOpenedInvite,
): string | undefined {
  const host = linkHostFor(environment);
  if (host === undefined) {
    return undefined;
  }
  for (const route of Object.values(INVITE_ROUTES)) {
    const bare = `https://${host}${route}`;
    if (url === bare) {
      hand(route, undefined);
      return route;
    }
    if (url.startsWith(`${bare}#`)) {
      hand(route, readInviteHere(url, environment));
      return route;
    }
  }
  return undefined;
}

/** The invite links' part of Expo Router's hook for the links the system opens the app with, read for this build's environment. */
export function redirectInvitePath(path: string): string | undefined {
  return routeOpenedInvite(path, buildSettings().env ?? "");
}
