// What a new task's first message adds after its brief, measured as the prefix is (`pnpm prompt:measure`): the Personal Info line with nothing
// kept (a browser task), five kinds kept and the most it may be, beside the recall block (measured above, at most 8 notes and 400 tokens). The first
// message is outside the conversation's cached prefix and its limit; the line's own cap is `ON_FILE_MAX_TOKENS`.
import type { Detail } from "@sylo/protocol/client/details";
import { estimateTokens } from "@sylo/protocol/tokens";
import { ON_FILE_MAX_TOKENS, onFileLine } from "./on-file.ts";

const KINDS: readonly [Detail["type"], string][] = [
  ["id", "Passport"],
  ["other", "TSA PreCheck (Known Traveler Number)"],
  ["other", "Delta SkyMiles"],
  ["other", "United MileagePlus"],
  ["other", "Hilton Honors"],
  ["other", "Marriott Bonvoy"],
  ["other", "Driver's licence"],
  ["other", "Costco membership"],
  ["other", "Library card"],
  ["other", "Global Entry"],
  ["other", "Amtrak Guest Rewards"],
  ["other", "Hertz Gold Plus Rewards"],
  ["other", "Uber One"],
  ["other", "Whole Foods Prime"],
  ["other", "Health insurance"],
];

function made(count: number): Detail[] {
  return KINDS.slice(0, count).map(([type, label], at) => ({ id: `d-${String(at).padStart(10, "a")}`, type, value: "0", label, at }) as Detail);
}

/** The line's size, in estimated tokens with the blank line before it, for the first `count` of the measured kinds; `place` says whether none kept adds a line. */
export function measureOnFile(count: number, place: "task" | "browser"): number {
  const line = onFileLine(made(count), place);
  return line === undefined ? 0 : estimateTokens(`\n\n${line}`);
}

/** The line's size by kinds kept, as the prefix measure writes its own. */
export function formatOnFileMeasures(): string[] {
  const counts = [0, 5, KINDS.length];
  return [
    `Personal Info after a task's brief, estimated tokens (the task's first message, outside the cached prefix; at most ${ON_FILE_MAX_TOKENS} tokens)`,
    `${"kinds kept".padEnd(14)}${counts.map((count) => String(count).padStart(8)).join("")}`,
    `${"plain task".padEnd(14)}${counts.map((count) => String(measureOnFile(count, "task")).padStart(8)).join("")}`,
    `${"browser task".padEnd(14)}${counts.map((count) => String(measureOnFile(count, "browser")).padStart(8)).join("")}`,
  ];
}
