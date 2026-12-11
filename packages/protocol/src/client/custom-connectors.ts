// Custom connectors (client protocol rules 1148 to 1155, capability `custom_connectors`): a device asks your Sylo to look at an MCP server's address, is
// told what it found as a proposal, and then connects it with a tap. Only `custom_connect` from a device ever connects one; nothing else on this wire does.
import * as z from "zod";

export const CUSTOM_CLIENT_TYPES = ["custom_probe", "custom_connect"] as const;
export const CUSTOM_SERVER_TYPES = ["custom_proposed", "custom_consent"] as const;

/** The longest address a person may type or paste (the connectors spec, rule 118). */
export const MAX_CUSTOM_URL = 2048;
/** The most tool names a proposal lists. */
export const MAX_PROPOSED_TOOLS = 8;
/** Why a probe found nothing to propose. */
export const customProbeFailures = ["invalid_flag_value", "not_mcp", "unavailable", "limit_reached", "not_available"] as const;
export type CustomProbeFailure = (typeof customProbeFailures)[number];

const id = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_-]{1,64}$/);
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const SERVER = /^x-[a-z0-9-]{1,29}$/;
// Visible ASCII after `https://`, as the connectors spec's consent pages are (rule 16), so what a device checks is what it opens.
const CONSENT_URL = /^https:\/\/[\x21-\x7e]+$/;
// Server-supplied text is plain, cut and one line: a control character would be an escape a screen reads as a command.
const text = (max: number) =>
  z
    .string()
    .min(1)
    .refine((value) => value.isWellFormed() && [...value].length <= max && !/\p{Cc}/u.test(value), `1 to ${max} code points on one line`);
const host = z.string().min(1).max(253).regex(HOST);
const time = z.int().min(0);

/** A device asks your Sylo to look at an address (rule 1148). Answered by one `custom_proposed`, with the same `probeId`. */
export const customProbeFrameSchema = z.strictObject({ type: z.literal("custom_probe"), probeId: id, url: z.string().min(1).max(MAX_CUSTOM_URL) });

/** The person's tap on a proposal, or on "connect another account" of a server they have (rule 1149): exactly one of `proposalId` and `server`. */
export const customConnectFrameSchema = z
  .strictObject({
    type: z.literal("custom_connect"),
    connectId: id,
    return: z.enum(["web", "native"]),
    proposalId: z.string().regex(PROPOSAL_ID).exactOptional(),
    server: z.string().regex(SERVER).exactOptional(),
  })
  .refine((frame) => (frame.proposalId === undefined) !== (frame.server === undefined), { message: "a proposal or a server, never both" });

/**
 * What a probe found (rule 1150), or why nothing: a proposal has every member but `code`, a failure has `probeId` and `code` and nothing else. A proposal that
 * your Sylo made itself (`sylo app add`) has no `probeId`. Every text is the server's own: shown as plain cut text, never as markup, a link or an instruction.
 */
export const customProposedFrameSchema = z
  .strictObject({
    type: z.literal("custom_proposed"),
    probeId: id.exactOptional(),
    proposalId: z.string().regex(PROPOSAL_ID).exactOptional(),
    title: text(64).exactOptional(),
    endpointHost: host.exactOptional(),
    authHost: host.exactOptional(),
    kind: z.literal("remote").exactOptional(),
    runs: z.literal("sylo").exactOptional(),
    tools: z.int().min(0).max(128).exactOptional(),
    toolNames: z.array(text(64)).max(MAX_PROPOSED_TOOLS).exactOptional(),
    by: z.enum(["person", "sylo"]).exactOptional(),
    source: text(512).exactOptional(),
    forTask: text(120).exactOptional(),
    expires: time.exactOptional(),
    code: z.enum(customProbeFailures).exactOptional(),
  })
  .refine(
    (frame) => {
      if (frame.code !== undefined) {
        return frame.probeId !== undefined && Object.keys(frame).length === 3;
      }
      return (
        frame.proposalId !== undefined &&
        frame.title !== undefined &&
        frame.endpointHost !== undefined &&
        frame.kind !== undefined &&
        frame.runs !== undefined &&
        frame.tools !== undefined &&
        frame.toolNames !== undefined &&
        frame.by !== undefined &&
        frame.expires !== undefined
      );
    },
    { message: "a proposal carries its members, a failure only probeId and code" },
  );

/** The page a device opens to sign in at a custom server (rule 1151): checked by the device (`check_custom_consent`) before it opens anything. */
export const customConsentFrameSchema = z.strictObject({
  type: z.literal("custom_consent"),
  connectId: id,
  url: z.string().min(9).max(4096).regex(CONSENT_URL),
  expires: time,
});

export type CustomProbeFrame = z.infer<typeof customProbeFrameSchema>;
export type CustomConnectFrame = z.infer<typeof customConnectFrameSchema>;
export type CustomProposedFrame = z.infer<typeof customProposedFrameSchema>;
export type CustomConsentFrame = z.infer<typeof customConsentFrameSchema>;
