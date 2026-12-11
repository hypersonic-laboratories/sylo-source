// What the connected apps line adds to a message, measured as the prompt prefix is (`pnpm prompt:measure`): at 0, 5 and 20 apps. It comes after the
// history, on the person's message, so it is outside the cached prefix and the prefix limit; its own cap is `CONNECTED_APPS_MAX_TOKENS`.
import { estimateTokens } from "@sylo/protocol/tokens";
import { APP_TOOLS_MAX_TOKENS, appToolsLines, CONNECTED_APPS_MAX, CONNECTED_APPS_MAX_TOKENS, connectedAppsLine } from "./connected-apps.ts";

/** Apps a person may connect, the most common first: the first 5 and all 20 are the sets measured. */
export const MEASURED_APPS: readonly string[] = Object.freeze([
  "Gmail",
  "Google Calendar",
  "Google Drive",
  "Google Docs",
  "Google Sheets",
  "Outlook",
  "Notion",
  "Slack",
  "GitHub",
  "Dropbox",
  "Todoist",
  "Instagram",
  "YouTube",
  "Spotify",
  "WhatsApp",
  "OneDrive",
  "Microsoft Teams",
  "Linear",
  "Google Tasks",
  "YNAB",
]);

/** The line's size, in estimated tokens with the blank line before it, for the first `count` of `MEASURED_APPS`: 0 for none, as nothing is added. */
export function measureConnectedApps(count: number): number {
  const line = connectedAppsLine(MEASURED_APPS.slice(0, count));
  return line === undefined ? 0 : estimateTokens(`\n\n${line}`);
}

/** The size of the lines naming the tools of the first `count` of `MEASURED_APPS`, in estimated tokens with the line break before them. */
export function measureAppTools(count: number): number {
  const lines = appToolsLines(MEASURED_APPS.slice(0, count));
  return lines === undefined ? 0 : estimateTokens(`\n${lines}`);
}

/** The line's size at 0, 5 and 20 apps, as the prefix measure writes its own. */
export function formatConnectedAppsMeasures(): string[] {
  const counts = [0, 5, CONNECTED_APPS_MAX];
  return [
    `Connected apps after a message, estimated tokens (after the history, outside the cached prefix; at most ${CONNECTED_APPS_MAX} apps and ${CONNECTED_APPS_MAX_TOKENS} tokens, their tools ${APP_TOOLS_MAX_TOKENS})`,
    `${"apps".padEnd(14)}${counts.map((count) => String(count).padStart(8)).join("")}`,
    `${"line".padEnd(14)}${counts.map((count) => String(measureConnectedApps(count)).padStart(8)).join("")}`,
    `${"tools".padEnd(14)}${counts.map((count) => String(measureAppTools(count)).padStart(8)).join("")}`,
  ];
}
