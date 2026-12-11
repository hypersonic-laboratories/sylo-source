// What a turn is told of the Hub's tool apps the person has or had: one line after their message (outside the cached prefix, like the apps they connected, so
// adding or removing an app changes no prefix). The line says what to do with an app in each state and then names the apps, by title and id, so it explains itself
// and nothing else rides with it. It is what the person's record says as the turn begins, never their words, and it is kept with the message as it was sent: a later
// history puts the same bytes back after that message while the line is still true (`state-ledger.ts`), so a removal is never contradicted by an older "added"
// and a provider's cache holds across turns.
// The prompt's index holds an added app only as a bare id among the namespaces: nothing there says that a title the person says ("Meeting notes") is that
// namespace, so a request to use it was done as notes saved instead and claimed as the app's work. The command itself says the rest: the command line answers a
// Hub app the person does not have with "<App> isn't added" (`CommandLine.withHubAway`), so the truth reaches the model as a tool result.
import { appId } from "@sylo/protocol/client/apps";
import { plainTitle } from "@sylo/protocol/client/plain-title";
import { estimateTokens } from "@sylo/protocol/tokens";

/** Where a Hub tool app stands for the person: running, taken out by them, or added but paused because it asks for more than they added it with. */
export type HubAppStanding = "added" | "removed" | "held";

/** A tool app of the Hub the person has or had: its id, its title as the Hub lists it, and where it stands for them. */
export interface HubAppState {
  readonly id: string;
  readonly title: string;
  readonly standing: HubAppStanding;
}

/** The most apps the state names; past it, it says how many more. */
export const HUB_STATE_MAX = 8;
/** The most tokens of the line, the blank line before it counted: the apps and what to do with each state (about 175 of it, however many apps). */
export const HUB_STATE_MAX_TOKENS = 280;
const TITLE_POINTS = 40;

/**
 * What to do with an app in each state, said once after the apps, in the line itself. It is about a request to use or run the app, so a request that only shares
 * words with its name (tidy up my meeting notes) is an ordinary one that is done without a word about the app. Fixed words, so the same apps always make the same line.
 */
const RULE =
  "An added one is its own command, sylo <id> <tool> (sylo help <id> lists its tools): when they ask you to use or run it, run it, never by hand or as notes. A removed or paused one can't run: only when they ask you to use or run that app, or to do again what it did, say so in a line, point to its page in the Hub and offer to do the work yourself. Any other request that shares words with a name is ordinary: do it and leave the app out of your reply.";

/** A title as one quoted piece of data: plain words on one line, no quote, bracket or backtick of its own to close the quotes with, cut to `TITLE_POINTS`. */
function quoted(title: string): string {
  const words = plainTitle(title)
    .replace(/["'`“”‘’„«»<>[\]{}()]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return `"${[...words].slice(0, TITLE_POINTS).join("").trim()}"`;
}

/** Whether the app can be named in the line at all: an id of the pattern every app id has, and a title that is words. */
const nameable = (app: HubAppState): boolean => appId.safeParse(app.id).success && quoted(app.title) !== '""';

const STANDING: Readonly<Record<HubAppStanding, string>> = { added: "added", removed: "removed", held: "added, paused until they update it" };

const named = (app: HubAppState): string => `${quoted(app.title)} (${app.id}, ${STANDING[app.standing]})`;

const rendered = (shown: readonly HubAppState[], more: number): string =>
  `Hub apps: ${shown.map(named).join(", ")}${more > 0 ? `, and ${more} more` : ""}. ${RULE}`;

/**
 * The person's Hub apps as one line that explains itself, as many as fit `HUB_STATE_MAX` and `HUB_STATE_MAX_TOKENS`, then how many more, the added ones first. The apps are
 * the ones they have added and the ones they removed (the record says both), whatever their message says, and no other, so a person who has had none is sent
 * the message as it was. Undefined then. The same apps always make the same line, so it is the thing a later history compares.
 */
export function hubAppsState(apps: readonly HubAppState[]): string | undefined {
  const listed = apps.filter(nameable);
  const ordered = [...listed.filter((app) => app.standing !== "removed"), ...listed.filter((app) => app.standing === "removed")];
  let shown = Math.min(ordered.length, HUB_STATE_MAX);
  while (shown > 0 && estimateTokens(`\n\n${rendered(ordered.slice(0, shown), ordered.length - shown)}`) > HUB_STATE_MAX_TOKENS) {
    shown -= 1;
  }
  return shown === 0 ? undefined : rendered(ordered.slice(0, shown), ordered.length - shown);
}
