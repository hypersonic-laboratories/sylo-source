// The apps the person connected, as one line put after their message the way recalled notes are: outside the cached prefix, so connecting or
// disconnecting an app changes no prefix, and on the turn's own run state alone, never in the transcript. It names apps, never an account.
// Under it, what each connected app's common tools can do, so the turn knows what it can reach without first spending a step on `sylo app search`,
// and that the search finds anything else the app can do.
import { APP_TOOLS } from "@sylo/cli/app";
import type { AppTools } from "@sylo/cli/app-tool";
import { estimateTokens } from "@sylo/protocol/tokens";

/** The most apps the line names; past it, it says how many more there are. */
export const CONNECTED_APPS_MAX = 20;
/** The most tokens of the line, its words and the blank line before it counted. */
export const CONNECTED_APPS_MAX_TOKENS = 100;
/** The most code points of one app's name. */
const NAME_POINTS = 32;

const HEADER = "Connected apps: ";
/** Whatever ends a line or would split the list: an app's name is one item on one line. */
const SPLITS = /[\p{Cc}\u2028\u2029,]+/gu;

function cleaned(name: string): string {
  return [...name.replace(SPLITS, " ").replace(/\s+/g, " ").trim()].slice(0, NAME_POINTS).join("").trim();
}

function rendered(shown: readonly string[], more: number): string {
  if (shown.length === 0) {
    return `${HEADER}${more} ${more === 1 ? "app" : "apps"}.`;
  }
  return `${HEADER}${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
}

/**
 * The line for the apps of `names`, in their order, each named once: as many as fit `CONNECTED_APPS_MAX` and `CONNECTED_APPS_MAX_TOKENS`, then
 * how many more (only how many, when not one name fits). Undefined when there are none, and then nothing is added.
 */
export function connectedAppsLine(names: readonly string[]): string | undefined {
  const apps = [...new Set(names.map(cleaned).filter((name) => name !== ""))];
  if (apps.length === 0) {
    return undefined;
  }
  const fits = (line: string): boolean => estimateTokens(`\n\n${line}`) <= CONNECTED_APPS_MAX_TOKENS;
  let shown = Math.min(apps.length, CONNECTED_APPS_MAX);
  while (shown > 0 && !fits(rendered(apps.slice(0, shown), apps.length - shown))) {
    shown -= 1;
  }
  return rendered(apps.slice(0, shown), apps.length - shown);
}

/** The most tokens of the lines naming the connected apps' tools, the blank line before them counted; past it, an app's line is left out. */
export const APP_TOOLS_MAX_TOKENS = 300;

/** One app's line: its tools by what they do, each name without the app's prefix, as `sylo app run`, `draft` and `act` take them. */
function toolsLine(set: AppTools): string {
  const named = (kind: "read" | "draft" | "act"): string[] =>
    set.tools.filter((tool) => tool.class === kind).map((tool) => tool.name.slice(set.app.length + 1));
  const [reads, changes, taps] = [named("read"), named("draft"), named("act")];
  const parts = [reads.join(", "), changes.length === 0 ? "" : `changes: ${changes.join(", ")}`, taps.length === 0 ? "" : `on their tap: ${taps.join(", ")}`];
  return `${set.name}: ${parts.filter((part) => part !== "").join("; ")}.`;
}

/**
 * The lines naming the tools of the apps in `names` that have them (apps such as Gmail have commands of their own), in `names`' order, and how to run one,
 * with a real tool as the example: as many apps as fit `APP_TOOLS_MAX_TOKENS`. Undefined when none of them has tools.
 */
export function appToolsLines(names: readonly string[]): string | undefined {
  const wanted = [...new Set(names.map((name) => cleaned(name).toLowerCase()))];
  const sets = wanted.flatMap((name) => APP_TOOLS.filter((set) => set.name.toLowerCase() === name));
  const first = sets[0]?.tools.find((tool) => tool.class === "read") ?? sets[0]?.tools[0];
  if (first === undefined) {
    return undefined;
  }
  // The tools named are a few of each app's: the search reads the app's own catalogue, every read and change it has (commands spec 1.154).
  const how = `Run one: sylo app run --tool ${first.name} --arg name=value (draft: a change, act: on their tap). sylo app search --query <words> finds anything else, read or change.`;
  const lines: string[] = [];
  let tokens = estimateTokens(`\n\n${how}`);
  for (const set of sets) {
    const line = toolsLine(set);
    const cost = estimateTokens(`${line}\n`);
    if (tokens + cost > APP_TOOLS_MAX_TOKENS) {
      break;
    }
    tokens += cost;
    lines.push(line);
  }
  return lines.length === 0 ? undefined : [...lines, how].join("\n");
}
