/** What a skill's page says about what it needs, and which skills a build holds back until what they need can be connected. */
import { t } from "@lingui/core/macro";

import type { SkillEntry } from "./catalogue";

/** What the build can offer today of what a skill may need (hub spec, rule 12 says what a skill needs): a skill waits until all of it is there. */
export interface Offer {
  readonly calendar: boolean;
  readonly remote: boolean;
}

/** What a skill needs, by the key the catalogue uses; a need with no words (a connector) is named from its id. */
function needWord(need: string): string | undefined {
  switch (need) {
    case "browser":
      return t`A cloud browser, which your Sylo opens for you`;
    case "mail":
      return t`Your email connected`;
    case "calendar":
      return t`Your calendar connected`;
    case "remote":
      return t`A Mac linked with Code`;
    default:
      return undefined;
  }
}

/** One line for a thing a skill needs. */
function needLine(need: string): string {
  const known = needWord(need);
  if (known !== undefined) return known;
  if (!need.startsWith("app:")) return need;
  const name = nameOf(need.slice(4));
  return t`${name} connected`;
}

/** A connector id as a name: `google-drive` is "Google drive". */
function nameOf(id: string): string {
  const words = id.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One line for each thing a skill needs; a connector the Hub doesn't name by itself is named from its id. */
export function needsLines(skill: SkillEntry): string[] {
  return skill.needs.map(needLine);
}

/** The skills this build can send a person to try: a skill that needs what the build can't connect yet (calendar, Remote) is held back, not shown. */
export function offered(skills: readonly SkillEntry[], offer: Offer): SkillEntry[] {
  return skills.filter((skill) => skill.needs.every((need) => (need === "calendar" ? offer.calendar : need === "remote" ? offer.remote : true)));
}

/** One row of what a skill needs, in a skill page's Safety lists: an icon of the three the page draws, a name, a line under it and, for the sites it looks at, their chips. */
export interface NeedRow {
  readonly icon: "context" | "browser" | "connectors";
  readonly title: string;
  readonly note?: string | undefined;
  readonly chips?: readonly string[];
}

export interface NeedWords {
  readonly knowsTitle: string;
  readonly knowsNote: string;
  readonly sitesFallback: string;
  readonly browserFallback: string;
  readonly needBrowser: string;
}

/** What a skill needs, as rows: your Sylo's notes (when it reads them), the sites it looks at with what it says of its browser, and each thing to connect. */
export function needRows(skill: SkillEntry, words: NeedWords): NeedRow[] {
  const rows: NeedRow[] = [];
  if (skill.uses.includes("note search")) {
    rows.push({ icon: "context", title: words.knowsTitle, note: words.knowsNote });
  }
  const browser = skill.needs.includes("browser");
  if (skill.sites.length > 0) {
    rows.push({
      icon: browser ? "browser" : "context",
      title: skill.sitesTitle ?? words.sitesFallback,
      note: skill.browserNote ?? (browser ? words.browserFallback : undefined),
      chips: skill.sites,
    });
  } else if (browser) {
    rows.push({ icon: "browser", title: words.needBrowser, note: skill.browserNote ?? words.browserFallback });
  }
  for (const need of skill.needs) {
    if (need !== "browser") {
      rows.push({ icon: "connectors", title: needLine(need) });
    }
  }
  return rows;
}
