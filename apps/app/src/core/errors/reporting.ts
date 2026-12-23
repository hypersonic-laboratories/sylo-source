import { contentFreeError, errorCode } from "@sylo/diagnostics/error-event";
import { Platform } from "react-native";
import { appLog } from "../diagnostics/app-log.ts";
import { messageOf } from "../diagnostics/detail.ts";
import type { PinState } from "../server/install-pin.ts";
import * as Client from "./client.ts";
import { componentFrames, componentStackError, topComponents } from "./component-stack.ts";
import { type ErrorSite, type ReportingState, reportingConfig, reportingState } from "./options.ts";

let state: ReportingState = "off";
// Events caught while the start waits to learn whether the install is pinned to a person's server: sent once it starts, dropped if pinned.
let held: (() => void)[] | undefined;
const HELD_MOST = 20;

/** Whether events go out from this launch: on, off with no DSN, or refused with one that isn't our GlitchTip's. */
export function reportingNow(): ReportingState {
  return state;
}

/**
 * Starts error reporting once, before the app renders, when the build names our GlitchTip. An install pinned to a person's server sends no
 * event (`pinned`): what it catches stays in the app's own log, which the person may attach to a report that goes to their server.
 */
export function startErrorReporting(
  dsn: string | undefined,
  env: string | undefined,
  release: string | undefined,
  { pinned = false }: { readonly pinned?: boolean } = {},
): ReportingState {
  state = pinned ? "off" : reportingState(dsn, env);
  if (state === "on" && dsn !== undefined) {
    Client.init(reportingConfig({ dsn, env, release }));
  }
  const waiting = held;
  held = undefined;
  if (state === "on") {
    for (const send of waiting ?? []) {
      send();
    }
  }
  return state;
}

/**
 * Starts error reporting for the install's pin (core/boot.ts): at once where the build offers no server, or where the pin is known already (the
 * desktop window reads it at once), so an install with no pin starts in the same turn as ever; otherwise held until the pin is read. An install
 * pinned to a person's server sends no event, and neither does one whose pin can't be read.
 */
export function startForPin(pins: Pick<PinState, "offered" | "now">, dsn: string | undefined, env: string | undefined, release: string | undefined): void {
  if (!pins.offered) {
    startErrorReporting(dsn, env, release);
    return;
  }
  const now = pins.now();
  if (now.known) {
    startErrorReporting(dsn, env, release, { pinned: now.pin !== undefined });
    return;
  }
  holdErrorReporting();
  now.reading.then(
    (pin) => startErrorReporting(dsn, env, release, { pinned: pin !== undefined }),
    () => startErrorReporting(dsn, env, release, { pinned: true }),
  );
}

/**
 * Holds every event from now until `startErrorReporting` says where they go: for a build that reads a pin at its start, which decides whether
 * this install reports at all. At most the first few are held; the app's own log keeps each one either way.
 */
export function holdErrorReporting(): void {
  held = [];
}

/** No event goes from here on in this run: the person pointed the install at a server of their own. */
export function stopErrorReporting(): void {
  state = "off";
  held = undefined;
}

/** What an event says besides the error's own code: a failed request's HTTP status, or the type a frame the app couldn't read named. */
export interface ErrorDetails {
  readonly httpStatus?: number;
  readonly frameType?: string;
  /**
   * React's component stack for a render error (`errorInfo.componentStack`): which components it was thrown through. Only names and positions are kept
   * (./component-stack.ts), at most 30 lines and 4 KB; it goes to the app's log as the first few names and to the error tracker as a cause of the error.
   */
  readonly componentStack?: string | null | undefined;
}

/**
 * Reports an error the app caught: a stand-in with its class name and stack frames, never its message. The app's own log says so, with the
 * site and the code, whether or not this build sends events.
 */
export function reportError(error: unknown, site: ErrorSite, details: ErrorDetails = {}): void {
  const code = errorCode(error);
  // the error's words go to the app's log only while "Include error text" is on, masked there; the error report below never carries them
  appLog.record(
    "error.reported",
    {
      site,
      code,
      http_status: details.httpStatus,
      frame_type: details.frameType,
      components: topComponents(details.componentStack),
      component_frames: componentFrames(details.componentStack).length || undefined,
      sent: state === "on",
    },
    messageOf(error),
  );
  if (held !== undefined) {
    if (held.length < HELD_MOST) {
      const standIn = withComponentStack(contentFreeError(error, new Error()), details.componentStack);
      held.push(() => capture(standIn, site, code, details));
    }
    return;
  }
  if (state !== "on") {
    return;
  }
  // Made here, so an error with no frames of its own is shown with where it was reported from.
  capture(withComponentStack(contentFreeError(error, new Error()), details.componentStack), site, code, details);
}

function capture(standIn: Error, site: ErrorSite, code: string | undefined, details: ErrorDetails): void {
  Client.captureException(standIn, {
    tags: {
      component: "app",
      site,
      platform: Platform.OS,
      ...(code === undefined ? {} : { error_code: code }),
      ...(details.httpStatus === undefined ? {} : { http_status: details.httpStatus }),
      ...(details.frameType === undefined ? {} : { frame_type: details.frameType }),
    },
  });
}

/** The stand-in with the component stack as its first cause (the rest of its causes behind that), so the tracker shows which components the error went through. */
function withComponentStack(standIn: Error, componentStack: string | null | undefined): Error {
  const stack = componentStackError(componentStack);
  if (stack === undefined) {
    return standIn;
  }
  stack.cause = standIn.cause;
  standIn.cause = stack;
  return standIn;
}

/** Something the desktop app's native side recorded, which the page reports for it: never more than where and what kind. */
export interface NativeEvent {
  readonly site: Extract<ErrorSite, `desktop.${string}`>;
  /** A fixed code: a panic's category (`hands`, `dependency`…), `desktop.unclean_exit`, or an update's (`update.download_failed`…). */
  readonly code: string;
  /** The computer's system, as the event's platform. */
  readonly system: string;
  /** Where a panic happened, as its record keeps it (`src/hands/exec.rs`, 412). */
  readonly at?: { readonly file: string; readonly line: number };
}

const NATIVE_NAME: Readonly<Record<NativeEvent["site"], string>> = {
  "desktop.panic": "NativePanic",
  "desktop.unclean_exit": "UncleanExit",
  "desktop.update": "UpdateFailed",
};

/**
 * Reports what the desktop app's native side recorded, tagged `component: desktop-native`: a stand-in error named for what happened, with the
 * place a panic happened as its one frame, and nothing else. The app's own log says so, as for any error.
 */
export function reportNative(event: NativeEvent): void {
  appLog.record("error.reported", { site: event.site, code: event.code, sent: state === "on" });
  if (state !== "on") {
    return;
  }
  const name = NATIVE_NAME[event.site];
  const error = new Error();
  error.name = name;
  error.stack = event.at === undefined ? name : `${name}\n    at ${event.code} (${event.at.file}:${event.at.line}:1)`;
  Client.captureException(contentFreeError(error, event.at === undefined ? new Error() : undefined), {
    tags: { component: "desktop-native", site: event.site, platform: event.system, error_code: event.code },
  });
}
