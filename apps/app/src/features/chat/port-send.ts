/**
 * What Send does in a composer whose port is a thread's own (a coding session in Remote), over the one staging every composer shares. Here and nowhere else is it
 * decided where the staged chips go: with the very next send, or nowhere. They are never left behind (a send of the words alone while chips stay staged and unseen
 * would have them ride the message after, as four pictures once did) and never hidden while staged (./attachments/staging.ts `portSendPlan`).
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";

import { carried, portSendPlan, type Staging, type StagingView, type Uploading } from "./attachments/staging";
import { portHasSomething, portTakes } from "./composer-rules";
import { type Reference, referenceQuote } from "./reference";
import { withReply } from "./reply";

export type PortSend = {
  readonly port: {
    readonly send: (text: string, typed: string, attachments?: readonly AttachmentRef[], uploading?: Uploading) => void;
    readonly attachAlone?: boolean;
    readonly holds?: boolean;
  };
  /** The port carries pictures and files now: its connection is open and speaks it. */
  readonly attaches: boolean;
  readonly staging: Pick<Staging, "getSnapshot" | "detach">;
  /** The words in the field. */
  readonly draft: { readonly get: () => string; readonly set: (text: string) => void };
  /** The message the words answer, when one is picked. */
  readonly reference: { readonly get: () => Reference | null; readonly clear: () => void };
};

/**
 * Whether Send is offered over a port: words (or pictures alone, where the thread takes them) and the chips on the composer within the limit. Never gated on an upload,
 * the composer's or a message's that is on its way: the message is the thread's outbox's at the tap.
 */
export function portSendable(port: PortSend["port"] & { readonly disabled?: boolean }, hasText: boolean, attaches: boolean, view: StagingView): boolean {
  return portTakes(port, portHasSomething(port, hasText, attaches ? carried(view).length : 0), !attaches || carried(view).length <= view.max);
}

export function sendOverPort(o: PortSend): void {
  // nothing is taken out of the field or the staging: the words and every chip stay for when the thread can send
  if (o.port.holds === true) return;
  const plan = portSendPlan(o.attaches, o.staging.getSnapshot());
  // chips staged that this port cannot carry now: the words do not go past them
  if (plan === "hold") return;
  const typed = o.draft.get().trim();
  if (!portHasSomething(o.port, typed !== "", plan === "with_chips" ? carried(o.staging.getSnapshot()).length : 0)) return;
  // the words go carrying what they are about, as Chat's do (./store.ts `send`); pictures alone are about nothing
  const about = typed === "" ? null : o.reference.get();
  if (about) o.reference.clear();
  o.draft.set("");
  const text = about ? withReply(typed, referenceQuote(about)) : typed;
  // chips staged go with the words, which are the port's at once: the chips leave the composer as a bundle that is still uploading, and the thread's outbox holds the
  // message (and everything typed after it) until they are up. Send never waits on an upload.
  if (plan === "with_chips") {
    const uploading = o.staging.detach();
    o.port.send(text, typed, uploading?.refs() ?? [], uploading);
    return;
  }
  o.port.send(text, typed);
}
