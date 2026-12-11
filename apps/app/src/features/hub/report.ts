import { openSystem } from "@/core/links/open-url";
import type { HubEntry } from "./catalogue";
import { reportLink } from "./source";

/** "See the report": opens the entry's public report, when its address is one in the public repository's community folder (./source.ts); any other address opens nothing. */
export const seeReport = (entry: Pick<HubEntry, "report">): void => {
  const href = reportLink(entry.report);
  if (href !== undefined) void openSystem(href);
};
