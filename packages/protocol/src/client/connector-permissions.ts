// A connection's permissions as a device changes them (the client protocol, rules 797 to 800; the connectors spec, rules 85 to 92): the
// classes of action the person allows your Sylo through one connected account, each on or off. A device turns classes off by naming the set
// it wants; turning one on also carries an action object naming that set and the approval its presence key signed over it. The server answers
// every connection with `permissions_result`. Classes and versions are content-free: no label, address or account travels here.
import * as z from "zod";
import { permissionLevels } from "../connectors/record.ts";

/**
 * The minor that added changing a connection's permissions (rules 797 to 800): `connector_permissions` and `permissions_result`. The highest,
 * so `PROTOCOL_MINOR` and the server's follow it; 75 to 77 are other branches'. This number, `PROTOCOL_MINOR` and the spec are all a
 * renumbering touches.
 */
export const PERMISSIONS_MINOR = 79;

/** The longest action object a change carries, in base64url: 4096 bytes, far more than its few fields take (rule 797). */
export const MAX_PERMISSIONS_ACTION_TEXT = 5462;
/** The longest approval, in base64url: 2048 bytes (the crypto objects spec, rule 49). */
export const MAX_PERMISSIONS_APPROVAL_TEXT = 2731;

/** How a change ended (rule 798). */
export const permissionsOutcomes = ["changed", "failed"] as const;
/**
 * Why a change failed (rule 798): the connectors spec's codes for it, a sub-intent declined or not had in time, and an approval's own codes
 * from the crypto objects spec's rule 78. A later minor may add codes; a client shows one it doesn't know as a failure.
 */
export const permissionsCodes = [
  "not_found",
  "not_connected",
  "not_offered",
  "stale",
  "grant_lacks",
  "approval_required",
  "wrong_action",
  "declined",
  "unavailable",
] as const;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const CODE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const id = z.string().regex(ID);
const opaque = (max: number) => z.string().min(1).max(max).regex(BASE64URL);
// Distinct, lowest first, none at all included: the connectors spec's rule 85 writes a set of classes so.
const classes = z
  .array(z.enum(permissionLevels))
  .max(permissionLevels.length)
  .refine((allow) => allow.every((level, at) => at === 0 || permissionLevels.indexOf(level) > permissionLevels.indexOf(allow[at - 1] ?? level)));
const version = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

// The classes wanted on, the version read, and for a raise the action object and its approval, both or neither (rule 797).
export const connectorPermissionsFrameSchema = z
  .strictObject({
    type: z.literal("connector_permissions"),
    requestId: id,
    connection: id,
    allow: classes,
    from: version,
    action: opaque(MAX_PERMISSIONS_ACTION_TEXT).exactOptional(),
    approval: opaque(MAX_PERMISSIONS_APPROVAL_TEXT).exactOptional(),
  })
  .refine((frame) => (frame.action === undefined) === (frame.approval === undefined), { message: "an action object goes with its approval" });

// A change made takes the classes now on and their version; one refused takes a code (rule 798).
export const permissionsResultFrameSchema = z
  .strictObject({
    type: z.literal("permissions_result"),
    requestId: id,
    connection: id,
    outcome: z.enum(permissionsOutcomes),
    allow: classes.exactOptional(),
    version: version.exactOptional(),
    code: z.string().max(48).regex(CODE).exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome === "changed") === (result.allow !== undefined) &&
      (result.outcome === "changed") === (result.version !== undefined) &&
      (result.outcome === "failed") === (result.code !== undefined),
    { message: "the members don't match the outcome" },
  );

export type ConnectorPermissionsFrame = z.infer<typeof connectorPermissionsFrameSchema>;
export type PermissionsResultFrame = z.infer<typeof permissionsResultFrameSchema>;
