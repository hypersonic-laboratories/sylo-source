// Error events as they leave for our error tracker, in two layers. An SDK is handed a stand-in for each error that keeps its class name and its
// stack's frames, and the same for its causes, but no message or property (`contentFreeError`). The event the SDK builds is then copied field by
// field from an allowlist (`contentFreeEvent`), so whatever an SDK, a runtime or an integration adds that isn't on it never leaves.
import { type FieldValue, isCode, isFieldName, isFieldValue } from "./fields.ts";
import type { StackFrame } from "./stack.ts";

/** Sentry's severity levels. */
export const LEVELS = ["fatal", "error", "warning", "log", "info", "debug"] as const;
export type Level = (typeof LEVELS)[number];

export interface ContentFreeMechanism {
  type: string;
  handled?: boolean;
  synthetic?: boolean;
}

export interface ContentFreeException {
  /** The error's class name, never its message. */
  type: string;
  /** Only `REPORTED_FROM_TEXT`, over a report site's frames: never an error's message. */
  value?: string;
  mechanism?: ContentFreeMechanism;
  stacktrace?: { frames: StackFrame[] };
}

/** A bundle the frames ran in, named by the debug id its source map was uploaded under, so the error tracker finds that map. */
export interface ContentFreeDebugImage {
  type: "sourcemap";
  code_file: string;
  debug_id: string;
}

/** An error event with only the fields that can't hold content: ids, codes, the stack's frames, the bundles they ran in and the release. */
export interface ContentFreeEvent {
  event_id?: string;
  timestamp?: number;
  level?: Level;
  platform?: string;
  release?: string;
  environment?: string;
  sdk?: { name?: string; version?: string };
  tags?: { [name: string]: FieldValue };
  contexts?: { runtime?: { name?: string; version?: string } };
  exception?: { values: ContentFreeException[] };
  debug_meta?: { images: ContentFreeDebugImage[] };
}

export interface ScrubOptions {
  /** The tags an event may keep, by name; each keeps a number, a flag or a code. */
  readonly tags: readonly string[];
}

/**
 * The class name a report site's frames come under, when the error reported gives none of its own (`contentFreeError`), and the one
 * exception value an event keeps, our words over them, so the error tracker shows plainly whose frames they are.
 */
export const REPORTED_FROM = "ReportedFrom";
export const REPORTED_FROM_TEXT = "Where this error was reported: it came with no frames of its own, so these are the reporting code's.";

/** How many causes a stand-in keeps, as many as the SDKs' linked-errors integration reads. */
const MAX_CAUSES = 5;
const MAX_EXCEPTIONS = MAX_CAUSES + 1;
const MAX_FRAMES = 50;
/** One bundle per frame at most. */
const MAX_DEBUG_IMAGES = MAX_FRAMES;
const EVENT_ID = /^[0-9a-f]{32}$/;
const DEBUG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A class name as `error.name` holds one; anything else could be text, so it becomes "Error". */
const ERROR_NAME = /^[A-Za-z_$][\w$]{0,99}$/;
/** What a stack's header may name in place of the error's current name: a class name, and Node's code after it (`TypeError [ERR_X]`). */
const HEADER_NAME = /^[A-Za-z_$][\w$]{0,99}(?: \[[A-Z][A-Z0-9_]{0,99}\])?$/;
/** A function as a stack names it: `Sylo.alarm`, `new Sylo`, `async Promise.all`, `Object.<anonymous>`, `#receive`. */
const FUNCTION = /^(?:(?:new|async) )?[\w$.<>#/-]{1,200}$/;
/** A file as a stack names it: a path or a URL, without spaces or a query. */
const FILE = /^[\w$.:/\\@~+%=<>-]{1,500}$/;
const FRAME_LINE = /^\s+at /;
/**
 * A frame as JavaScriptCore (Safari) and SpiderMonkey (Firefox) write one, `function@file:line:column`, the function empty when it has no
 * name and `global code` at the top. A function never holds a colon, so no V8 header (`Error: …`) reads as one.
 */
const AT_SIGN_FRAME = /^[^@:\n]{0,200}@\S{1,500}:\d+:\d+$/;
/** The line Safari writes for a native function's frame, which has no file. */
const NATIVE_FRAME = "[native code]";

/**
 * The fields of `event` that can't hold content, copied into a fresh object: everything else is dropped, messages, exception values, request
 * data, breadcrumbs, extra data, user data and contexts besides the runtime's included.
 */
export function contentFreeEvent(event: unknown, options: ScrubOptions): ContentFreeEvent {
  const eventId = own(event, "event_id");
  const timestamp = own(event, "timestamp");
  const level = own(event, "level");
  const platform = own(event, "platform");
  const release = own(event, "release");
  const environment = own(event, "environment");
  const sdk = nameAndVersion(own(event, "sdk"));
  const runtime = nameAndVersion(own(own(event, "contexts"), "runtime"));
  const tags = contentFreeTags(own(event, "tags"), options.tags);
  const exceptions = list(own(own(event, "exception"), "values"))
    .slice(-MAX_EXCEPTIONS)
    .map(contentFreeException);
  const images = list(own(own(event, "debug_meta"), "images"))
    .slice(0, MAX_DEBUG_IMAGES)
    .flatMap(contentFreeDebugImage);
  return {
    ...(typeof eventId === "string" && EVENT_ID.test(eventId) ? { event_id: eventId } : {}),
    ...(typeof timestamp === "number" && Number.isFinite(timestamp) ? { timestamp } : {}),
    ...(isLevel(level) ? { level } : {}),
    ...(isCode(platform) ? { platform } : {}),
    ...(isCode(release) ? { release } : {}),
    ...(isCode(environment) ? { environment } : {}),
    ...(sdk === undefined ? {} : { sdk }),
    ...(tags === undefined ? {} : { tags }),
    ...(runtime === undefined ? {} : { contexts: { runtime } }),
    ...(exceptions.length === 0 ? {} : { exception: { values: exceptions } }),
    ...(images.length === 0 ? {} : { debug_meta: { images } }),
  };
}

/**
 * A stand-in for `error` to hand an SDK in its place: an Error with the same class name, no message, the original's stack frames, and a stand-in
 * for each cause. A message, and any property an error carries, can quote what a person wrote or read; the frames can't, once the stack's first
 * line, which repeats the message, is cut off.
 *
 * When `error` gives no frames (a value that isn't an Error, an error native code made, a stack whose header can't be cut safely), the frames
 * of `reportedFrom`, an Error made where it was reported, come instead: as the chain's last cause, named `REPORTED_FROM`, never as the error's.
 * The error tracker shows that cause first, under its own name and `REPORTED_FROM_TEXT`, and the error itself with no frames.
 */
export function contentFreeError(error: unknown, reportedFrom?: Error): Error {
  const site = reportedFrom === undefined || (error instanceof Error && frameLines(error) !== undefined) ? undefined : reportSite(reportedFrom);
  // The site takes the last place the linked-errors integration reads, so it's never the one left out.
  return standIn(error, 0, site === undefined ? MAX_CAUSES : MAX_CAUSES - 1, site);
}

/** The error's own `code` when it is a code (`network`, `ECONNRESET`, `40001`), for a tag. */
export function errorCode(error: unknown): string | undefined {
  const code = error instanceof Error ? own(error, "code") : undefined;
  return isCode(code) ? code : undefined;
}

function standIn(error: unknown, depth: number, maxCauses: number, last: Error | undefined): Error {
  const cause = error instanceof Error && error.cause !== undefined && depth < maxCauses ? standIn(error.cause, depth + 1, maxCauses, last) : last;
  const copy = cause === undefined ? new Error() : new Error(undefined, { cause });
  copy.name = className(error);
  const frames = error instanceof Error ? frameLines(error) : undefined;
  copy.stack = frames === undefined ? copy.name : `${copy.name}\n${frames}`;
  return copy;
}

/** The report site's stand-in: our words and the frames of `reportedFrom`, cut as an error's are; none when it gives no frames either. */
function reportSite(reportedFrom: Error): Error | undefined {
  const frames = frameLines(reportedFrom);
  if (frames === undefined) {
    return undefined;
  }
  const site = new Error(REPORTED_FROM_TEXT);
  site.name = REPORTED_FROM;
  site.stack = `${REPORTED_FROM}: ${REPORTED_FROM_TEXT}\n${frames}`;
  return site;
}

function className(error: unknown): string {
  if (!(error instanceof Error)) {
    return "NonError";
  }
  const { name } = error;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "Error";
}

/**
 * The stack's frame lines, after the header V8 and Hermes write first: `name: message`, which can run over several lines and so forge frames.
 * A stack whose header doesn't end in the error's current message can't be cut safely, so it gives no frames, unless it is one Safari or
 * Firefox wrote, which has no header to cut (`atSignFrames`).
 */
function frameLines(error: Error): string | undefined {
  const { stack, name, message } = error;
  if (typeof stack !== "string" || typeof message !== "string") {
    return undefined;
  }
  const header = headerLength(stack, name, message);
  if (header === undefined) {
    return atSignFrames(stack, message);
  }
  const frames = stack
    .slice(header + 1)
    .split("\n")
    .filter((line) => FRAME_LINE.test(line));
  return frames.length === 0 ? undefined : frames.join("\n");
}

/**
 * The frames of a stack as Safari and Firefox write it, with no header at all: every line a frame (`function@file:line:column`, or Safari's
 * native one), and no line of the message in it, so nothing a person wrote is taken for a frame. Any other stack gives none.
 */
function atSignFrames(stack: string, message: string): string | undefined {
  const lines = stack.split("\n").filter((line) => line !== "" && line !== NATIVE_FRAME);
  const frames = lines.length > 0 && lines.every((line) => AT_SIGN_FRAME.test(line));
  return frames && (message === "" || !stack.includes(message)) ? lines.join("\n") : undefined;
}

/**
 * The length of the stack's header: the error's current name and message as the runtime writes them, or else the current message after another
 * class name. The second is a stack formatted before the name changed (a subclass naming itself after the stack was read, a stack copied from
 * another error, a name that isn't a string), Node's `TypeError [ERR_X]: message`, or source-map-support's `Error: ` for an empty message.
 * Either cut is exact, as a class name holds no line break.
 */
function headerLength(stack: string, name: unknown, message: string): number | undefined {
  const exact = typeof name === "string" ? v8Header(name, message) : undefined;
  if (exact !== undefined && stack.startsWith(`${exact}\n`)) {
    return exact.length;
  }
  const label = stack.slice(0, Math.max(stack.search(/: |\n/), 0));
  if (!HEADER_NAME.test(label)) {
    return undefined;
  }
  if (stack.startsWith(`${label}: ${message}\n`)) {
    return label.length + 2 + message.length;
  }
  return message === "" && stack.startsWith(`${label}\n`) ? label.length : undefined;
}

function v8Header(name: string, message: string): string {
  if (name === "") {
    return message;
  }
  return message === "" ? name : `${name}: ${message}`;
}

/** A report site keeps our words, compared whole, and no mechanism: the tracker shows a missing `handled` as "handled: no". */
function contentFreeException(value: unknown): ContentFreeException {
  const type = own(value, "type");
  const isSite = type === REPORTED_FROM;
  const mechanism = isSite ? undefined : contentFreeMechanism(own(value, "mechanism"));
  const frames = list(own(own(value, "stacktrace"), "frames"))
    .slice(-MAX_FRAMES)
    .map(contentFreeFrame);
  return {
    type: typeof type === "string" && ERROR_NAME.test(type) ? type : "Error",
    ...(isSite && own(value, "value") === REPORTED_FROM_TEXT ? { value: REPORTED_FROM_TEXT } : {}),
    ...(mechanism === undefined ? {} : { mechanism }),
    ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
  };
}

function contentFreeMechanism(value: unknown): ContentFreeMechanism | undefined {
  if (value === undefined) {
    return undefined;
  }
  const type = own(value, "type");
  const handled = own(value, "handled");
  const synthetic = own(value, "synthetic");
  return {
    type: isCode(type) ? type : "generic",
    ...(typeof handled === "boolean" ? { handled } : {}),
    ...(typeof synthetic === "boolean" ? { synthetic } : {}),
  };
}

function contentFreeFrame(value: unknown): StackFrame {
  const fn = own(value, "function");
  const filename = own(value, "filename");
  const absPath = own(value, "abs_path");
  const lineno = own(value, "lineno");
  const colno = own(value, "colno");
  const inApp = own(value, "in_app");
  return {
    ...(typeof fn === "string" && FUNCTION.test(fn) ? { function: fn } : {}),
    ...(typeof filename === "string" && FILE.test(filename) ? { filename } : {}),
    ...(typeof absPath === "string" && FILE.test(absPath) ? { abs_path: absPath } : {}),
    ...(isPosition(lineno) ? { lineno } : {}),
    ...(isPosition(colno) ? { colno } : {}),
    ...(typeof inApp === "boolean" ? { in_app: inApp } : {}),
  };
}

/** A source map's image as the SDKs list it: the bundle's file, as the frames name it, and its debug id. Other images are left out. */
function contentFreeDebugImage(value: unknown): ContentFreeDebugImage[] {
  const type = own(value, "type");
  const codeFile = own(value, "code_file");
  const debugId = own(value, "debug_id");
  const isImage = type === "sourcemap" && typeof codeFile === "string" && FILE.test(codeFile) && typeof debugId === "string" && DEBUG_ID.test(debugId);
  return isImage ? [{ type, code_file: codeFile, debug_id: debugId }] : [];
}

function contentFreeTags(value: unknown, allowed: readonly string[]): { [name: string]: FieldValue } | undefined {
  const tags: { [name: string]: FieldValue } = {};
  for (const name of allowed) {
    const tag = own(value, name);
    if (isFieldName(name) && isFieldValue(tag)) {
      tags[name] = tag;
    }
  }
  return Object.keys(tags).length === 0 ? undefined : tags;
}

function nameAndVersion(value: unknown): { name?: string; version?: string } | undefined {
  const name = own(value, "name");
  const version = own(value, "version");
  const kept = { ...(isCode(name) ? { name } : {}), ...(isCode(version) ? { version } : {}) };
  return Object.keys(kept).length === 0 ? undefined : kept;
}

function isLevel(value: unknown): value is Level {
  return LEVELS.some((level) => level === value);
}

function isPosition(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Own properties only, so nothing comes from a prototype or runs a getter's code that a class defines.
function own(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
