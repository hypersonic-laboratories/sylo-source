// A connection's pre-approval (the client protocol, rules 801 to 808; the crypto objects spec, rules 220 to 224; the commands spec, rules 159
// to 162): the person's standing yes, signed with a presence key on a device, to what their Sylo does through one connected account in work
// they started. A device sets one, renews it with a device key while the person uses the app, and may dismiss it; the server tells every
// device which it holds, and shows each action that goes out under one for 20 seconds first, which any device may cancel.
import * as z from "zod";

/**
 * The minor that added pre-approvals (rules 801 to 808): their frames, `held` and `held_cancel`, and an approval card's `always`. The highest,
 * so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const PREAPPROVAL_MINOR = 80;

/** The longest pre-approval or renewal, in base64url: 2048 bytes (the crypto objects spec, rule 49). */
export const MAX_PREAPPROVAL_TEXT = 2731;
/** The longest action object a held action carries, in base64url: 65536 bytes, as an approval card's (rule 94). */
const MAX_HELD_ACTION_TEXT = 87_382;
/** The most connections `preapprovals` lists. */
export const MAX_PREAPPROVALS = 64;
/** How long an action waits under a pre-approval before it goes out (the commands spec, rule 160). */
export const HOLD_MS = 20_000;
/** The longest window of a pre-approval or a renewal (the crypto objects spec, rules 220 and 221). */
export const PREAPPROVAL_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** The latest a renewal ends, after the pre-approval's `nbf` (rule 221). */
export const PREAPPROVAL_CEILING_MS = 30 * 24 * 60 * 60_000;
/** The windows a person picks from (rule 801): 1, 3 or 7 days. */
export const PREAPPROVAL_DAYS = [1, 3, 7] as const;
/** The cap a day a pre-approval takes unless the person sets another, and the most it may be (rule 801). */
export const DEFAULT_PER_DAY = 20;
export const MAX_PER_DAY = 100;

/** How a request about a pre-approval ended (rule 805). */
export const preapprovalOutcomes = ["set", "renewed", "dismissed", "failed"] as const;
/** Where a held action stands (rule 806). */
export const heldStates = ["holding", "cancelled", "sent", "stopped"] as const;
/** How carrying a sent one out ended, as an approval card's (rule 95). */
export const heldOutcomes = ["done", "failed", "interrupted"] as const;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const CODE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const id = z.string().regex(ID);
const opaque = (max: number) => z.string().min(1).max(max).regex(BASE64URL);
const time = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const count = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

export const preapprovalSetFrameSchema = z.strictObject({
  type: z.literal("preapproval_set"),
  requestId: id,
  connection: id,
  preapproval: opaque(MAX_PREAPPROVAL_TEXT),
});

export const preapprovalRenewFrameSchema = z.strictObject({
  type: z.literal("preapproval_renew"),
  requestId: id,
  connection: id,
  renewal: opaque(MAX_PREAPPROVAL_TEXT),
});

export const preapprovalDismissFrameSchema = z.strictObject({
  type: z.literal("preapproval_dismiss"),
  requestId: id,
  connection: id,
});

export const heldCancelFrameSchema = z.strictObject({
  type: z.literal("held_cancel"),
  heldId: id,
});

export const preapprovalResultFrameSchema = z
  .strictObject({
    type: z.literal("preapproval_result"),
    requestId: id,
    connection: id,
    outcome: z.enum(preapprovalOutcomes),
    code: z.string().max(48).regex(CODE).exactOptional(),
  })
  .refine((result) => (result.outcome === "failed") === (result.code !== undefined), { message: "a refusal, and only a refusal, says why" });

export const preapprovalItemSchema = z.strictObject({
  connection: id,
  id: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  perDay: z.int().min(1).max(MAX_PER_DAY),
  used: count,
  perms: count,
  first: time,
  period: z.int().min(1).max(PREAPPROVAL_WINDOW_MS),
  ceiling: time,
  exp: time,
});

export const preapprovalsFrameSchema = z.strictObject({
  type: z.literal("preapprovals"),
  items: z
    .array(preapprovalItemSchema)
    .max(MAX_PREAPPROVALS)
    .refine((items) => new Set(items.map((item) => item.connection)).size === items.length, { message: "one item a connection" }),
});

export const heldFrameSchema = z
  .strictObject({
    type: z.literal("held"),
    heldId: id,
    action: opaque(MAX_HELD_ACTION_TEXT),
    until: time,
    state: z.enum(heldStates),
    outcome: z.enum(heldOutcomes).exactOptional(),
    runId: id.exactOptional(),
    thread: id.exactOptional(),
  })
  .refine((held) => held.outcome === undefined || held.state === "sent", { path: ["outcome"], message: "only a sent one has an outcome" });

export type PreapprovalSetFrame = z.infer<typeof preapprovalSetFrameSchema>;
export type PreapprovalRenewFrame = z.infer<typeof preapprovalRenewFrameSchema>;
export type PreapprovalDismissFrame = z.infer<typeof preapprovalDismissFrameSchema>;
export type HeldCancelFrame = z.infer<typeof heldCancelFrameSchema>;
export type PreapprovalResultFrame = z.infer<typeof preapprovalResultFrameSchema>;
export type PreapprovalItem = z.infer<typeof preapprovalItemSchema>;
export type PreapprovalsFrame = z.infer<typeof preapprovalsFrameSchema>;
export type HeldFrame = z.infer<typeof heldFrameSchema>;

/** The client frames of pre-approvals, and the server's (rules 801 to 806). */
export const PREAPPROVAL_CLIENT_TYPES = ["preapproval_set", "preapproval_renew", "preapproval_dismiss", "held_cancel"] as const;
export const PREAPPROVAL_SERVER_TYPES = ["preapproval_result", "preapprovals", "held"] as const;
