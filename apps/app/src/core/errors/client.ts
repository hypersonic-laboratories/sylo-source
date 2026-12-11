// The app's error sender, in place of an SDK: it builds one content-free event (`./event.ts`), scrubs it by the allowlist as the SDK's
// `beforeSend` did (`./options.ts`, `beforeSend`), and posts one envelope (`./sender.ts`). It also reports what nothing caught, as the SDK's
// global handlers did; a send that fails is nobody's problem and never becomes the error the person sees.

import type { ContentFreeEvent } from "@sylo/diagnostics/error-event";
import { Platform } from "react-native";
import { eventOf } from "./event.ts";
import { beforeSend, type ReportingConfig } from "./options.ts";
import { sendEnvelope } from "./sender.ts";

/** What a global handler names the place an uncaught error came from, among the sites `reportError` reports under. */
const UNCAUGHT_SITE = "app.unhandled";

let config: ReportingConfig | undefined;
let installed = false;

/** Starts error reporting: the settings every event carries, and the handlers for what the app itself never saw. */
export function init(options: ReportingConfig): void {
  config = options;
  if (!installed) {
    installed = true;
    installHandlers();
  }
}

/** Sends an error with these tags: one scrubbed event, one envelope. `fatal` marks what crashed the app, as its global handler saw it. */
export function captureException(error: unknown, hint: { tags: Record<string, string | number>; fatal?: boolean }): void {
  if (config === undefined) {
    return;
  }
  try {
    const event = eventOf(error, { tags: hint.tags, release: config.release, environment: config.environment, fatal: hint.fatal === true });
    sendEnvelope(config.dsn, beforeSend(event) as ContentFreeEvent);
  } catch {
    // a report that fails changes nothing for the person: the same rule the SDK kept
  }
}

function installHandlers(): void {
  const errors = Reflect.get(globalThis, "ErrorUtils") as ErrorUtils | undefined;
  if (errors?.getGlobalHandler !== undefined && errors.setGlobalHandler !== undefined) {
    const previous = errors.getGlobalHandler();
    errors.setGlobalHandler((error, isFatal) => {
      captureException(error, { tags: uncaughtTags(), fatal: isFatal === true });
      previous?.(error, isFatal);
    });
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("error", (event) => captureException(event.error ?? new Error(event.message), { tags: uncaughtTags() }));
    window.addEventListener("unhandledrejection", (event) => captureException(event.reason, { tags: uncaughtTags() }));
  }
}

function uncaughtTags(): Record<string, string> {
  return { component: "app", site: UNCAUGHT_SITE, platform: Platform.OS };
}

/** React Native's own handler slot, which the SDK replaced in front of this too. */
interface ErrorUtils {
  getGlobalHandler?: () => ((error: unknown, isFatal?: boolean) => void) | undefined;
  setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
}
