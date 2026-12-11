// Each device's own diagnostic log (the client protocol, rules 809 to 814): what the app on one of the person's devices tried and how it went
// (errors, warnings, slow frames, failed requests, where the person went, and which app and device it was), kept in the person's own object
// sealed under their keys, so any full device of theirs reads it as it reads their chats and our servers read none of it. Content-free by the
// field rule of every log: a name, codes, counts, durations and flags. Only `detail` may hold words, and a device writes one only while the
// person has turned on "Include error text" on it.
import * as z from "zod";

/**
 * The minor that added the devices' own diagnostic log (rules 809 to 814): `client_log`, `client_log_list` and `client_log_page`. The highest,
 * so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const CLIENT_LOG_MINOR = 81;

/** The most entries one `client_log` carries, and one `client_log_page` (rules 810 and 812): either frame fits `MAX_FRAME_BYTES` full. */
export const MAX_CLIENT_LOG_BATCH = 25;
export const MAX_CLIENT_LOG_PAGE = 25;
/** The most fields an entry has, and the longest `detail`, in Unicode code points (rule 810). */
export const MAX_CLIENT_LOG_FIELDS = 12;
export const MAX_CLIENT_LOG_DETAIL = 500;
/** How long the log keeps an entry, the most entries it keeps, and the most bytes of them (rule 809). */
export const CLIENT_LOG_DAYS = 3;
export const MAX_CLIENT_LOG_ENTRIES = 2000;
export const MAX_CLIENT_LOG_BYTES = 1_048_576;

/** How much an entry matters: an error, a warning, or a step worth knowing. */
export const clientLogLevels = ["error", "warn", "info"] as const;
/** What runs the app that sent it (rule 810). */
export const clientLogPlatforms = ["ios", "android", "web", "desktop", "extension", "terminal"] as const;

export type ClientLogLevel = (typeof clientLogLevels)[number];
export type ClientLogPlatform = (typeof clientLogPlatforms)[number];

// The field rule every log follows (`@sylo/diagnostics/fields`): a snake_case name, and a value that is a flag, a finite number or a code.
const FIELD_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
// An event's name: dotted lower-case words, such as `error.reported` or `frame.slow`.
const EVENT = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){0,3}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// A device's model as its platform names it ("Pixel 7 Pro", "iPhone15,2"): printable ASCII alone.
const MODEL = /^[\x20-\x7E]{1,64}$/;
// Words, but no control character: a detail is one or a few lines a person reads.
const DETAIL = /^[^\p{Cc}]*$/u;

const code = z.string().regex(CODE);
const fieldValue = z.union([z.boolean(), z.number().refine(Number.isFinite, "a finite number"), code]);

/** One entry as a device writes it (rule 810). */
export const clientLogEntrySchema = z.strictObject({
  at: z.int().min(0),
  level: z.enum(clientLogLevels),
  event: z.string().max(48).regex(EVENT),
  fields: z
    .record(z.string().regex(FIELD_NAME), fieldValue)
    .refine((fields) => Object.keys(fields).length <= MAX_CLIENT_LOG_FIELDS, `at most ${MAX_CLIENT_LOG_FIELDS} fields`)
    .exactOptional(),
  detail: z
    .string()
    .min(1)
    .regex(DETAIL)
    .refine((detail) => [...detail].length <= MAX_CLIENT_LOG_DETAIL, `at most ${MAX_CLIENT_LOG_DETAIL} code points`)
    .exactOptional(),
});

/** Which app on which device wrote a batch (rule 810). */
export const clientLogAppSchema = z.strictObject({
  platform: z.enum(clientLogPlatforms),
  version: code,
  build: code.exactOptional(),
  os: code.exactOptional(),
  model: z.string().regex(MODEL).exactOptional(),
});

/** One entry as the log keeps it and a page lists it (rule 812): its number, the device that sent it as its connection proved it, and the app. */
export const clientLogRecordSchema = clientLogEntrySchema.extend({
  seq: z.int().min(1),
  device: z.string().regex(ID).exactOptional(),
  app: clientLogAppSchema,
});

// A device's entries, oldest first, never answered (rule 810).
export const clientLogFrameSchema = z.strictObject({
  type: z.literal("client_log"),
  app: clientLogAppSchema,
  entries: z.array(clientLogEntrySchema).min(1).max(MAX_CLIENT_LOG_BATCH),
});
// A full device asks for the log, newest first, a page at a time (rule 812). The answer is one `client_log_page` or a `journal_result` that refuses it.
export const clientLogListFrameSchema = z.strictObject({
  type: z.literal("client_log_list"),
  opId: z.string().regex(ID),
  // The number of the oldest entry the device already has: the page holds the entries before it.
  before: z.int().min(1).exactOptional(),
  // The earliest time it wants: entries kept before it are left out of the page, and `more` says none older remain.
  since: z.int().min(0).exactOptional(),
  limit: z.int().min(1).max(MAX_CLIENT_LOG_PAGE).exactOptional(),
});
// A page of the log (rule 812): the answer to a `client_log_list`, newest first, none twice.
export const clientLogPageFrameSchema = z
  .strictObject({
    type: z.literal("client_log_page"),
    opId: z.string().regex(ID),
    entries: z.array(clientLogRecordSchema).max(MAX_CLIENT_LOG_PAGE),
    more: z.boolean(),
  })
  .refine((page) => page.entries.every((entry, index) => index === 0 || entry.seq < (page.entries[index - 1]?.seq ?? 0)), {
    message: "entries newest first, none twice",
  });

export type ClientLogEntry = z.infer<typeof clientLogEntrySchema>;
export type ClientLogApp = z.infer<typeof clientLogAppSchema>;
export type ClientLogRecord = z.infer<typeof clientLogRecordSchema>;
export type ClientLogFrame = z.infer<typeof clientLogFrameSchema>;
export type ClientLogListFrame = z.infer<typeof clientLogListFrameSchema>;
export type ClientLogPageFrame = z.infer<typeof clientLogPageFrameSchema>;

/** The frames of the log, by who sends them. */
export const CLIENT_LOG_CLIENT_TYPES = ["client_log", "client_log_list"] as const;
export const CLIENT_LOG_SERVER_TYPES = ["client_log_page"] as const;
