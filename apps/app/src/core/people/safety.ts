// The safety code (the people spec, rule 33): six groups of five digits, made by the crypto core from an account id and its identity key,
// which two people compare in person or on a call. A full device shows a contact's from the identity the pin it keeps holds ("Check it's
// really Sam"), and the person's own from their current identity ("Your safety code"). It changes whenever either person locks a device
// out. No screen reads it aloud, sends it or gives it to your Sylo; this module gives it to the screen alone. A web device holds no pin it
// can check, and shows none (`use_phone`).
import { decodeBase64url } from "@sylo/protocol/base64url";
import { readContacts } from "./contact-store.ts";
import type { LinksContext } from "./link-context.ts";
import { readPins } from "./pin-keeper.ts";

export type SafetyCode = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: string };

/** The person's own safety code: their account and current identity. */
export async function ownSafetyCode(ctx: LinksContext): Promise<SafetyCode> {
  const device = ctx.place === "web" ? undefined : await ctx.device();
  const identity = device?.ownIdentity();
  if (device === undefined || identity === undefined) {
    return { ok: false, code: "use_phone" };
  }
  const made = device.safetyCode({ account: device.account(), identity });
  return made.ok ? { ok: true, text: made.text } : made;
}

/** A contact's safety code, from the identity the pin this device's records keep holds; `no_pin` where none checks. */
export async function contactSafetyCode(ctx: LinksContext, id: string): Promise<SafetyCode> {
  const device = ctx.place === "web" ? undefined : await ctx.device();
  if (device === undefined) {
    return { ok: false, code: "use_phone" };
  }
  const contacts = await readContacts(device, ctx);
  if (!contacts.ok) {
    return contacts;
  }
  const contact = contacts.value.find((each) => each.id === id);
  if (contact === undefined) {
    return { ok: false, code: "not_found" };
  }
  const pins = await readPins(device, ctx.records);
  if (!pins.ok) {
    return pins;
  }
  const pin = pins.value.find((each) => each.account === contact.body.account);
  const checked = pin === undefined ? undefined : device.checkContactPin(pin.pin);
  const account = decodeBase64url(contact.body.account);
  if (checked?.ok !== true || checked.identity === undefined || account === undefined) {
    return { ok: false, code: "no_pin" };
  }
  const made = device.safetyCode({ account, identity: checked.identity });
  return made.ok ? { ok: true, text: made.text } : made;
}
