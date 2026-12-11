// The shapes the person's own words and the places a task reached are read in: a host as an address gives it, how the task came to a site, and what a reading of the
// person's words for a job is shown (`model/fill-judge.ts`).
/** A host as an address gives it, lower-cased; undefined for anything that is not a web address. */
export function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** How the task came to the site, as the reading is told it: an address it opened itself may have come from a search or a page, so it is no choice either. */
export type Reached = "opened" | "followed" | "read";

/** A question the task asked the person and how they answered: the label of an option they tapped is words the task wrote, and says so. */
export interface PlaceExchange {
  readonly question: string;
  readonly answer: string;
  readonly viaOption: boolean;
}

/** What the fill judge reads: the place, and what the person said that could have chosen it. Never a value of theirs, only the kinds going there. */
export interface PlaceView {
  /** The site the details go to, as a host; undefined when it is not known. */
  readonly host: string | undefined;
  /** The title of the page they are typed into, when there is one. It is the page's own word, never the person's. */
  readonly title?: string | undefined;
  /** How the task came to the site. */
  readonly reached: Reached;
  /** What the person typed for this job: their start words and each message since, never a word the task or a page wrote. */
  readonly said: readonly string[];
  /** The questions the task asked them, each with their answer: a yes, a no, or a tapped option. */
  readonly exchanges: readonly PlaceExchange[];
  /** Sylo's words on their screen when they started or steered the task, which a short yes of theirs agrees to. */
  readonly onScreen: readonly string[];
  /** What their Personal Info holds that names a place: each kept detail's kind and label, never its value. */
  readonly kept: readonly string[];
  /** What goes there, as kinds ("a passport number", "a birthday"), never the values. */
  readonly sending: readonly string[];
}

/** Whether the person chose the place: `true` they did, `false` they did not, undefined when it could not be read (which is not a yes). */
export type PlaceJudge = (view: PlaceView, signal: AbortSignal) => Promise<boolean | undefined>;
