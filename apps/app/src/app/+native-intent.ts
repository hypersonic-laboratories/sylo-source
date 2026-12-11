// The links the system opens the app with, on iOS and Android: Expo Router hands each one here, the link a launch came with and every one
// after, before it makes a route of it. The web build has no such links; it reads its own address.
import { codeLink } from "@/apps/code/code-route";
import { heldLink, routeNotice } from "@/core/links/held-link";
import { readNoticeLink } from "@/core/notifications/notice-link";
import { redirectSystemPath as routePairing } from "@/core/pairing/link";
import { useOpenMessage } from "@/features/chat/open-message-store";
import { driveLink } from "@/features/library/drive-route";
import { redirectInvitePath } from "@/features/people/invite-link";

export function redirectSystemPath(link: { readonly path: string; readonly initial: boolean }): string {
  // The Library is Drive now: an old link to it opens the same thing at its new address, with its query, before any route is made of it
  const drive = driveLink(link.path);
  if (drive !== undefined) return drive;
  // Code was Remote: an old link to it opens the same thing at its new address, with its query
  const code = codeLink(link.path);
  if (code !== undefined) return code;
  // A tap on a notification (modules/sylo-notify) names the chat and message to open; an invite link opens its screen with its fragment read and
  // dropped (features/people/invite-link.ts); anything else is a pairing or an ordinary link.
  // On Android a cold start's tap can arrive as a new intent the router never reads (it routes the root): the activity's own record of the
  // link is the source then (core/links/held-link.ts). A target opens once, whichever channel told it first.
  const held = link.initial ? heldLink() : null;
  const path = held !== null && readNoticeLink(held) !== undefined ? held : link.path;
  return routeNotice(path, (target) => useOpenMessage.getState().open(target)) ?? redirectInvitePath(link.path) ?? routePairing(link);
}
