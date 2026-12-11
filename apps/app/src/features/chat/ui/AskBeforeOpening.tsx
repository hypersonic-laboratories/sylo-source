/**
 * A thread whose words were not written for the person by their own Sylo (a coding session in Remote: ../thread-scope `trusted: false`) opens a link on a
 * tap alone, whatever the address is (a page on localhost, an IP address, plain http, a port, a query with another address in it), with no question first:
 * the person's own coding session names it, and they are the one who tapped. Only a web address can be opened from such words (a script, `data:` or
 * any other scheme never reaches the system), and a file the thread can fetch (a coding session's reply naming a file in its folders) opens in the app's
 * viewers; a phone number, a link into the conversation or any other scheme does nothing. A new tab on the web, the person's own browser in the desktop
 * app and on a phone.
 *
 *   <AskBeforeOpening>…rows…</AskBeforeOpening>   every link in the words below opens at once, through `LinkOpen`
 */
import { type ReactNode, useCallback } from "react";

import { openSystem } from "@/core/links/open-url";
import { LinkOpen } from "@/fx";
import { type FileLinkOpener, openFileLink } from "@/fx/file-link";

import { mayOpen } from "./may-open";

export function AskBeforeOpening({ children, openFile }: { children: ReactNode; openFile?: FileLinkOpener | undefined }) {
  const open = useCallback(
    (href: string) => {
      // a file the reply names opens in the app's viewers by this thread's own opener (Remote's thread, ./FileHost); it reads nothing but the session's folders
      if (openFileLink(openFile, href)) return;
      if (mayOpen(href)) void openSystem(href).catch(() => {});
    },
    [openFile],
  );
  return <LinkOpen value={open}>{children}</LinkOpen>;
}
