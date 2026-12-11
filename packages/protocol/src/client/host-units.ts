// A unit of work whose record stays on a person's computer, handed to their Sylo when it ends (client protocol rule 1076, from `HOST_UNIT_MINOR`): the
// host sends a digest of a coding session (the person's own words, a few short lines of what was done, the last words of each turn; masked and cut on the
// computer, never a tool's output, a file or a secret) as a `host_unit`, and the server answers each with a `host_unit_result` so the host keeps what is
// not yet taken and sends it again. The digest is the person's content: it travels only on the host's own connection and is never logged.
import * as z from "zod";

/** The minor that added `host_unit` and `host_unit_result` (rule 1076). The highest, so `PROTOCOL_MINOR` and the server's follow it. */
export const HOST_UNIT_MINOR = 257;

/** The most turns one handover carries, so that a frame of the longest words fits `MAX_FRAME_BYTES` (every character at three UTF-8 bytes). */
export const MAX_UNIT_TURNS = 16;
/** The longest a turn's `person` and `reply` are, and the most work lines a turn has and the longest each is, in UTF-16 units. */
export const MAX_UNIT_PERSON = 600;
export const MAX_UNIT_REPLY = 1000;
export const MAX_UNIT_WORK = 6;
export const MAX_UNIT_WORK_LINE = 120;
/** The longest a handover's folder is. */
export const MAX_UNIT_FOLDER = 200;
/** The highest transcript line a handover is `through`. */
export const MAX_UNIT_THROUGH = 1_000_000;

/** A handover's id: the session and the last transcript line it covers, `<session>.<through>`. */
export const HOST_UNIT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[1-9][0-9]{0,6}$/;
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A control character but a tab or a line feed would be an escape a screen reads as a command; a lone surrogate would encode as an escape a strict decoder refuses.
const ARG_CONTROL = /(?![\t\n])\p{Cc}/u;
const CONTROL = /\p{Cc}/u;
const words = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((text) => text.isWellFormed() && !ARG_CONTROL.test(text), "words with no control character but a tab or a line feed");
const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((text) => text.isWellFormed() && !CONTROL.test(text), "one line");

/** One turn of a session as the host digests it: when the person said it, what they said, what the session did and its last words. */
export const unitTurnSchema = z.strictObject({
  at: z.int().min(0),
  person: words(MAX_UNIT_PERSON),
  work: z.array(line(MAX_UNIT_WORK_LINE)).min(1).max(MAX_UNIT_WORK).exactOptional(),
  reply: words(MAX_UNIT_REPLY).exactOptional(),
});
export type UnitTurn = z.infer<typeof unitTurnSchema>;

/** A host's handover of a session's turns (rule 1076), `through` the last transcript line they cover. */
export const hostUnitFrameSchema = z
  .strictObject({
    type: z.literal("host_unit"),
    unit: z.string().regex(HOST_UNIT_ID),
    session: z.string().regex(SESSION_UUID),
    folder: line(MAX_UNIT_FOLDER),
    through: z.int().min(1).max(MAX_UNIT_THROUGH),
    turns: z.array(unitTurnSchema).min(1).max(MAX_UNIT_TURNS),
  })
  .refine((frame) => frame.unit === `${frame.session}.${frame.through}`, { message: "the unit names the session and the line it is through" });

/** What became of a handover: written or already had it, not now (keys or model away, busy), or not for this host (the person's switch is off). */
export const hostUnitOutcomes = ["taken", "later", "refused"] as const;
export type HostUnitOutcome = (typeof hostUnitOutcomes)[number];

/** The server's one answer to a `host_unit` (rule 1076). */
export const hostUnitResultFrameSchema = z.strictObject({
  type: z.literal("host_unit_result"),
  unit: z.string().regex(HOST_UNIT_ID),
  outcome: z.enum(hostUnitOutcomes),
});

/**
 * The server's word to a host about the person's Remote journal switch (rule 1076): `on` is whether a coding session on this computer may be handed over to
 * the Journal. Sent after the host is accepted and each time the person changes the switch, and never while the server does not know it; a host builds and
 * sends no digest until it has heard `on: true`, and drops what it holds when it hears `on: false`.
 */
export const hostJournalFrameSchema = z.strictObject({ type: z.literal("host_journal"), on: z.boolean() });

/** The frame types this minor added, by who sends them. */
export const HOST_UNIT_HOST_TYPES = ["host_unit"] as const;
export const HOST_UNIT_TO_HOST_TYPES = ["host_unit_result", "host_journal"] as const;
