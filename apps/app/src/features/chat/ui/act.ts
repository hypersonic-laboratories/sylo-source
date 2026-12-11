/**
 * Doing what a tap on a block says (./blocks `tapFor` decides which). Four outcomes and nothing else:
 *
 *   send      the words on the button, as the person's own message: through the live chat (`sendLive`), or the sample chat's send in a
 *             build without a backend. The composer's draft is left as it was: a tap is not the composer.
 *   draft     words into the composer through `openInChat`, for the person to read and send, or not
 *   navigate  a page in Mepedia or a thing in Things, already known to be on this device
 *   confirm   a web page: never opened here. The block shows the full URL first (./ConfirmLink), and `openConfirmed` opens it once the
 *             person says Open, in the in-app browser
 *
 * A sent label is a message like any other: it approves, pays, sends or books nothing (rule 273). Consequential acts still need their own
 * signed approval.
 */
import { uiUrlHost } from "@sylo/protocol/client/ui";
import { type Href, router } from "expo-router";
import { openInChat } from "@/features/things/handoff";
import { openPage } from "../../../core/links/open-url";
import { getDraft, setDraft } from "../draft";
import { isLive, sendLive } from "../live-chat";
import { useChat } from "../store";
import type { Tap } from "./blocks";

/** Runs a tap. `ask` is called for a web page: the caller shows the confirm sheet. `blockKey` is the block the tap was on: words it sends are a tap, not typed (client protocol, rule 1028). */
export function runTap(tap: Tap, ask: (url: string, host: string) => void, blockKey?: string): void {
  switch (tap.kind) {
    case "send":
      sendWords(tap.text, blockKey);
      return;
    case "draft":
      openInChat(tap.text, undefined, { here: true, ...(blockKey === undefined ? {} : { tapped: blockKey }) });
      return;
    case "navigate":
      router.push(tap.href as Href);
      return;
    case "confirm":
      ask(tap.url, tap.host);
      return;
    case "unavailable":
      return;
  }
}

/** The person said Open: the page opens in the in-app browser (a new tab on the web). Checked once more before it goes. */
export function openConfirmed(url: string): void {
  if (uiUrlHost(url) === undefined) return;
  void openPage(url).catch(() => {});
}

/** Sends `text` as the person's own message: through the live chat, or the sample chat's send in a build without a backend. `blockKey`: the words are a tap on that block's reply. */
export function sendWords(text: string, blockKey?: string) {
  if (isLive()) {
    sendLive(text, undefined, blockKey);
    return;
  }
  // the sample chat: its send reads the words given, then empties the composer; what was being written there comes back
  const chat = useChat.getState();
  const draft = getDraft();
  chat.send(text);
  if (draft) setDraft(draft);
}
