// The audit trail's events (client protocol, rule 654): metadata of what was done to the person's things, by whom and when, kept with the debug
// traces of an account the deployment traces, sealed to the team trace key alone. Never a secret or a word of content: no username, password, card number,
// title, text or field value; a strict object, so a member outside these is refused rather than kept.
import * as z from "zod";

/** Who did it: the person, on one of their devices, or your Sylo. */
export const auditActors = ["person", "sylo"] as const;
/** What was done: a saved login or card added, changed, removed or used to sign in, the autonomy level set, or anything your Sylo changed. */
export const auditActions = ["vault.add", "vault.edit", "vault.delete", "vault.use", "autonomy.set", "sylo.edit"] as const;
/** What the item is. */
export const auditKinds = ["login", "card", "site", "note", "page", "todo", "routine", "document", "idea", "profile", "other"] as const;
export const auditOutcomes = ["done", "refused", "failed"] as const;
const auditLevels = ["conservative", "proactive", "transcendence"] as const;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** One event of the audit trail (rule 654). */
export const auditEventSchema = z
  .strictObject({
    at: z.int().min(0),
    actor: z.enum(auditActors),
    action: z.enum(auditActions),
    kind: z.enum(auditKinds).exactOptional(),
    item: z.string().regex(ID).exactOptional(),
    site: z.string().min(1).max(253).regex(HOST).exactOptional(),
    device: z.string().regex(ID).exactOptional(),
    outcome: z.enum(auditOutcomes).exactOptional(),
    level: z.enum(auditLevels).exactOptional(),
  })
  .refine((event) => event.level === undefined || event.action === "autonomy.set", { message: "a level only with autonomy.set" });

export type AuditEvent = z.infer<typeof auditEventSchema>;

/** The most events one `activity_page` holds, how long the person's own activity log keeps one, and the most it keeps (rule 682). */
export const MAX_ACTIVITY_PAGE = 50;
export const ACTIVITY_DAYS = 365;
export const MAX_ACTIVITY_EVENTS = 5000;

/** One event of the person's activity log as `activity_page` lists it: its number in the log, and the event (rule 683). */
export const activityEntrySchema = z.strictObject({ seq: z.int().min(1), event: auditEventSchema });

export type ActivityEntry = z.infer<typeof activityEntrySchema>;
