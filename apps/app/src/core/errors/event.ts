// The one event an error becomes, built here rather than by an SDK: the exception chain's class names and frames, the tags, the release, and
// the debug id of the bundle the frames ran in. Those are what the allowlist (`./options.ts`) keeps, so nothing else is made for it.
import { parseStack, type StackFrame } from "@sylo/diagnostics/stack";
import { Platform } from "react-native";
import { newId } from "../platform/random.ts";

export interface EventContext {
  readonly tags: Record<string, string | number>;
  readonly release: string | undefined;
  readonly environment: string | undefined;
  /** What nothing caught and killed the app: the tracker counts crashes and unhandled errors from `level` and the mechanism alone. */
  readonly fatal?: boolean;
}

/** The causes kept under the error, counted with it: as many as the SDKs' linked-errors integration reads. */
const MAX_EXCEPTIONS = 6;

/** A release build's frames all point at its bundle, under the name the uploaded source map carries (`scripts/sourcemaps.mts`). */
const BUNDLE: Readonly<Record<string, string>> = { android: "app:///index.android.bundle", ios: "app:///main.jsbundle" };

/** A class name as `error.name` holds one; anything else could be text, so it goes as "Error". */
const ERROR_NAME = /^[A-Za-z_$][\w$]{0,99}$/;

export function eventOf(error: unknown, context: EventContext): Record<string, unknown> {
  return {
    event_id: eventId(),
    timestamp: Date.now() / 1000,
    level: context.fatal === true ? "fatal" : "error",
    platform: "javascript",
    ...(context.release === undefined ? {} : { release: context.release }),
    ...(context.environment === undefined ? {} : { environment: context.environment }),
    sdk: { name: "sylo.app" },
    tags: context.tags,
    exception: { values: exceptionValues(error, context.fatal === true) },
    ...debugMeta(),
  };
}

/** The chain oldest cause first and the error reported last, as the SDKs order it, so a tracker shows the causes under it. */
function exceptionValues(error: unknown, fatal: boolean): Record<string, unknown>[] {
  const values: Record<string, unknown>[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && depth < MAX_EXCEPTIONS; depth += 1) {
    values.unshift(exceptionOf(current, depth, fatal));
    current = current instanceof Error ? current.cause : undefined;
  }
  return values;
}

function exceptionOf(error: unknown, depth: number, fatal: boolean): Record<string, unknown> {
  const frames = error instanceof Error ? framesOf(error.stack) : [];
  return {
    type: error instanceof Error && ERROR_NAME.test(error.name) ? error.name : "Error",
    mechanism: mechanismOf(depth, fatal),
    ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
  };
}

/** Only the error reported, not its causes, carries the `onerror`/unhandled mechanism the SDK put on a fatal one, so crash rate counts it. */
function mechanismOf(depth: number, fatal: boolean): { type: string; handled: boolean } {
  return fatal && depth === 0 ? { type: "onerror", handled: false } : { type: depth === 0 ? "generic" : "chained", handled: true };
}

function framesOf(stack: string | undefined): StackFrame[] {
  if (typeof stack !== "string") {
    return [];
  }
  const bundle = BUNDLE[Platform.OS];
  return parseStack(stack).map((frame) => frameOf(frame, bundle));
}

/**
 * A frame as the tracker's rewrite step leaves it: a phone's JavaScript frame points at the bundle (whatever path the runtime wrote), for the
 * source map's debug id to match, and Hermes writes a 0-based column for frames it has no debug info for.
 */
function frameOf(frame: StackFrame, bundle: string | undefined): StackFrame {
  if (bundle === undefined || frame.filename === undefined || frame.filename === "[native code]" || frame.filename === "native") {
    return frame;
  }
  const { abs_path: _absPath, ...kept } = frame;
  return frame.lineno === 1 && frame.colno !== undefined ? { ...kept, filename: bundle, colno: frame.colno + 1 } : { ...kept, filename: bundle };
}

/** The bundle's debug id, when the build injected one and it is the only bundle: the image that finds its source map. */
function debugMeta(): { debug_meta?: { images: { type: "sourcemap"; code_file: string; debug_id: string }[] } } {
  const bundle = BUNDLE[Platform.OS];
  const ids = Reflect.get(globalThis, "_sentryDebugIds") as Record<string, unknown> | undefined;
  const [key, ...rest] = ids === undefined ? [] : Object.keys(ids);
  const debugId = key === undefined || rest.length > 0 ? undefined : ids?.[key];
  return bundle === undefined || typeof debugId !== "string" ? {} : { debug_meta: { images: [{ type: "sourcemap", code_file: bundle, debug_id: debugId }] } };
}

/** A random event id: a v4 UUID's hex, 32 characters, from the app's secure random source. */
function eventId(): string {
  return newId().replaceAll("-", "").toLowerCase();
}
