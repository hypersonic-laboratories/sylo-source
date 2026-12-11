/**
 * What an app's screen tells the host when it hits a problem (`view.report`, sent by the frame's own listeners: ../../features/apps-host/document.ts). The text shows on the
 * person's screen; what goes on to the pod is the kind, one of a fixed set, and the first 160 characters of the message, which the pod masks and keeps for `sylo bundle show`
 * only (never in a log).
 */
export const VIEW_KINDS = ["exception", "rejection", "blocked", "stalled"] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];

export type ViewReport = { readonly kind: ViewKind; readonly message: string };

/** The report an app's call carries, reduced to the fixed kinds and a short plain message; anything else is an exception with no message. */
export function readViewReport(args: unknown): ViewReport {
  const given = args !== null && typeof args === "object" ? (args as { kind?: unknown; message?: unknown }) : {};
  const kind = (VIEW_KINDS as readonly unknown[]).includes(given.kind) ? (given.kind as ViewKind) : "exception";
  const message = typeof given.message === "string" ? given.message.replace(/\s+/gu, " ").trim().slice(0, 200) : "";
  return { kind, message };
}

/** Whether the pod is told: a screen that stalled is a problem only when the app declares something to wait on (a static screen makes no call by design). */
export const tellsPod = (report: ViewReport, declares: boolean): boolean => report.kind !== "stalled" || declares;

/** Whether the strip shows: a stalled screen draws nothing over the app's own screen. */
export const showsStrip = (report: ViewReport): boolean => report.kind !== "stalled";
