/**
 * Where the notes sheet (/notes) navigates, it goes down first. The sheet is a route of the root stack, so a push into the Mepedia tab
 * landed beneath it and left it covering the page it had opened (the URL changed, the sheet stayed). Anywhere else this navigates as it did.
 * A sheet with nothing under it (a link straight to it) is replaced by the place instead.
 */
import { type Href, router, usePathname } from "expo-router";
import { useCallback } from "react";

export const NOTES_SHEET_PATH = "/notes";

export function useLeaveSheet() {
  const pathname = usePathname();
  const inSheet = pathname === NOTES_SHEET_PATH;
  /** Opens a page of the tab from the sheet: the sheet goes first. */
  const openRoute = useCallback(
    (href: Href) => {
      if (!inSheet) router.push(href);
      else if (router.canGoBack()) {
        router.back();
        router.push(href);
      } else router.replace(href);
    },
    [inSheet],
  );
  /** Runs `go`, a hand-off to Chat, once the sheet is down: with nothing under the sheet, Chat takes its place. */
  const leaveThen = useCallback(
    (go: () => void) => {
      if (inSheet) {
        if (router.canGoBack()) router.back();
        else router.replace("/chat");
      }
      go();
    },
    [inSheet],
  );
  return { openRoute, leaveThen };
}
