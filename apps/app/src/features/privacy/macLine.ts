/**
 * Whether the list of who receives what says what Computer use on a Mac adds to it (./disclosure `onYourMac`, drawn by Recipients' `mac`), and
 * on a Windows PC (`onYourPc`, Recipients' `pc`).
 *
 * - In the desktop app's window, as soon as the computer says it has hands: that is where the person decides, before anything is linked. A Mac's
 *   window tells the Mac's line, a PC's window the PC's (features/hands/here).
 * - Anywhere else (a phone, a browser tab), only while the signed-in account has such a computer linked, as your Sylo lists them to the chat: a
 *   request from there can then use it. With none linked the line would describe something that can't be happening, so it isn't shown.
 */
import type { ListedHost } from "@sylo/protocol/client/frames";

import { useLinkedHosts } from "@/core/chat/use-chat";
import { HERE, type Here } from "@/features/hands/here";
import { HANDS_HERE, useHands } from "@/features/hands/store";
import { useSession } from "@/session/session";

type Where = { hasHands: boolean; here?: Here; hosts: readonly Pick<ListedHost, "platform">[] };

/** Whether a line for computers of `word` is shown: this window's own hands are one, and so is each computer of that kind linked. */
function shows(at: Where, word: Here, platform: string): boolean {
  return (at.hasHands && (at.here ?? "Mac") === word) || at.hosts.some((host) => host.platform === platform);
}

export function showsMacLine(at: Where): boolean {
  return shows(at, "Mac", "macos");
}

export function showsPcLine(at: Where): boolean {
  return shows(at, "PC", "windows");
}

function useWhere(): Where {
  const hasHands = useHands((s) => HANDS_HERE && !!s.state);
  const hosts = useLinkedHosts(useSession((s) => s.chat));
  return { hasHands, here: HERE, hosts };
}

export function useMacLine(): boolean {
  return showsMacLine(useWhere());
}

export function usePcLine(): boolean {
  return showsPcLine(useWhere());
}
