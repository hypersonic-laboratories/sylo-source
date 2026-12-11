/** The device's check of a custom server's sign-in URL before it opens (the contract's `check_custom_consent`): one import, so the core is given nothing else to trust. */
import { checkCustomConsent } from "@sylo/connectors/custom/consent";
import type { ConsentCheck } from "./custom-core";

export const consentCheck: ConsentCheck = (url, where) => checkCustomConsent(url, where);
