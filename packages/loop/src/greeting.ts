// Your Sylo's greeting (the client protocol, rules 213 to 221): once for each person, the first message of the conversation, written before
// they write anything, when they have just set their Sylo up and open the conversation. Here: the marker a host keeps of where that stands,
// and the greeting turn's limits. The marker holds no words, only a state and a count, so it lives in the host's own storage, outside what it
// seals, and is the same for every device the person has. Who is new is read when a device asks, from the conversation and the marker alone.
import type { GreetingCode } from "@sylo/protocol/client/frames";
import type { RunLimits } from "./agent-run.ts";
import type { KeptValues } from "./reaction-turns.ts";

/**
 * A greeting turn (rule 216): two calls of the model at most, the second without commands, and little to spend. One step may run commands
 * (each refused); a step that reaches for one uses it up, and the run's wrap-up is the second call, made without commands. Two steps would be
 * three calls with the wrap-up.
 */
export const GREETING_TURN_LIMITS: RunLimits = Object.freeze({ maxSteps: 1, maxCostUsd: 0.02, maxToolCallsPerStep: 1 });

/** The most greeting turns that start for one person (rule 218): one, and one more after one that wrote nothing. */
export const MAX_GREETING_TURNS = 2;

/**
 * Where a person's greeting stands. `offered`: no greeting turn is under way and one may start; a person with no marker yet reads as offered,
 * with no turns. `asked`: a device asked, and the turn hasn't started. `writing`: the turn runs. `settled`: never again. `turns` counts the
 * greeting turns that ended having written nothing.
 */
export interface GreetingMark {
  readonly state: "offered" | "asked" | "writing" | "settled";
  readonly turns: number;
}

/** How a greeting turn ended (rules 217 and 218): it wrote, gave way to the person's message, was stopped, or wrote nothing. */
export type GreetingEnd = "written" | "gave_way" | "stopped" | "silent";

/** What a `greet` comes to (rule 215). */
export type GreetingAnswer = { readonly outcome: "started" } | { readonly outcome: "refused"; readonly code: GreetingCode };

/**
 * What the host knows when a `greet` arrives: whether the conversation has ever held a message, whether the history it holds is all the person
 * has (false for a lost storage whose history couldn't be read back yet), and whether a model is configured.
 */
export interface GreetingAsk {
  readonly conversationEmpty: boolean;
  readonly historyOwn: boolean;
  readonly hasModel: boolean;
}

export interface GreetingMarker {
  /** Where it stands; undefined for a person no device has asked a greeting for yet. */
  mark(): GreetingMark | undefined;
  /** A device asks (rule 215): answered in the order of the rule, and on `started` the marker is asked. */
  ask(now: GreetingAsk): GreetingAnswer;
  /** Whether a greeting was asked for and its turn hasn't started: the host's turns start it once nothing else waits. */
  asked(): boolean;
  /** The greeting turn starts now: the marker says it is being written. */
  begin(): void;
  /** Asked for, but the conversation holds a message by the time it would start (rule 214.2): settled, with nothing written. */
  dropped(): void;
  /** Forgets where the greeting stands, as for a person never asked one for (the staging reset). */
  forget(): void;
  /** The greeting turn ended. One that wrote nothing leaves another to a later `greet`, until `MAX_GREETING_TURNS` have (rule 218). */
  ended(end: GreetingEnd): void;
}

const GREETING_KEY = "greeting";
const STATES: readonly GreetingMark["state"][] = ["offered", "asked", "writing", "settled"];

/** The marker over a host's kept values: one small value under one name, read and written whole. */
export function keptGreeting(kept: KeptValues): GreetingMarker {
  const read = (): GreetingMark | undefined => markOf(kept.get(GREETING_KEY));
  const write = (mark: GreetingMark): void => kept.put(GREETING_KEY, [mark.state, mark.turns]);
  const settle = (turns: number): void => write({ state: "settled", turns });
  return {
    mark: read,
    ask: ({ conversationEmpty, historyOwn, hasModel }) => {
      const mark = read() ?? { state: "offered", turns: 0 };
      if (!conversationEmpty) {
        // A conversation that has begun is never greeted later either.
        if (mark.state !== "settled") {
          settle(mark.turns);
        }
        return { outcome: "refused", code: "not_new" };
      }
      if (mark.state === "settled") {
        return { outcome: "refused", code: "greeted" };
      }
      if (mark.state === "asked" || mark.state === "writing") {
        return { outcome: "refused", code: "under_way" };
      }
      // What a lost storage held is not known until its history is read back: asked again later, as with no model.
      if (!hasModel || !historyOwn) {
        return { outcome: "refused", code: "unavailable" };
      }
      write({ state: "asked", turns: mark.turns });
      return { outcome: "started" };
    },
    forget: () => kept.put(GREETING_KEY, undefined),
    asked: () => read()?.state === "asked",
    begin: () => {
      const mark = read();
      if (mark?.state === "asked") {
        write({ state: "writing", turns: mark.turns });
      }
    },
    dropped: () => {
      const mark = read();
      if (mark !== undefined && mark.state !== "settled") {
        settle(mark.turns);
      }
    },
    ended: (end) => {
      const mark = read();
      if (mark === undefined || mark.state === "settled") {
        return;
      }
      if (end !== "silent") {
        settle(mark.turns);
        return;
      }
      const turns = mark.turns + 1;
      if (turns >= MAX_GREETING_TURNS) {
        settle(turns);
      } else {
        write({ state: "offered", turns });
      }
    },
  };
}

/** A kept value as a mark; a value this version doesn't write is read as settled, so nothing unreadable ever greets anyone. */
function markOf(value: unknown): GreetingMark | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (Array.isArray(value) && value.length === 2) {
    const [state, turns] = value;
    const known = STATES.find((each) => each === state);
    if (known !== undefined && typeof turns === "number" && Number.isSafeInteger(turns) && turns >= 0) {
      return { state: known, turns };
    }
  }
  return { state: "settled", turns: 0 };
}
