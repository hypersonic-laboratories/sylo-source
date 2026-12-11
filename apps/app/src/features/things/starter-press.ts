/**
 * What a starter's button does: opens where ./starter-targets.ts says. A chat starter puts its message in Chat's composer and waits: the
 * to-do is done once that message, sent as it is or changed, has been acknowledged (./prefill.ts).
 */
import { type Href, router } from "expo-router";
import { connectIntent } from "@/features/onboarding/connect/use-connectors";
import { keepOrigin } from "../../nav/origin";
import { openInChat } from "./handoff";
import { armPrefill } from "./prefill";
import type { PressFrom } from "./shape";
import { hrefOf, STARTER_TARGETS } from "./starter-targets";
import { starterDraft } from "./starter-words";
import type { Thing } from "./types";

/** The starter that connects the person's email, whichever mailbox it is in. */
const EMAIL_STARTER = "connect-email";

/** The task whose button this is: itself, while it is to do and has one. */
export function buttonOwner(thing: Thing): Thing | null {
  return thing.state !== "done" && thing.todo?.cta ? thing : null;
}

/** Closes the to-do's dialog over the list, so a button that goes elsewhere is not left opening behind it. */
function closeDialog() {
  if (router.canGoBack()) router.back();
  else router.replace("/things");
}

/**
 * `from`: where the button is pressed (./press-from.ts). A button that goes to a page of another tab, to Chat or to Your Sylo closes the to-do's
 * dialog first, and Back from a page in another tab comes back to the page it was pressed on (the list, when that was the dialog). A settings
 * page, and the connect sheet over Settings, open as dialogs of their own, layered over the to-do's.
 */
export function pressStarter(thing: Thing, from?: PressFrom) {
  const owner = buttonOwner(thing);
  const starter = owner?.todo?.starter;
  if (!owner || starter === undefined) return;
  const target = STARTER_TARGETS[starter];
  if (!target) return;
  if (target.kind === "chat") {
    const draft = starterDraft(starter);
    if (draft === undefined) return;
    if (from?.dialog) closeDialog();
    // Back from Chat comes back to the page the button was pressed on (the list, when that was the dialog)
    keepOrigin(from?.dialog ? "/things" : (from?.path ?? "/things"), Date.now(), "chat");
    openInChat(draft);
    armPrefill(owner.id);
    return;
  }
  const href = hrefOf(target);
  if (!href) return;
  // what the sheet is for, in memory as Settings → Connectors' rows hand it over, never in the address. Connect email asks for the
  // person's email, not for the target's mailbox: where their Sylo offers more than one, the sheet asks which first
  if (target.kind === "connect") connectIntent.set(starter === EMAIL_STARTER ? { email: true } : { provider: target.provider });
  // a row pressed beside an open detail replaces it, so the page the button opens is not left over it
  const replaces = from?.docked === true && from.row === true;
  const layered = String(href).startsWith("/settings") && !replaces;
  if (from?.dialog && !layered) closeDialog();
  if (target.kind === "route" && target.tab !== undefined) {
    // a page in another tab: pushed with that tab's own home beneath it, so the tab never stays standing on it, and Back comes back here
    keepOrigin(from?.dialog ? "/things" : (from?.path ?? "/things"), Date.now());
    router.push(href as Href, { withAnchor: true });
    return;
  }
  router.push(href as Href);
}
