/**
 * Mepedia, the encyclopedia of you: a page for each person, pet, place, plan and thing in your life
 * that Sylo has learned about, written like an encyclopedia article and sourced line by line.
 * Facts only (the agent sends facts, the app owns the look).
 *
 * The words: a PAGE is an entry, a FACT is one line on it, a SOURCE is where Sylo
 * learned that line (a chat, a check Sylo ran, a connected app, your own edit). Never "memory",
 * "knowledge base", "node", "entity" or "article" on screen.
 */
/** The ten kinds of page (people, pets, orgs, projects, places, events, decisions, concepts, work, interests). */
export type Kind = "person" | "pet" | "org" | "project" | "place" | "event" | "decision" | "concept" | "work" | "interest";

/** Where Sylo learned a fact. Tapping a source goes to the thing itself (refs.ts `sourceHref`). */
export type Source =
  /** You said it in Chat: your words (the part Sylo kept marked) and Sylo's reply, the thread itself. */
  | { kind: "chat"; at: number; quote: string; mark: string; reply: string }
  /**
   * Sylo read it while doing something for you (a check, an errand): `task` is the step, `site` the
   * site it was read on (a letter disc), `thingId`/`thing` the thing in Things it belongs to.
   */
  | { kind: "errand"; at: number; task: string; site?: string; thingId?: string; thing?: string }
  /** From a connected app (your calendar): the app and the item in it. */
  | { kind: "app"; at: number; app: string; item: string }
  /** You wrote it here: added, or corrected Sylo's line (`was` is what it said before). */
  | { kind: "you"; at: number; was?: string };

/** Where Sylo used a fact (the other direction of the receipt). */
export type Use = { label: string; at: number; thingId?: string };

export type Fact = {
  id: string;
  /** One line, plain words, about the page's subject ("Doesn’t eat shellfish"). */
  text: string;
  source: Source;
  /**
   * How sure Sylo is of the line, 0 to 1, as it was kept: your own words and corrections are sure,
   * a page read on an errand a little less, a guess or a line imported from another assistant less
   * still (relevance.ts `confidenceFor` is the default per source; the backend sends its own).
   */
  confidence: number;
  /** The last times Sylo used it, newest first. */
  used?: Use[];
  /** Health, money, an exact address: hidden until you choose to see it (a "sensitive fact"). */
  sensitive?: boolean;
  /**
   * The line's row in the page's infobox, Wikipedia's "at a glance" table: a label and the short
   * value ("Birthday" · "November 3, turning 12"), linking to a page or a thing when it names one.
   */
  box?: { label: string; value: string; page?: string; thing?: string };
};

/** A link inside the lead: a phrase that opens another page or a thing in Things. */
export type Mention = { phrase: string; page?: string; thing?: string };

/**
 * One sentence of a page's lead, Sylo's own words, with the lines it rests on (shown as numbered
 * citations, each opening its source) and any phrases that link. Other pages' names link by
 * themselves on their first mention, as on Wikipedia.
 */
export type Sentence = { text: string; cites?: string[]; links?: Mention[] };

/**
 * A picture from memory (a photo you sent, one Sylo saved on an errand), with its own source. `file`
 * is a bundled image (`require`) in this build; from the pod it becomes a decrypted local file.
 */
export type Photo = { file: number; caption: string; source: Source };

export type Link = {
  /** The other page. */
  to: string;
  /** What the other page is to this one, as this page says it ("Her other parent", "Where she works"). */
  label: string;
};

export type Page = {
  id: string;
  kind: Kind;
  /** The page's name ("Maya", "Casa Lume"). */
  name: string;
  /** A shorter label for the map, when the name is long. */
  short?: string;
  /** Who or what it is to you, a few words ("Your daughter", "Restaurant near you"): the page's short description. */
  role: string;
  /**
   * The lead: Sylo's paragraph about it, first person, built from the facts. It opens
   * the way an encyclopedia does, with the page's name in bold.
   */
  lead: Sentence[];
  /**
   * When you rewrote the lead yourself (the article's Edit → the overview): when, and what Sylo's
   * lead said before. Your words carry no citations; Undo puts Sylo's back.
   */
  leadBy?: { at: number; was: string };
  /** A picture from memory, when there is one. Most pages have none, and show none (as Wikipedia does). */
  photo?: Photo;
  /** How close it is to your life: 1 is the inner ring of the map, 3 the outer. */
  ring: 1 | 2 | 3;
  facts: Fact[];
  links: Link[];
  /** Things in Things about this page (their ids), the open loops. */
  things?: string[];
  /** When the page was started and last changed (ms epoch). */
  createdAt: number;
  updatedAt: number;
  /**
   * Relevance, 0 to 1 (the founder's definition): how much relevant, current context Sylo has about
   * this page. The backend computes it; it drops as lines get dated or were kept with low confidence,
   * and rises the other way, so it changes as memory does. Until there's a backend it's derived from
   * the page's own lines (relevance.ts), never made up.
   */
  relevance: number;
  /** What "Talk" puts in Chat's composer for this page (never sent for you). */
  draft: string;
};

/** "You": the centre of the map, your own page. */
export const YOU = "you";
