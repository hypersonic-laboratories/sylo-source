/**
 * One authenticator code on the unlocked Codes tab (./codes-unlock.ts): the current digits and when they change, asked of the Vault again as
 * each step ends, for as long as `open`. The one place a code lives on the phone: this hook's state, while the tab shows it.
 *
 *   const code = useTabCode(entry.id, unlock.phase === "open");
 *   code.on          // { code, ends, period } while open, else null
 *   code.copy()      // the shown code to the clipboard, cleared after a minute
 *   code.copyPhase   // "copied" only once it is on the clipboard, "refused" when the device said no (the button then reads Tap to copy)
 *
 * Hygiene as a password's (./useSecret.ts): never logged, never in a store, a param or an announcement. It goes the moment `open` turns false
 * (the tab left, the app in the background, the cap) and when the row unmounts; the Vault gives nothing once its own unlock has ended.
 */
import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";

import { useCopy } from "@/core/platform/use-copy";

import { copySecret } from "./clipboard";
import type { CodesRefusal } from "./codes-unlock";
import { useVault } from "./store";
import { noCheckLine } from "./useSecret";

export type CodeOnScreen = { code: string; ends: number; period: number };

/** "123456" → "123 456"; "12345678" → "1234 5678"; a 7-digit code stays whole. */
export function groupCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export function useTabCode(id: string, open: boolean) {
  const [on, setOn] = useState<CodeOnScreen | null>(null);
  useEffect(() => {
    if (!open) {
      setOn(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const place = () => {
      if (!live) return;
      const shown = useVault.getState().tabCode(id);
      if (!shown.ok) {
        setOn(null);
        return;
      }
      setOn({ code: shown.code, ends: shown.ends, period: shown.period });
      timer = setTimeout(place, Math.max(0, shown.ends - Date.now()) + 50);
    };
    place();
    return () => {
      live = false;
      clearTimeout(timer);
      setOn(null);
    };
  }, [id, open]);

  // quiet: the code's row says it in full ("Code copied. Clears in 1 minute."), so the plain "Copied" isn't said as well
  const { phase: copyPhase, copy: writeCopy } = useCopy(copySecret, { quiet: true });
  /** Copies the shown code; it is on the screen already, so no new check and the write starts inside the tap. True once it is on the clipboard. */
  const copy = async (): Promise<boolean> => (open && on ? writeCopy(on.code) : false);

  return { on: open ? on : null, copy, copyPhase };
}

/** The Vault's store as the Codes tab's unlock asks it, read at each call (a signed-in build swaps the store's functions in). */
export const CODES_LOCK = {
  unlockCodes: (reason: string) => useVault.getState().unlockCodes(reason),
  lockCodes: () => useVault.getState().lockCodes(),
};

/** Why the codes stayed locked, said under the prompt; a dismissed check says nothing. */
export function unlockLine(refused: CodesRefusal | null, bio: string): string | null {
  if (refused === "failed") return bio === "Face ID" || bio === "Touch ID" ? t`${bio} didn’t recognise you. Try again.` : t`That didn’t work. Try again.`;
  if (refused === "passcode") return noCheckLine("code");
  return refused === "offline" ? t`Your Vault can’t be read right now. Try again.` : null;
}
