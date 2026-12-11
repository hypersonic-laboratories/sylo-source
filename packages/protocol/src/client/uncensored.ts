// Uncensored mode (capability `uncensored`): a side chat whose turns go to a third model. The person's acceptance of its terms and their setting are one
// sealed record in their own Sylo; a device writes it only by sending `uncensored_accept` or `uncensored_set` from the tap, and nothing the model or the
// server sends stands in for either. A frame carries no words of the person's: the version of the Terms the device showed, a switch, a side chat's id.
import * as z from "zod";

export const UNCENSORED_CLIENT_TYPES = ["uncensored_get", "uncensored_accept", "uncensored_set", "uncensored_chat"] as const;
export const UNCENSORED_SERVER_TYPES = ["uncensored"] as const;

/**
 * The date the Terms last changed in any section the click-through's checkbox names (Uncensored mode, limits of liability, claims others bring, disputes). A
 * record whose `termsVersion` is older no longer opens the gate. It moves to the new `TERMS_VERSION` in the change that publishes the new Terms, and never
 * past it (`terms.test.ts` in the app), or nobody could accept.
 */
export const UNCENSORED_TERMS_SINCE = "2026-11-19";

/** The most side chats one account fixes to Uncensored. */
export const MAX_UNCENSORED_CHATS = 200;

/** Why Uncensored was refused, in the order the edge checks (rule 1139). Content-free; a device turns each into its sheet. */
export const uncensoredRefusals = ["not_here", "client", "region", "not_accepted", "stale_terms", "off", "unavailable", "limit_reached"] as const;
export type UncensoredRefusal = (typeof uncensoredRefusals)[number];

const id = z.string().min(1).max(64);
/** A version of the Terms, as the app names it: a date. */
export const termsVersion = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const uncensoredGetFrameSchema = z.strictObject({ type: z.literal("uncensored_get") });
/** The tap of Continue on the click-through: the version of the Terms the device showed (rule 1137). */
export const uncensoredAcceptFrameSchema = z.strictObject({ type: z.literal("uncensored_accept"), opId: id, termsVersion });
/** The Settings switch (rule 1138). */
export const uncensoredSetFrameSchema = z.strictObject({ type: z.literal("uncensored_set"), opId: id, on: z.boolean() });
/** Fixes a new side chat to Uncensored, before its first message (rule 1140). */
export const uncensoredChatFrameSchema = z.strictObject({ type: z.literal("uncensored_chat"), opId: id, thread: id });

/**
 * What the server says of Uncensored, to a connection that said the capability (rule 1136): whether the control exists for this connection at all (`offered`),
 * the switch, the record that was kept and whether it still opens the gate (`current`), and, for the op `ref` answers, why it was refused. A connection for
 * which `offered` is false is shown nothing.
 */
export const uncensoredFrameSchema = z.strictObject({
  type: z.literal("uncensored"),
  offered: z.boolean(),
  on: z.boolean(),
  accepted: z.strictObject({ termsVersion, at: z.int().min(0) }).exactOptional(),
  current: z.boolean(),
  /** Present, and true, while the provider's zero data retention is not yet a written commitment (a dev pilot): Settings says "provider retention not yet confirmed". */
  unconfirmed: z.literal(true).exactOptional(),
  /** The side chats fixed to Uncensored, for a device that lists chats. Omitted from a connection that is not offered. */
  chats: z.array(id).max(MAX_UNCENSORED_CHATS).exactOptional(),
  ref: id.exactOptional(),
  refused: z.enum(uncensoredRefusals).exactOptional(),
});

export type UncensoredGetFrame = z.infer<typeof uncensoredGetFrameSchema>;
export type UncensoredAcceptFrame = z.infer<typeof uncensoredAcceptFrameSchema>;
export type UncensoredSetFrame = z.infer<typeof uncensoredSetFrameSchema>;
export type UncensoredChatFrame = z.infer<typeof uncensoredChatFrameSchema>;
export type UncensoredFrame = z.infer<typeof uncensoredFrameSchema>;

/** The record as the person's object seals it (scope `core`, kind `uncensored`): the acceptance, the switch and the chats fixed to Uncensored. It holds no words. */
export const uncensoredRecordSchema = z.strictObject({
  accepted: z.strictObject({ termsVersion, at: z.int().min(0) }).exactOptional(),
  on: z.boolean(),
  chats: z.array(id).max(MAX_UNCENSORED_CHATS),
});
export type UncensoredRecord = z.infer<typeof uncensoredRecordSchema>;
