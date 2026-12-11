/**
 * The form side of your Sylo's request to change the Vault (client protocol, rules 819 to 824). Add a login and Add a card get the request's
 * id in their route, and answer it from here: `done` once the device wrote what was asked, after the person passed the device's passkey
 * check (./passkey), `declined`, or `unable` on a device with no passkey check. Nothing the person typed goes with an answer.
 *
 *   const asked = useVaultRequest(params.request);   // undefined when the form was opened by hand
 *   const live = asked?.open() ? asked : undefined;   // a request that ended answers nothing: the save is the person's own
 *   if (live && (await live.check("Save your netflix.com login")) !== "ok") return;   // writes nothing, leaves the request open
 *   live?.done();
 */
import { useVaultRequestChat } from "@/features/chat/vault/source";

import { confirmWithPasskey, type PasskeyResult } from "./passkey";

export type VaultRequestMode = {
  /** Whether the request is still open: once it ended, a save is the person's own, and answers nothing. */
  open: () => boolean;
  /** The passkey check of the person (./passkey: Face ID, Touch ID or the passcode on a phone, WebAuthn on the web), with the reason it shows. */
  check: (reason: string) => Promise<PasskeyResult>;
  /** The vault was written: tell your Sylo. */
  done: () => void;
  /** The person said not now: tell your Sylo. */
  notNow: () => void;
  /** This device can't confirm it with a passkey: tell your Sylo, which waits for another device. */
  unable: () => void;
};

export function useVaultRequest(request: string | undefined): VaultRequestMode | undefined {
  const chat = useVaultRequestChat();
  if (request === undefined || request === "") return undefined;
  return {
    open: () => chat?.vaultRequests.get(request)?.state === "open",
    check: (reason) => confirmWithPasskey(reason),
    done: () => chat?.answerVaultRequest(request, "done"),
    notNow: () => chat?.answerVaultRequest(request, "declined"),
    unable: () => chat?.answerVaultRequest(request, "unable"),
  };
}
