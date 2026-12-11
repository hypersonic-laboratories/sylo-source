// What a Vault card says when this device cannot make the check a saved login or a card needs, in words that name the device the person holds.
// A phone is asked for its biometric and a Mac's desktop window for Touch ID; a browser tab, Windows and Linux keep no fingerprint or face key, so nothing
// set up there would change the answer and the card says where saved logins and cards are not used instead.
import { t } from "@lingui/core/macro";
import { type Biometry, checkAsk, type Here, hereOf, onHere, sentenceStart, setsUp, thisHere } from "../../../../ui/useBiometryName";

/** A sign-in card's line for a device that cannot check the person. */
export const signInNoCheck = (here: Here = hereOf()): string =>
  setsUp(here)
    ? t`Set up ${{ ask: checkAsk(here) }} ${{ where: onHere(here) }} to use a saved login.`
    : t`Saved logins can’t be used ${{ where: onHere(here) }}. Sign in yourself.`;

/** A payment card's line for a device that cannot check the person. */
export const payNoCheck = (here: Here = hereOf()): string => {
  if (!setsUp(here)) {
    return t`Paying with a card can’t be done ${{ where: onHere(here) }}. Pay yourself.`;
  }
  const ask = here === "mac" ? checkAsk(here) : t`Face ID or a fingerprint`;
  const where = onHere(here);
  return t`Set up ${ask} ${where} to pay with a card.`;
};

/** Why a real payment offers no card on this device, and what's left: the task's own Take control, to pay in the browser yourself. */
export function payWithheldLine(withheld: string, name: string, bio: Biometry, here: Here = hereOf()): string {
  switch (withheld) {
    case "stopped":
      return t`Paying is stopped, so ${name} pays with no card. Turn off Stop paying in your Wallet, or take control and pay yourself.`;
    case "no_check":
      // a browser tab, Windows and Linux keep no fingerprint or face key: no card is paid with there, whatever is set up
      if (!setsUp(here)) {
        return t`Paying with a card from your Vault can’t be done ${{ where: onHere(here) }}. You can take control and pay yourself.`;
      }
      // a fingerprint or face the phone has now, though Sylo's keys were made before it was set up: say that, not that there is none
      if (bio.enrolled) {
        return t`${{ check: sentenceStart(bio.name) }} was set up after Sylo was on ${{ device: thisHere(here) }}, so paying with a card from your Vault can’t use it yet. You can take control and pay yourself.`;
      }
      return t`Paying with a card from your Vault needs ${{ ask: checkAsk(here) }} set up ${{ where: onHere(here) }}. You can take control and pay yourself.`;
    case "processor":
      return t`${name} can’t pay this site with a card from your Vault yet. You can take control and pay yourself.`;
    default:
      return t`Your cards can’t be used on this device right now. You can take control and pay yourself.`;
  }
}

/** A link sign-in card's line when this device does not open the link from mail. */
export const noLinksLine = (site: string, here: Here = hereOf()): string =>
  t`${{ device: sentenceStart(thisHere(here)) }} doesn’t open sign-in links for ${site}. Sign in yourself.`;

/** Why this device won't type into a request whose key it couldn't check to where the request says it goes. */
export const refusedLine = (here: Here = hereOf()): string =>
  t`${{ device: sentenceStart(thisHere(here)) }} couldn’t check where this sign-in goes, so it won’t type anything. Sign in yourself.`;
