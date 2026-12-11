/** The composer's one staging of attachments over the live chat, and what reads it. */
import { useSyncExternalStore } from "react";

import type { AttachEvent, AttachPart } from "@/core/chat/store";

import { newId } from "../../../core/platform/random";
import { liveChat } from "../live-chat";
import { keepSent } from "./desk";
import { MAX_ATTACHMENTS } from "./limits";
import { prepare } from "./prepare";
import { Staging, type StagingView } from "./staging";

/**
 * Where a composer with a port sends a chip up, when that is not the chat's own connection (the scripted host, which has none): the part, and the way to
 * tell what became of it, as the connection's `attach_result` events do (./staging.ts `hear`). A real Remote port has none: its chips go up the chat's
 * connection, the same signed-in link, as they always did.
 */
export type AttachPut = (part: AttachPart, hear: (event: AttachEvent) => void) => void;

/** What a composer's port says of attachments: it takes them (the port's `attach`), and where a chip goes up when it is not the chat's connection. */
export type AttachRoute = { readonly put?: AttachPut };

/** What a composer holds while it is the one on screen: where its chips go up, and the most one message takes. */
type Held = { readonly route: AttachRoute; readonly max: number };

/** The composer on screen that has a port taking attachments; none for the main chat, whose chips go up the live chat's connection. */
let held: Held | undefined;

/** The most one message holds over the live chat's connection (`chatAttachMax`): 8 where its welcome named `attach_eight`, else 6. The limit of every composer that names none of its own. */
let chatLimit: number = MAX_ATTACHMENTS;

/** The chat's connection said what it takes (or went): the staging holds to it unless a composer on screen names a limit of its own. */
export function setChatAttachMax(max: number): void {
  chatLimit = Number.isFinite(max) ? Math.max(1, Math.min(MAX_ATTACHMENTS, Math.floor(max))) : MAX_ATTACHMENTS;
  if (held === undefined) staging.setMax(chatLimit);
}

const liveTakes = () => liveChat()?.chat.takesAttachments === true;
const takesVia = (via?: unknown) => (via as AttachRoute | undefined)?.put !== undefined || liveTakes();

export const staging = new Staging({
  newId,
  // a chip is staged under the route held then, and goes up there whatever is held later
  via: () => held?.route,
  takes: takesVia,
  put: (part, via) => {
    const own = (via as AttachRoute | undefined)?.put;
    if (own !== undefined) own(part, (event) => staging.hear(event));
    else liveChat()?.chat.putAttachment(part);
  },
  prepare,
  sent: keepSent,
});

export function useStaged(): StagingView {
  return useSyncExternalStore(staging.subscribe, staging.getSnapshot, staging.getSnapshot);
}

const linkListeners = new Set<() => void>();

/** The chat's connection changed: whoever shows whether attachments can be added looks again. */
export function linkChanged(): void {
  for (const listener of linkListeners) listener();
}

const subscribeLink = (listener: () => void): (() => void) => {
  linkListeners.add(listener);
  return () => linkListeners.delete(listener);
};

/**
 * A composer with a port that takes attachments holds the staging's route and limit while it is the one on screen (`focused`: its screen is shown, a hidden
 * tab or a screen under another is not), and gives them up by identity: what it hands back lets go only if they are still its own, so a composer
 * that goes while another has come (a screen replaced by another) never clears the new one's. Chips already staged keep the route they were staged under.
 * Nothing is held for a composer that is not shown, or that has no route: the main chat's chips go up the live chat.
 */
/**
 * Chips staged under a port's own put (the scripted host's) are that port's alone: when the route held changes to another, they are taken away, so a
 * composer never shows or sends a chip that was put somewhere else (its reference would name an upload that never reached the chat).
 */
function dropForeign(): void {
  const here = held?.route.put;
  for (const chip of staging.getSnapshot().chips) {
    const own = (chip.via as AttachRoute | undefined)?.put;
    if (own !== undefined && own !== here) staging.remove(chip.id);
  }
}

export function holdAttachments(own: AttachRoute | undefined, max: number | undefined, focused: boolean): (() => void) | undefined {
  if (own === undefined || !focused) return undefined;
  const mine: Held = { route: own, max: Math.min(max ?? chatLimit, MAX_ATTACHMENTS) };
  held = mine;
  dropForeign();
  staging.setMax(mine.max);
  staging.poke();
  linkChanged();
  return () => {
    if (held !== mine) return;
    held = undefined;
    dropForeign();
    staging.setMax(chatLimit);
    staging.poke();
    linkChanged();
  };
}

/**
 * Whether a composer can take attachments now. The main chat (no `own` route): a chat is linked and its connection takes them. A composer whose port
 * takes them (`own`): the port's own way up when it has one, else the chat's connection as before, so a real Remote thread is as the main chat.
 */
export function useCanAttach(own?: AttachRoute): boolean {
  return useSyncExternalStore(
    subscribeLink,
    () => canAttachOver(own),
    () => own?.put !== undefined,
  );
}

/** `useCanAttach`'s answer now. */
export function canAttachOver(own?: AttachRoute): boolean {
  return takesVia(own);
}
