/**
 * The browser's Locked writes, carried by the key page (spec 2.3.8): a statement a passkey signs is accepted only on the connection that proved the passkey's device, which is the
 * key page's own, so the app tab hands the frame to the page (`locked_relay`) and gets the server's answer back as a push. The relay is attached while the page holds a joined device
 * and detached when it holds none; a frame the page cannot take is told to its op as refused, so nothing waits on a send that never went.
 */
import { joined } from "../library/locked/web-lock-host";
import type { KeyFrameClient, KeyState } from "./key-frame";

/** The part of the chat the relay uses. */
export interface RelayChat {
  attachLockedRelay(send: ((wire: string) => void) | undefined): void;
  relayed(wire: string): void;
  relayRefused(opId: string, code: string): void;
}

type RelayKeys = Pick<KeyFrameClient, "lockedRelay" | "onRelay" | "onState"> & { readonly state: KeyState | undefined };

function opIdOf(wire: string): string | undefined {
  try {
    const opId: unknown = Reflect.get(JSON.parse(wire) as object, "opId");
    return typeof opId === "string" ? opId : undefined;
  } catch {
    return undefined;
  }
}

/** Links `chat` and the key page; returns the way to undo it. */
export function linkLockedRelay(chat: RelayChat, keys: RelayKeys): () => void {
  const send = (wire: string): void => {
    const opId = opIdOf(wire);
    void keys.lockedRelay(wire).then((reply) => {
      if (!reply.ok && opId !== undefined) chat.relayRefused(opId, reply.code);
    });
  };
  const attach = (state: KeyState | undefined): void => chat.attachLockedRelay(joined(state) ? send : undefined);
  attach(keys.state);
  const offState = keys.onState(attach);
  const offRelay = keys.onRelay((wire) => chat.relayed(wire));
  return () => {
    offState();
    offRelay();
    chat.attachLockedRelay(undefined);
  };
}
