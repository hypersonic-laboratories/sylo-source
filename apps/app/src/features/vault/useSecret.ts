import { t } from "@lingui/core/macro";
/**
 * A secret on screen for a moment (the brief: "Revealing a password or a full card number needs Face
 * ID and shows it only briefly"). The one place a password or a card number lives on the phone: this
 * hook's state, while it's shown.
 *
 *   const secret = useSecret('hydro', { what: 'Password', reason: 'Show your torontohydro.com password', reveal });
 *   secret.show()    // Face ID, then the Vault's answer; hides itself after 15 s (30 s with VoiceOver)
 *   secret.hide()    // early
 *   secret.copy()    // a card's number to the clipboard (Face ID first if it isn't shown), cleared after a minute
 *   secret.copyPhase // "copied" only once it is on the clipboard, "refused" when the device said no (the button then reads Tap to copy)
 *
 * A login's password, and a signed-in build's card number, come through `reveal` (the Vault's store: the vault
 * on this device behind its check, or the sample story's): a password is shown, never copied; a card number may be copied once the check has passed
 * (`copyable`), and the clipboard is cleared a minute later.
 *
 * Hygiene: never logged, never in a store, a param or an announcement. It goes on Hide, when
 * its time is up, when the page closes, and whenever the app leaves the foreground (so the app
 * switcher's snapshot never holds it).
 *
 * A browser refuses a clipboard write that comes too long after the tap, and the check before a hidden number's copy takes that long. The copy then says
 * "Tap to copy" and keeps the number, already checked, for that line's few seconds so the next tap writes it straight from the tap; it is dropped with the
 * line, when the app leaves the foreground, and when the page closes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { useCopy } from "@/core/platform/use-copy";
import { inDesktopApp } from "@/core/platform/web-passkey";
import { announce, haptic, useScreenReader } from "@/design";
import { useBiometryName } from "@/ui/useBiometryName";

import { createCheckedCopy } from "./checked-copy";
import { copySecret } from "./clipboard";
import { confirmItsYou } from "./confirm";
import { fetchSecret } from "./pod";
import type { Revealed } from "./store";

/** How long a secret stays on screen (VoiceOver gets longer: no critical information only in a timed element). */
export const SHOW_MS = 15_000;
export const SHOW_MS_VO = 30_000;

export type SecretPhase = "hidden" | "checking" | "shown";

/** What a failed check says, by the check it was (biometric words branch on the biometry). */
function failedLine(bio: string): string {
  if (bio === "Face ID" || bio === "Touch ID") return t`${bio} didn’t recognise you. Try again.`;
  if (bio === "your fingerprint") return t`Your fingerprint didn’t match. Try again.`;
  if (bio === "your passcode") return t`That passcode didn’t work. Try again.`;
  return t`That didn’t work. Try again.`;
}

/** The word for what a secret is, as the person reads it: `what` itself is English, the value the code compares against. */
export function secretWord(what: string): string {
  if (what === "Password") return t`Password`;
  if (what === "Billing address") return t`Billing address`;
  if (what === "Card number") return t`Card number`;
  return what;
}

/** Why a password wasn't shown, said next to its row: the check said no, it isn't there, this phone can't check, or the Vault can't be read. */
function revealLine(shown: Exclude<Revealed, { ok: true }>, bio: string, what: string): string | null {
  const reason = shown.reason;
  // a login's password, a card's billing address, or (anything else) a card number
  const card = what !== "Password";
  const noun = what === "Password" ? "password" : what === "Billing address" ? "billing address" : "card number";
  if (reason === "failed") return failedLine(bio);
  if (reason === "no_password") {
    const signsIn = shown.signsIn;
    return t`This login has no password. It signs in with: ${signsIn}.`;
  }
  if (reason === "gone") return card ? t`This card isn’t in your Vault anymore.` : t`This login isn’t in your Vault anymore.`;
  if (reason === "passcode") return noCheckLine(noun);
  return reason === "offline" ? t`Your Vault can’t be read right now. Try again.` : null;
}

/** What it says when this device has no check of the person to give, by where it runs: a phone's biometrics, a browser's platform authenticator, or the desktop app's window. */
export function noCheckLine(noun: "password" | "billing address" | "card number" | "code"): string {
  if (Platform.OS !== "web") {
    if (noun === "password") return t`Showing a password needs Face ID or a fingerprint set up on this phone.`;
    if (noun === "billing address") return t`Showing a billing address needs Face ID or a fingerprint set up on this phone.`;
    if (noun === "card number") return t`Showing a card number needs Face ID or a fingerprint set up on this phone.`;
    return t`Showing a code needs Face ID or a fingerprint set up on this phone.`;
  }
  if (inDesktopApp()) {
    if (noun === "password") return t`The desktop app can’t check it’s you yet. Open Sylo in your browser or on your phone to show a password.`;
    if (noun === "billing address") return t`The desktop app can’t check it’s you yet. Open Sylo in your browser or on your phone to show a billing address.`;
    if (noun === "card number") return t`The desktop app can’t check it’s you yet. Open Sylo in your browser or on your phone to show a card number.`;
    return t`The desktop app can’t check it’s you yet. Open Sylo in your browser or on your phone to show a code.`;
  }
  if (noun === "password") return t`Showing a password here needs Touch ID, Windows Hello or a screen lock set up on this computer.`;
  if (noun === "billing address") return t`Showing a billing address here needs Touch ID, Windows Hello or a screen lock set up on this computer.`;
  if (noun === "card number") return t`Showing a card number here needs Touch ID, Windows Hello or a screen lock set up on this computer.`;
  return t`Showing a code here needs Touch ID, Windows Hello or a screen lock set up on this computer.`;
}

export function useSecret(
  entryId: string,
  { what, reason, mock, reveal, copyable }: { what: string; reason: string; mock?: boolean; reveal?: () => Promise<Revealed>; copyable?: boolean },
) {
  const sr = useScreenReader();
  const bio = useBiometryName();
  const [value, setValue] = useState<string | null>(null);
  const [phase, setPhase] = useState<SecretPhase>("hidden");
  const [error, setError] = useState<string | null>(null);
  // a new key per showing, so its drain starts again
  const [shownKey, setShownKey] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  // quiet: the card's toast says what was copied ("Card number copied"), so the plain "Copied" isn't said as well
  const { phase: copyPhase, copy: writeCopy } = useCopy(copySecret, { quiet: true });
  // a checked number whose copy was refused, kept for the tap that retries it
  const checked = useRef(createCheckedCopy(writeCopy));
  const showMs = sr ? SHOW_MS_VO : SHOW_MS;

  useEffect(() => {
    checked.current.phase(copyPhase);
  }, [copyPhase]);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setValue(null);
    setPhase((p) => (p === "shown" ? "hidden" : p));
  }, []);

  useEffect(() => {
    alive.current = true;
    // leaving the foreground hides it: the app switcher's snapshot never holds a secret
    const sub = AppState.addEventListener("change", (s) => {
      checked.current.appState(s);
      if (s !== "active") hide();
    });
    return () => {
      alive.current = false;
      checked.current.drop();
      sub.remove();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [hide]);

  /** The Vault's own check and answer, for a login's password; null when it didn't happen (and why is said next to the row). */
  const revealChecked = async (from: () => Promise<Revealed>): Promise<string | null> => {
    setError(null);
    setPhase("checking");
    const shown = await from();
    if (!alive.current) return null;
    if (shown.ok) return shown.secret;
    setPhase("hidden");
    const line = revealLine(shown, bio, what);
    if (line) {
      if (shown.reason === "failed") haptic("error");
      setError(line);
      announce(line, { assertive: true, shownIn: "alert" });
    }
    return null;
  };

  /** Face ID, then the Vault's answer; null when it didn't happen (and why is said next to the row). */
  const fetchChecked = async (): Promise<string | null> => {
    if (reveal) return revealChecked(reveal);
    setError(null);
    setPhase("checking");
    const r = await confirmItsYou(reason, mock);
    if (!alive.current) return null;
    if (r !== "ok") {
      setPhase("hidden");
      if (r === "failed") {
        // the causal frame: the check said no
        haptic("error");
        const line = failedLine(bio);
        setError(line);
        announce(line, { assertive: true, shownIn: "alert" });
      }
      return null;
    }
    const secret = await fetchSecret(entryId);
    if (!alive.current) return null;
    if (!secret) {
      setPhase("hidden");
      setError(t`Your Vault has nothing saved for this.`);
      return null;
    }
    return secret;
  };

  const show = async () => {
    if (phase !== "hidden") return;
    const secret = await fetchChecked();
    if (!secret) return;
    setValue(secret);
    setPhase("shown");
    setShownKey((k) => k + 1);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(hide, showMs);
    const word = secretWord(what);
    const seconds = showMs / 1000;
    announce(t`${word} shown for ${seconds} seconds.`);
  };

  /**
   * Copies it (Face ID first when it isn't shown; copying doesn't show it). Resolves true once it's on the clipboard. With the number in hand (shown, or
   * checked and refused a moment ago) nothing is awaited before the write, so it starts inside the tap (./checked-copy.ts).
   */
  const copy = async (): Promise<boolean> => {
    // a login's password is shown, never copied
    if (phase === "checking" || (reveal && !copyable)) return false;
    return checked.current.copy(value, async () => {
      const secret = await fetchChecked();
      // copied, not shown: back to hidden once the check is done
      setPhase((p) => (p === "checking" ? "hidden" : p));
      return secret;
    });
  };

  return { value, phase, error, show, hide, copy, copyPhase, showMs, shownKey };
}
