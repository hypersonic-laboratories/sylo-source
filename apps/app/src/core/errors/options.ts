// Error events from the app go only to our own GlitchTip, content-free, as the edge's do: every event is copied field by field from an allowlist
// before it leaves, and the sender (`./client.ts`) carries nothing else: no breadcrumbs, sessions, tracing, replays, screenshots or native
// crash reporting. Native crashes are left out because the native SDKs send them without passing through the allowlist.
import { type ContentFreeEvent, contentFreeEvent } from "@sylo/diagnostics/error-event";

/** Production's GlitchTip, the one host its events may go to. */
export const PRODUCTION_GLITCHTIP_HOST = "errors.sylo.im";

/** Staging's GlitchTip on the address Railway generates; builds other than production may send there, as the edge's may. */
const GENERATED_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/;

/**
 * The tags an event may keep: which part of the app, where the error was caught, the platform, an error code, an HTTP status, and the type a
 * frame from your Sylo named when the app couldn't read it.
 */
export const TAGS = ["component", "site", "platform", "error_code", "http_status", "frame_type"] as const;

export type ReportingState = "on" | "off" | "refused";

/**
 * Where an error was caught: the render tree, an error nothing caught, a failed answer to one of the phone check's calls to Google, a phone
 * whose keys didn't move into its secure hardware, a device that couldn't be made or opened, a kept device set aside as it didn't open, a
 * device that couldn't add the scopes its account's bundle lacks, recovery words whose wrap wasn't saved, a name and look send that couldn't be made, a frame from your Sylo the app
 * couldn't read, a feature's listener that threw on what the chat heard, or in the desktop app's native side (`component: desktop-native`): a panic
 * it recorded, a run that ended without its clean exit, or an update that stopped short.
 */
export type ErrorSite =
  | "app.render"
  | "app.unhandled"
  | "auth.phone.site_key"
  | "auth.phone.send"
  | "auth.phone.confirm"
  | "device.move"
  | "device.open"
  | "device.aside"
  | "device.scopes"
  | "recovery.save"
  | "profile.send"
  | "attach.pick"
  | "chat.frame"
  | "chat.listener"
  | "chat.stalled"
  | "mepedia.article"
  | "desktop.panic"
  | "desktop.unclean_exit"
  | "desktop.update";

/** Which part of the app an event comes from: the page's own code, or the desktop app's native side, which the page reports for. */
export type Component = "app" | "desktop-native";

/** Whether events go out: off with no DSN, refused with one that isn't our GlitchTip's, so a mistyped setting can't send them elsewhere. */
export function reportingState(dsn: string | undefined, env: string | undefined): ReportingState {
  if (dsn === undefined || dsn === "") {
    return "off";
  }
  const url = URL.parse(dsn);
  if (url === null) {
    return "refused";
  }
  const isOurHost = url.hostname === PRODUCTION_GLITCHTIP_HOST || (env !== "production" && GENERATED_HOST.test(url.hostname));
  const isDsn = url.protocol === "https:" && url.port === "" && url.username !== "" && url.password === "" && /^\/\d+$/.test(url.pathname);
  return isOurHost && isDsn && url.search === "" && url.hash === "" ? "on" : "refused";
}

/**
 * The event that leaves: only the allowlisted fields, tagged as the app's. The SDK's own handlers, which catch what nothing else did, capture
 * with no tags, so the component is set here for every event: the page's, unless the event was reported for the desktop app's native side.
 */
export function scrubbed(event: unknown): ContentFreeEvent & { readonly type: undefined } {
  const kept = contentFreeEvent(event, { tags: TAGS });
  const component: Component = kept.tags?.component === "desktop-native" ? "desktop-native" : "app";
  return { ...kept, tags: { ...kept.tags, component }, type: undefined };
}

export interface ReportingSettings {
  readonly dsn: string;
  readonly env: string | undefined;
  readonly release: string | undefined;
}

/**
 * The release an event names, as the scrubber's field rule keeps one: a build may name itself `name@version` (the desktop app's page does), and `@` is no
 * code, so every such event left with no release. It goes as `name-version`, which is how the desktop app's own reports name theirs.
 */
export function reportedRelease(release: string | undefined): string | undefined {
  return release === undefined || release === "" ? undefined : release.replace("@", "-");
}

/** The settings every event carries: where it goes, and which environment and release it names. */
export function reportingConfig(settings: ReportingSettings): ReportingConfig {
  const release = reportedRelease(settings.release);
  return {
    dsn: settings.dsn,
    ...(settings.env === undefined ? {} : { environment: settings.env }),
    ...(release === undefined ? {} : { release }),
  };
}

export interface ReportingConfig {
  readonly dsn: string;
  readonly environment?: string;
  readonly release?: string;
}

/**
 * What leaves for one error: the allowlisted fields alone. The same function is the SDK's `beforeSend` and the last step of the sender, so an
 * event is scrubbed whether it came from `reportError` or from what nothing caught.
 */
export function beforeSend(event: unknown): ContentFreeEvent {
  return scrubbed(event);
}
