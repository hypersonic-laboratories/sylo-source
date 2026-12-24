// Reads and writes the frames between your Sylo and its browser box (docs/specs/browser-box/v1.md). Calls, cancels and results keep the
// client protocol's host frames, so the engine that calls a device host calls the box too; the first two frames are the box's own.
import * as z from "zod";
import {
  hostCallFrameSchema,
  hostCancelFrameSchema,
  ID_PATTERN,
  MAX_FRAME_BYTES,
  MAX_RESULT_TEXT,
  pingFrameSchema,
  pongFrameSchema,
} from "../client/frames.ts";
import { parseStrictJson, utf8Length } from "../json.ts";

export const BOX_MAJOR = 1;
/**
 * The highest minor of the browser-box spec this module speaks: 51, a file written whole over one with a hidden key in it, which the box puts
 * back (rule 164, change `keys-kept-in-a-whole-write`), after 50's edit of a file the box makes itself (`computer_put` with `before` and `after`, rule 212, change
 * `edit-in-the-box`), after 49's press held down for some seconds (`click_at` with `hold`, rule 184, change
 * `press-and-hold`), after 48's window that went with a Chrome that went away by itself said to (change `chrome-went-away`), after 46's hands on a
 * page's own widgets (change `hard-widgets`; 47 is another branch's), after 45's Chrome started once with a start's logins and its sandbox checked by the box before
 * their cookies go in (rules 47 and 59, change `logins-before-chrome`), after 44's eyes and hands (change `eyes-and-hands`), after 43's file put onto the computer as a stream of parts up to 10 MiB (rules 204 to 207,
 * change `bigger-files-in`), after 42's reading all of a page and acting on it as a person's hands do (rules 199 to 203, change `whole-page-and-hands`), after 41's argument `apex` of `open_signin_link` (rule 190, change `site-of-a-shared-host`), after 40's argument `code` of `type` and `press` (change `typed-one-time-code`), after 39's op `extract` (rule 198), after 38's rich layout of an observation (rule 197), after 37's sign-in step that asks for the account's email or username alone said on
 * its fill offer and asked for with `step` (rules 78 to 81), after 36's view streamed from its own window's tab and held per window (change
 * `window-views`), after 35's computer's runs jailed: offline, to one folder, or with folders hidden (rule 161), after 34's run's answer naming what the box received while it ran (rule 161), after 33's jobs that go on after a call on the computer (rules 195 and 196), after 32's the emailed sign-in link opened in the task's tab (rule 190), after 31's keeping a value a page shows in the box, unseen (rules 191 to 193), after 30's restore's failures of the box's own told from a backup that can't come back
 * (rule 177), after 29's fields their device fills named on the page's look (rule 35), after 28's
 * task's line one line for each window (rule 17), after 27's person's own Chrome running the
 * views' line beside the task's (rule 17), after
 * 26's looking at the page and pointing at it (rules 183 to 185), after 25's view
 * opened for a browser's session key under its web grant (rules 146 and 147), after 24's observation of the page's top frame alone (rule 34), after 23's
 * window's page at near full size (rules 181 and 182), after 22's home
 * folder kept between starts (rules 171 to 180), 21's computer's ops in a line of their own (rules 160 to 166), 20's views' line beside the
 * task's (rule 17), 19's bringing a view's window to the front, 18's window still and 12's token recogniser (13 to 17 added no op).
 */
export const BOX_MINOR = 51;
/** The first minor whose observations may carry the `filled` state (rule 69): a box writes it only on a connection of this minor or later. */
export const FILLED_MINOR = 2;
/** The first minor whose observations may carry `fills-username`, `fills-password` and `fills-code` (rule 35): the fields their device fills in. */
export const FILLS_MINOR = 29;
/** The exact texts of a keepalive (rule 15). */
export const BOX_PING_WIRE = '{"v":1,"type":"ping"}';
export const BOX_PONG_WIRE = '{"v":1,"type":"pong"}';

/** Why a side refuses a frame, in the order it checks (rule 14). */
export const boxFrameCodes = [
  "frame_too_large",
  "malformed",
  "unsupported_version",
  "unknown_frame",
  "hello_required",
  "hello_repeated",
  "invalid_frame",
] as const;
export type BoxFrameCode = (typeof boxFrameCodes)[number];

/** Who sends a frame, or receives one: the box or your Sylo. */
export type BoxSide = "box" | "sylo";
/** A connection waiting for the other side's first frame, or open once that was taken (rule 13). */
export type BoxPhase = "hello" | "open";

const BROKER_NAME = /^[A-Za-z0-9._/+-]{1,64}$/;
const START = /^[A-Za-z0-9_-]{22}$/;
const VALUE_TOKEN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
/** The most ops the box's `hello` lists: the browser-box spec's own limit (its `ops` row), not the device host's, and tested against the box's op table. */
export const MAX_BOX_OPS = 64;

const id = z.string().max(64).regex(ID_PATTERN);
const valueToken = (max: number) => z.string().max(max).regex(VALUE_TOKEN);

export const boxHelloFrameSchema = z.strictObject({
  type: z.literal("hello"),
  minor: z.int().min(0),
  start: z.string().regex(START),
  broker: z.string().regex(BROKER_NAME),
  ops: z
    .array(valueToken(32))
    .min(1)
    .max(MAX_BOX_OPS)
    .refine((ops) => new Set(ops).size === ops.length, "no op repeated"),
});
export const boxWelcomeFrameSchema = z.strictObject({ type: z.literal("welcome"), minor: z.int().min(0) });
// The client protocol's `host_result` without `grant`: the box grants nothing (rule 2).
export const boxResultFrameSchema = z
  .strictObject({
    type: z.literal("host_result"),
    callId: id,
    outcome: z.enum(["done", "refused", "failed", "cancelled"]),
    text: z
      .string()
      .min(1)
      .refine((text) => text.isWellFormed() && [...text].length <= MAX_RESULT_TEXT, "well-formed, at most 20000 code points")
      .exactOptional(),
    code: valueToken(48).exactOptional(),
    detail: valueToken(32).exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome === "done") === (result.text !== undefined) &&
      (result.outcome === "refused" || result.outcome === "failed") === (result.code !== undefined) &&
      (result.detail === undefined || result.code !== undefined),
    { message: "the members don't match the outcome" },
  );

export const fromBoxFrameSchema = z.discriminatedUnion("type", [boxHelloFrameSchema, boxResultFrameSchema, pingFrameSchema, pongFrameSchema]);
export const fromSyloFrameSchema = z.discriminatedUnion("type", [
  boxWelcomeFrameSchema,
  hostCallFrameSchema,
  hostCancelFrameSchema,
  pingFrameSchema,
  pongFrameSchema,
]);

export type BoxHelloFrame = z.infer<typeof boxHelloFrameSchema>;
export type BoxWelcomeFrame = z.infer<typeof boxWelcomeFrameSchema>;
export type BoxResultFrame = z.infer<typeof boxResultFrameSchema>;
/** A frame the box sends your Sylo. */
export type FromBoxFrame = z.infer<typeof fromBoxFrameSchema>;
/** A frame your Sylo sends the box. */
export type FromSyloFrame = z.infer<typeof fromSyloFrameSchema>;

/** A WebSocket message as a runtime hands it over: text, or binary data, which is never a frame. */
export type BoxWireMessage = string | ArrayBuffer | ArrayBufferView;
export type BoxDecoded<Frame> = { readonly ok: true; readonly frame: Frame } | { readonly ok: false; readonly code: BoxFrameCode };
/** What a side does with a frame: the frame and the phase it leaves the connection in, or a refusal and whether to close. */
export type BoxReceived<Frame> =
  | { readonly ok: true; readonly phase: BoxPhase; readonly frame: Frame }
  | { readonly ok: false; readonly code: BoxFrameCode; readonly close: boolean };

/** Thrown when encoding a frame the other side would refuse: a bug in the sender, never something to send anyway. */
export class BoxFrameError extends Error {
  readonly code: BoxFrameCode;

  constructor(code: BoxFrameCode) {
    super(`frame refused: ${code}`);
    this.name = "BoxFrameError";
    this.code = code;
  }
}

type Table<Frame> = ReadonlyMap<string, z.ZodType<Frame>>;

// Maps, not objects: the type comes from the wire, and a plain object would answer `toString` or `__proto__`.
const fromBoxTable: Table<FromBoxFrame> = new Map<string, z.ZodType<FromBoxFrame>>([
  ["hello", boxHelloFrameSchema],
  ["host_result", boxResultFrameSchema],
  ["ping", pingFrameSchema],
  ["pong", pongFrameSchema],
]);
const fromSyloTable: Table<FromSyloFrame> = new Map<string, z.ZodType<FromSyloFrame>>([
  ["welcome", boxWelcomeFrameSchema],
  ["host_call", hostCallFrameSchema],
  ["host_cancel", hostCancelFrameSchema],
  ["ping", pingFrameSchema],
  ["pong", pongFrameSchema],
]);

/** Every frame type the box sends, and every one your Sylo sends. */
export const fromBoxFrameTypes: readonly string[] = [...fromBoxTable.keys()];
export const fromSyloFrameTypes: readonly string[] = [...fromSyloTable.keys()];

/** Decodes a frame the box sent, without the connection's phase (rule 14 without step 5). */
export function decodeFromBox(message: BoxWireMessage): BoxDecoded<FromBoxFrame> {
  return decode(message, fromBoxTable);
}

/** Decodes a frame your Sylo sent, without the connection's phase (rule 14 without step 5). */
export function decodeFromSylo(message: BoxWireMessage): BoxDecoded<FromSyloFrame> {
  return decode(message, fromSyloTable);
}

/** The wire text of a frame from the box. Throws `BoxFrameError` for one your Sylo would refuse. */
export function encodeFromBox(frame: FromBoxFrame): string {
  return encode(frame, fromBoxTable);
}

/** The wire text of a frame from your Sylo. Throws `BoxFrameError` for one the box would refuse. */
export function encodeFromSylo(frame: FromSyloFrame): string {
  return encode(frame, fromSyloTable);
}

/**
 * `side` taking a frame from the other side in `phase` (rules 13 and 14). Until the connection is open, each side takes only the other's first
 * frame and keepalives, and any refusal closes it; once it is open, a second first frame is `hello_repeated` and a refused frame is dropped.
 */
export function receiveBoxFrame(side: "sylo", phase: BoxPhase, message: BoxWireMessage): BoxReceived<FromBoxFrame>;
export function receiveBoxFrame(side: "box", phase: BoxPhase, message: BoxWireMessage): BoxReceived<FromSyloFrame>;
export function receiveBoxFrame(side: BoxSide, phase: BoxPhase, message: BoxWireMessage): BoxReceived<FromBoxFrame | FromSyloFrame>;
export function receiveBoxFrame(side: BoxSide, phase: BoxPhase, message: BoxWireMessage): BoxReceived<FromBoxFrame | FromSyloFrame> {
  const table: Table<FromBoxFrame | FromSyloFrame> = side === "sylo" ? fromBoxTable : fromSyloTable;
  const first = side === "sylo" ? "hello" : "welcome";
  const envelope = readEnvelope(message, table);
  if (!envelope.ok) {
    return { ...envelope, close: phase !== "open" || envelope.code === "unsupported_version" };
  }
  const phaseCode = phaseRefusal(phase, envelope.type, first);
  const decoded = phaseCode === undefined ? readMembers(envelope) : ({ ok: false, code: phaseCode } as const);
  if (!decoded.ok) {
    return { ...decoded, close: phase !== "open" };
  }
  return { ok: true, phase: decoded.frame.type === first ? "open" : phase, frame: decoded.frame };
}

function phaseRefusal(phase: BoxPhase, type: string, first: string): BoxFrameCode | undefined {
  const keepalive = type === "ping" || type === "pong";
  if (phase === "hello") {
    return type === first || keepalive ? undefined : "hello_required";
  }
  return type === first ? "hello_repeated" : undefined;
}

interface Envelope<Frame> {
  readonly ok: true;
  readonly type: string;
  readonly members: Readonly<Record<string, unknown>>;
  readonly schema: z.ZodType<Frame>;
}

function decode<Frame>(message: BoxWireMessage, table: Table<Frame>): BoxDecoded<Frame> {
  const envelope = readEnvelope(message, table);
  return envelope.ok ? readMembers(envelope) : envelope;
}

function readEnvelope<Frame>(message: BoxWireMessage, table: Table<Frame>): Envelope<Frame> | { readonly ok: false; readonly code: BoxFrameCode } {
  if (typeof message !== "string") {
    return { ok: false, code: message.byteLength > MAX_FRAME_BYTES ? "frame_too_large" : "malformed" };
  }
  if (message.length > MAX_FRAME_BYTES || (message.length * 3 > MAX_FRAME_BYTES && utf8Length(message) > MAX_FRAME_BYTES)) {
    return { ok: false, code: "frame_too_large" };
  }
  const json = parseStrictJson(message);
  if (!json.ok || !isRecord(json.value)) {
    return { ok: false, code: "malformed" };
  }
  const { v, ...members } = json.value;
  if (v !== BOX_MAJOR) {
    return { ok: false, code: "unsupported_version" };
  }
  const type = members.type;
  const schema = typeof type === "string" ? table.get(type) : undefined;
  if (typeof type !== "string" || schema === undefined) {
    return { ok: false, code: "unknown_frame" };
  }
  return { ok: true, type, members, schema };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readMembers<Frame>(envelope: Envelope<Frame>): BoxDecoded<Frame> {
  const parsed = envelope.schema.safeParse(envelope.members);
  return parsed.success ? { ok: true, frame: parsed.data } : { ok: false, code: "invalid_frame" };
}

function encode<Frame extends { readonly type: string }>(frame: Frame, table: Table<Frame>): string {
  const parsed = table.get(frame.type)?.safeParse(frame);
  if (parsed === undefined) {
    throw new BoxFrameError("unknown_frame");
  }
  if (!parsed.success) {
    throw new BoxFrameError("invalid_frame");
  }
  const text = JSON.stringify({ v: BOX_MAJOR, ...parsed.data });
  if (utf8Length(text) > MAX_FRAME_BYTES) {
    throw new BoxFrameError("frame_too_large");
  }
  return text;
}
