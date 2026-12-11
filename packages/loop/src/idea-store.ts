// Where the person's ideas are kept: the offers your Sylo writes them, and the one record of the round's state. Every store implements it (the
// sealed one for an account, the plaintext one for local development), so the round's runner and the wire read and write one shape. An idea and
// the state are checked here, on the way in: a store keeps only what these schemas accept, and reads back only what they do.

import {
  IDEA_KEEP_DAYS,
  IDEA_TURNED_DOWN_KEEP_DAYS,
  type Idea,
  type IdeaRoundState,
  type IdeaState,
  ideaSchema,
  ideaStateSchema,
} from "@sylo/protocol/client/ideas";

export type { Idea, IdeaRoundState };

/** The most ideas a store keeps, the newest; older ones go at the next prune whatever their state. */
export const IDEAS_KEEP_MAX = 300;

/**
 * What a store keeps in the clear beside an idea, all content-free: when it was made and when it lapses (milliseconds), and its state. The idea
 * itself, its words included, is sealed.
 */
export interface IdeaPlace {
  readonly id: string;
  readonly at: number;
  readonly expires: number;
  readonly state: IdeaState;
}

export interface IdeaListing {
  readonly limit: number;
  /** Only ideas still on offer at this time: open, and not lapsed. Without it, every state and every time. */
  readonly liveAt?: number;
}

export interface IdeaStore {
  /** The round's state; undefined before one is kept. */
  state(): Promise<IdeaRoundState | undefined>;
  /**
   * Reads the state (a new person's, `newIdeaState`, before one is kept) and writes what `apply` makes of it, in one step; undefined leaves it
   * as it is. Throws `IdeaRefused` for a state the schema refuses, writing nothing. Answers the state as it stands.
   */
  updateState(apply: (state: IdeaRoundState) => IdeaRoundState | undefined): Promise<IdeaRoundState>;
  /** Keeps an idea, new or changed, by its id. Throws `IdeaRefused` for one the schema refuses. */
  put(idea: Idea): Promise<void>;
  get(id: string): Promise<Idea | undefined>;
  /** Reads an idea and writes what `apply` makes of it, in one step; undefined leaves it. Answers the idea as it stands, or undefined if none. */
  update(id: string, apply: (idea: Idea) => Idea | undefined): Promise<Idea | undefined>;
  /** Newest first (the best of a round first), then by id. An idea that can't be read is passed over. */
  list(listing: IdeaListing): Promise<readonly Idea[]>;
  /** Removes what retention lets go and answers how many ideas it removed. */
  prune(now: number): Promise<number>;
  /** Removes these ideas, whatever their state (what they rest on is gone or is no longer to be kept); answers how many were there. */
  remove(ids: readonly string[]): Promise<number>;
}

export type IdeaRefusal = "invalid_idea" | "invalid_state";

export class IdeaRefused extends Error {
  readonly code: IdeaRefusal;

  constructor(code: IdeaRefusal) {
    super(`the ideas refused the record: ${code}`);
    this.name = "IdeaRefused";
    this.code = code;
  }
}

const DAY_MS = 24 * 60 * 60_000;

/** A new person's round state: no round yet, nothing learned. */
export function newIdeaState(): IdeaRoundState {
  return { v: 1, roundsToday: 0, newToday: 0, taste: [] };
}

/** Checks an idea before it is kept, and returns it as the schema reads it. */
export function checkedIdea(idea: unknown): Idea {
  const read = ideaSchema.safeParse(idea);
  if (!read.success) {
    throw new IdeaRefused("invalid_idea");
  }
  return read.data;
}

/** Checks the state before it is kept, and returns it as the schema reads it. */
export function checkedIdeaState(state: unknown): IdeaRoundState {
  const read = ideaStateSchema.safeParse(state);
  if (!read.success) {
    throw new IdeaRefused("invalid_state");
  }
  return read.data;
}

/** The clear columns an idea is kept with. */
export function placeOf(idea: Idea): IdeaPlace {
  return { id: idea.id, at: Date.parse(idea.createdAt), expires: Date.parse(idea.expiresAt), state: idea.state };
}

/** Whether an idea is on offer at `now`: open and not lapsed. */
export function isLive(place: Pick<IdeaPlace, "expires" | "state">, now: number): boolean {
  return place.state === "open" && place.expires > now;
}

/**
 * The ids retention lets go at `now`: those made `IDEA_KEEP_DAYS` ago or longer (an idea turned down, `IDEA_TURNED_DOWN_KEEP_DAYS`, so that a no is
 * remembered for months and the idea is not offered again), and, of the rest, those past the newest `IDEAS_KEEP_MAX`.
 */
export function releasedIdeas(places: readonly (Pick<IdeaPlace, "id" | "at"> & { readonly state?: IdeaState })[], now: number): string[] {
  const released = new Set<string>();
  const kept: Pick<IdeaPlace, "id" | "at">[] = [];
  for (const place of places) {
    const days = place.state === "dismissed" ? IDEA_TURNED_DOWN_KEEP_DAYS : IDEA_KEEP_DAYS;
    if (now - place.at >= days * DAY_MS) {
      released.add(place.id);
    } else {
      kept.push(place);
    }
  }
  kept.sort((one, other) => other.at - one.at || (one.id < other.id ? 1 : -1));
  for (const place of kept.slice(IDEAS_KEEP_MAX)) {
    released.add(place.id);
  }
  return [...released];
}
