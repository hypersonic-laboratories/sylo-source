// What your Sylo has learned about working with the person (the client protocol, rules 815 to 818): a few short lines it writes for itself, twice a day,
// from the person's own recent chat, and keeps sealed in its own storage. Two slots of its prompt hold them: AGENTS.md (`way`, how to work with this
// person) and TOOLS.md (`tool`, what is particular to their use of the commands). The person sees every line and has any of them forgotten.
//
// A line's words are guidance written from the person's own messages, so they are the person's content: they travel only in frames to the person's own
// connections and sealed in their store, never in a log line, an error report, a push notification or analytics. Logs hold counts and codes.
import * as z from "zod";

/** The minor that added what your Sylo learned about working with the person (rules 815 to 818). */
export const KNOW_HOW_MINOR = 82;

/** The most lines the record holds (rule 815); the prompt's two slots hold fewer of the longest. */
export const KNOW_HOW_MAX_LINES = 24;
/** The most code points of one line (rule 815): one short sentence. */
export const KNOW_LINE_POINTS = 140;
/** The most forgotten lines whose fingerprint is kept so the same words are not written again (rule 815). */
export const KNOW_HOW_MAX_FORGOTTEN = 40;

/** The most standing instructions of the person's a frame carries, and the most code points of one (rule 817): past what the brief that keeps them holds. */
export const KNOW_HOW_MAX_TOLD = 16;
export const KNOW_TOLD_POINTS = 320;

/** What a line is for (rule 815): `way` fills AGENTS.md, `tool` fills TOOLS.md. A later minor may add kinds; a client shows one it doesn't know as `way`. */
export const knowHowKinds = ["way", "tool"] as const;
export type KnowHowKind = (typeof knowHowKinds)[number];
/** Why a list or a forget was refused, in the order the server checks (rule 817). A later minor may add to them. */
export const knowHowCodes = ["no_keys", "busy", "unavailable", "not_found"] as const;

const opId = z.string().min(1).max(64);
const time = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, "an ISO time in UTC, to the millisecond");

/**
 * One line of guidance: well-formed text on one line, 1 to `KNOW_LINE_POINTS` code points, with no control or format character, no angle bracket
 * and no address, so a screen draws it as plain text and a prompt holds it as plain words.
 */
export const knowLineText = z
  .string()
  .min(1)
  .refine((text) => [...text].length <= KNOW_LINE_POINTS, "at most 140 code points")
  .refine((text) => text.isWellFormed() && text === text.trim(), "trimmed, well-formed text")
  .refine((text) => !/[\p{Cc}\p{Cf}<>]/u.test(text) && !/[a-z][a-z0-9+.-]*:\/\/|\/\/\S|www\./iu.test(text), "plain words on one line");

/**
 * A line as the device shows it (rule 817): its number, what it is for, its words and when it was first written. A kind a later minor adds is shown as
 * `way` (rule 815): the wire schema reads one it doesn't know that way, where the stored record, which only this version writes, holds the kinds it has.
 */
export const knowHowLineSchema = z.strictObject({ id: z.int().min(1), kind: z.enum(knowHowKinds).catch("way"), text: knowLineText, at: time });
export type KnowHowLine = z.infer<typeof knowHowLineSchema>;

/** A standing instruction the person gave in chat (rule 817), in the words kept, which may hold a link; `at` is when those words were last set. Shown as plain text. */
export const knowToldSchema = z.strictObject({
  id: z.int().min(1),
  text: z
    .string()
    .min(1)
    .refine((text) => [...text].length <= KNOW_TOLD_POINTS, "at most 320 code points")
    .refine((text) => text.isWellFormed() && text === text.trim() && !/[\p{Cc}\u2028\u2029]/u.test(text), "one trimmed, well-formed line"),
  at: time,
});
export type KnowTold = z.infer<typeof knowToldSchema>;

/**
 * The one record (rule 815), sealed in your Sylo's own storage: the lines, the number the next line takes (never given twice), the fingerprints of the
 * lines the person had forgotten (no words), how far in the conversation the last reflection read (`cursor`, a message's seq) and when it ended.
 * A line keeps when it was last confirmed and how many reflections confirmed it, which decide what is let go first when the slots are full.
 */
export const knowHowRecordSchema = z.strictObject({
  v: z.literal(1),
  next: z.int().min(1),
  lines: z
    .array(
      z.strictObject({
        id: z.int().min(1),
        kind: z.enum(knowHowKinds),
        text: knowLineText,
        at: time,
        last: time,
        seen: z.int().min(1).max(1000),
      }),
    )
    .max(KNOW_HOW_MAX_LINES),
  forgot: z.array(z.string().regex(/^[0-9a-f]{16}$/)).max(KNOW_HOW_MAX_FORGOTTEN),
  cursor: z.int().min(0),
  reflected: time.exactOptional(),
});
export type KnowHowRecord = z.infer<typeof knowHowRecordSchema>;

/** A person's record before the first reflection. */
export function newKnowHow(): KnowHowRecord {
  return { v: 1, next: 1, lines: [], forgot: [], cursor: 0 };
}

// A device asks for what your Sylo has learned (rule 817). The answer is one `know_how`.
export const knowHowGetFrameSchema = z.strictObject({ type: z.literal("know_how_get"), opId });
// The person has a line forgotten, or all of them (rule 817): a device sends it once they have said so. The answer is one `know_how`, the lines left.
export const knowHowForgetFrameSchema = z
  .strictObject({ type: z.literal("know_how_forget"), opId, id: z.int().min(1).exactOptional(), all: z.literal(true).exactOptional() })
  .refine((frame) => (frame.id === undefined) !== (frame.all === undefined), { message: "one line, or all of them" });

// The lines your Sylo has learned, newest first (rule 817); `reflected` is when it last looked back; or a code and nothing else.
export const knowHowFrameSchema = z
  .strictObject({
    type: z.literal("know_how"),
    opId,
    lines: z.array(knowHowLineSchema).max(KNOW_HOW_MAX_LINES),
    reflected: time.exactOptional(),
    // The person's standing instructions, newest first (capability `know_how_told`); absent when they can't be read, so a client never shows "none" for that.
    told: z.array(knowToldSchema).max(KNOW_HOW_MAX_TOLD).exactOptional(),
    // A code a later minor adds is read as `unavailable` (rule 817).
    code: z.enum(knowHowCodes).catch("unavailable").exactOptional(),
  })
  .refine((frame) => new Set(frame.lines.map((line) => line.id)).size === frame.lines.length, { message: "no line twice" })
  .refine((frame) => new Set(frame.told?.map((each) => each.id)).size === (frame.told?.length ?? 0), { message: "no instruction twice" })
  .refine((frame) => frame.code === undefined || (frame.lines.length === 0 && frame.reflected === undefined && frame.told === undefined), {
    message: "a code and nothing else",
  });

export type KnowHowGetFrame = z.infer<typeof knowHowGetFrameSchema>;
export type KnowHowForgetFrame = z.infer<typeof knowHowForgetFrameSchema>;
export type KnowHowFrame = z.infer<typeof knowHowFrameSchema>;

/** The frames of this minor, by type, which the codec and `typeMinors` register. */
export const KNOW_HOW_CLIENT_TYPES = ["know_how_get", "know_how_forget"] as const;
export const KNOW_HOW_SERVER_TYPES = ["know_how"] as const;

/** How many `know_how_get` and `know_how_forget` the person's connections together may send in a minute (rule 817). */
export const KNOW_HOW_PER_MINUTE = 30;

/** The wire form of the record: newest first (a line's number grows with its making), with nothing but what a screen draws. */
export function wireKnowHow(record: KnowHowRecord): { readonly lines: KnowHowLine[]; readonly reflected?: string } {
  const lines = [...record.lines].sort((a, b) => b.id - a.id).map(({ id, kind, text, at }) => ({ id, kind, text, at }));
  return { lines, ...(record.reflected === undefined ? {} : { reflected: record.reflected }) };
}
