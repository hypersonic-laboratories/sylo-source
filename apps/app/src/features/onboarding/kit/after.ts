import { t } from "@lingui/core/macro";

/**
 * Where the Kit goes once it is answered, when it is opened from Tasks rather than the sign-in walk: back to where it was opened after the
 * words were saved (or this device can't make them), and, where the account had its words already, a line saying so. The account's words
 * count as the Kit saved: the starter is claimed for them, so it doesn't stay open over words that exist.
 */
export function afterKit(alreadyHad: boolean): "back" | "saved" {
  return alreadyHad ? "saved" : "back";
}

/** What the Kit's page says once it is saved. */
export const alreadySaved = () => t`Your Emergency Kit is already saved.`;
