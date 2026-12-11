// The copies of "On its own" logins a person's Sylo keeps (client protocol rules 1091 and 1092, capability `vault_pod`): a full device puts one with `pod_login_put`, takes
// one away with `pod_login_drop`, and is told what is kept with `pod_logins`. A copy is the crypto core's `pod-login` object sealed to the `logins` scope (crypto objects
// rule 299), so these frames carry the seal and numbers and names of sites, never a password, a username or a site's full address. Lab only: an account whose mode does not keep
// pod copies is told `on: false` and an empty list, and its puts and drops change nothing.
import * as z from "zod";

export const POD_LOGIN_CLIENT_TYPES = ["pod_login_put", "pod_login_drop"] as const;
export const POD_LOGIN_SERVER_TYPES = ["pod_logins"] as const;
/** The frames of capability `pod_made` (rules 1164 to 1167): a full device asks for a login your Sylo made, and is given its copy. */
export const POD_MADE_CLIENT_TYPES = ["pod_login_get"] as const;
export const POD_MADE_SERVER_TYPES = ["pod_login_copy"] as const;

/** The most copies a Sylo keeps: a vault holds far fewer logins that say `own`, and the list of them rides on every full device's sync. */
export const MAX_POD_LOGINS = 256;
/** The most registrable domains a copy is filed under: one for each of the 16 origins a login may name (crypto objects, rule 122). */
export const MAX_POD_DOMAINS = 16;
/** The longest sealed copy: an envelope's header, the copy and the authentication tag (crypto objects, rules 49 and 301), 4096 + 32768 + 16 bytes. */
export const MAX_POD_SEALED_BYTES = 4096 + 32_768 + 16;
/** The same in base64url characters. */
export const MAX_POD_SEALED_TEXT = Math.ceil((MAX_POD_SEALED_BYTES * 4) / 3);

/** A vault record's id: 16 random bytes in base64url (crypto objects, rule 121). */
const itemId = z
  .string()
  .length(22)
  .regex(/^[A-Za-z0-9_-]{22}$/u);
const version = z
  .int()
  .min(1)
  .max(2 ** 31 - 1);
const epoch = z
  .int()
  .min(0)
  .max(2 ** 31 - 1);
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
/** A registrable domain as the core writes one (crypto objects, rule 300): the host's labels in lower case, 253 characters at most. */
const domain = z
  .string()
  .min(3)
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u);
// The domains are ASCII, so the order of their code units is the order of their UTF-8 bytes.
const increasing = (values: readonly string[]) => values.every((value, index) => index === 0 || (values[index - 1] ?? "") < value);

/**
 * A device puts the copy of one login (rule 1091): the vault record's `item` and `version` it was made from, the `logins` `epoch` it is sealed to, the registrable `domains`
 * of its origins in increasing order (what the copy is filed under, never what it holds) and the `sealed` copy itself, which your Sylo keeps byte for byte and never opens
 * outside a fill. Refused below the version it keeps (`stale_item`, in the `refused` member of the `pod_logins` that answers).
 */
export const podLoginPutFrameSchema = z.strictObject({
  type: z.literal("pod_login_put"),
  item: itemId,
  version,
  epoch,
  domains: z.array(domain).min(1).max(MAX_POD_DOMAINS).refine(increasing, "in increasing order, none repeated"),
  sealed: z.string().min(1).max(MAX_POD_SEALED_TEXT).regex(BASE64URL),
});

/** A device takes the copy of `item` away (rule 1091), whatever its version: the login was switched off, or deleted. */
export const podLoginDropFrameSchema = z.strictObject({ type: z.literal("pod_login_drop"), item: itemId });

/**
 * Why a put was not kept (rule 1091): the copy was older than the one kept, this Sylo keeps no pod copies, or it already keeps the most it lists (`too_many`). `not_made` answers
 * a `pod_login_get` for an item that is not kept or not made by your Sylo (rule 1166), only to a connection that said `pod_made`.
 */
export const podLoginRefusals = ["stale_item", "pod_off", "too_many", "not_made"] as const;
export type PodLoginRefusal = (typeof podLoginRefusals)[number];

// `made` (capability `pod_made`, rule 1165): the copy was made by your Sylo for a sign-up, and no device has put one of that item yet.
const keptPodLogin = z.strictObject({ item: itemId, version, epoch, made: z.literal(true).exactOptional() });

/**
 * What your Sylo keeps (rule 1091), ids and numbers alone: on each full device's sync, and as the answer to every put and drop. `on` is false where the account's mode keeps no
 * pod copies, with none listed. `refused` is present when the frame answers a put that was not kept, naming the item.
 */
export const podLoginsFrameSchema = z
  .strictObject({
    type: z.literal("pod_logins"),
    on: z.boolean(),
    /** Capability `pod_made` (rule 1165): `true` where this Sylo's mode makes a login for a sign-up, so a device names `logins` for a browser task even with none of its own. */
    makes: z.literal(true).exactOptional(),
    logins: z.array(keptPodLogin).max(MAX_POD_LOGINS),
    refused: z.strictObject({ item: itemId, code: z.enum(podLoginRefusals) }).exactOptional(),
  })
  .refine((frame) => new Set(frame.logins.map((each) => each.item)).size === frame.logins.length, { message: "each item once" })
  .refine((frame) => frame.on || frame.logins.length === 0, { message: "an account without pod copies keeps none" })
  .refine((frame) => frame.on || frame.makes === undefined, { message: "an account without pod copies makes none" });

/** A full device asks for the copy of a login your Sylo made (rule 1166): answered by `pod_login_copy`, or by `pod_logins` with `refused` `not_made`. */
export const podLoginGetFrameSchema = z.strictObject({ type: z.literal("pod_login_get"), item: itemId });

/**
 * The copy of a login your Sylo made, as it keeps it (rule 1166): the `sealed` bytes `pod_login_put` carries, which only a full device's own keys open (the `logins` secret of the
 * `epoch` it is sealed to). Sent only for a made item, only to the device that asked, never a password, a username or an address.
 */
export const podLoginCopyFrameSchema = z.strictObject({
  type: z.literal("pod_login_copy"),
  item: itemId,
  version,
  sealed: z.string().min(1).max(MAX_POD_SEALED_TEXT).regex(BASE64URL),
});

export type PodLoginPutFrame = z.infer<typeof podLoginPutFrameSchema>;
export type PodLoginDropFrame = z.infer<typeof podLoginDropFrameSchema>;
export type PodLoginsFrame = z.infer<typeof podLoginsFrameSchema>;
export type PodLoginGetFrame = z.infer<typeof podLoginGetFrameSchema>;
export type PodLoginCopyFrame = z.infer<typeof podLoginCopyFrameSchema>;
/** One kept copy as `pod_logins` lists it. */
export type KeptPodLogin = z.infer<typeof keptPodLogin>;
