// What the server says in its own output when its model settings don't work. The edge logs every model call as one content-free line (`model.call`,
// apps/edge/src/turn-host.ts), the same in the cloud, at home and here; the supervisor reads those lines as it passes them on and names the person's
// setting. Only a line's status, its codes and its flags are read: the words come from here, a model's id from the settings, never from the line.
import { MODEL_KEY, type Settings } from "./variables.ts";

/** The least time between two sayings of one finding while it holds. A restart, which a changed setting needs, says it again at once. */
export const REPEAT_MS = 60 * 60 * 1000;
/** Background calls the image's fallback answered, with none by the named model, before that is said: one or two can be a passing miss. */
export const FALLBACK_CALLS = 3;

/** The edge's event for a model call that ended. */
const MODEL_CALL = "model.call";
/** OpenRouter's answer to a key that is wrong, disabled or deleted (its API reference, "Errors"). */
const KEY_REFUSED = 401;

/** What a refused call's status means, as OpenRouter documents it and as the edge has met it: a 400 is any bad request, an unknown model's id among them. */
const REFUSED: Readonly<Record<number, string>> = {
  400:
    "HTTP 400 (bad request), which OpenRouter gives for a model id it does not know, among other faults in a request: " +
    "check the id on OpenRouter's list of models",
  404:
    "HTTP 404 (not found), which OpenRouter gives when it has no such model, or no endpoint of it that takes these calls with zero data retention, " +
    "which every call asks for: check the id and its providers on OpenRouter's list of models",
};

type Finding = "key" | "credit" | "turns" | "background" | "fallback";

/** The fields of a `model.call` line read here, each as the line holds it. */
interface Call {
  readonly purpose: unknown;
  readonly outcome: unknown;
  readonly status: unknown;
  readonly answeredBy: unknown;
  readonly fellBack: boolean;
  /**
   * The provider refused payment for the call on the server's own key (HTTP 402, whether or not a second route then answered); never set for the person's
   * own limits, which the edge marks as theirs and never as the provider's (`credit_refused`).
   */
  readonly creditRefused: boolean;
  /** Made with a key the person gave in the app's settings, not the server's: its trouble is told in their chat, and is none of the server's settings. */
  readonly own: boolean;
}

function callOf(line: string): Call | undefined {
  if (!line.startsWith("{")) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const fields = parsed as Readonly<Record<string, unknown>>;
  if (fields.event !== MODEL_CALL) {
    return undefined;
  }
  return {
    purpose: fields.purpose,
    outcome: fields.outcome,
    status: fields.status,
    answeredBy: fields.answered_by,
    fellBack: fields.fell_back === true,
    creditRefused: fields.credit_refused === true,
    own: fields.own_provider !== undefined,
  };
}

/** The status of a call OpenRouter refused for its model, or undefined for any other call. */
function refusedStatus(call: Call): number | undefined {
  return call.outcome === "error" && typeof call.status === "number" && REFUSED[call.status] !== undefined ? call.status : undefined;
}

export interface ModelWordsInput {
  /** The models the person named, by the edge's variable (`Settings.models`). */
  readonly models: Settings["models"];
  /** The image's carried settings, which name the background model's fallback. */
  readonly carried: Readonly<Partial<Record<string, string>>>;
}

/**
 * Reads the edge's output line by line and answers the sentence one calls for, at most one a line. Each finding is said the first time it holds and then
 * at most once every `REPEAT_MS` while it still does, with its count since the server started; nothing is kept across a restart.
 */
export class ModelWords {
  readonly #turns: string | undefined;
  readonly #background: string | undefined;
  readonly #fallback: string;
  readonly #now: () => number;
  /** Whether the named model answered a call of its own since the start: a model that answers is no misspelled one, whatever a later refusal says. */
  #turnsAnswered = false as boolean;
  #backgroundAnswered = false as boolean;
  readonly #count: Record<Finding, number> = { key: 0, credit: 0, turns: 0, background: 0, fallback: 0 };
  readonly #saidAt: Partial<Record<Finding, number>> = {};

  constructor(input: ModelWordsInput, now: () => number) {
    this.#turns = input.models.MODEL_ID;
    this.#background = input.models.BACKGROUND_MODEL_ID;
    this.#fallback = input.carried.BACKGROUND_FALLBACK_MODEL_ID ?? "the image's fallback model";
    this.#now = now;
  }

  read(line: string): string | undefined {
    const call = callOf(line);
    if (call === undefined || call.own) {
      return undefined;
    }
    // A line's status is its call's last answer: a 401 ends a call, as no route behind it holds another key.
    if (call.status === KEY_REFUSED) {
      return this.#found("key", () => true, keyRefused);
    }
    if (call.creditRefused) {
      return this.#found("credit", () => true, creditRefused);
    }
    if (call.purpose === "turn") {
      return this.#turn(call);
    }
    if (call.purpose === "background") {
      return this.#backgroundCall(call);
    }
    return undefined;
  }

  #turn(call: Call): string | undefined {
    const model = this.#turns;
    if (model === undefined) {
      return undefined;
    }
    // A turn that moved to its second route (`fell_back`) ended on that route's answer, which says nothing of the named model's.
    if (call.fellBack) {
      return undefined;
    }
    if (call.outcome === "done") {
      this.#turnsAnswered = true;
      return undefined;
    }
    const status = refusedStatus(call);
    if (status === undefined) {
      return undefined;
    }
    return this.#found(
      "turns",
      () => !this.#turnsAnswered,
      (count) => modelRefused("SYLO_MODEL", model, "calls", status, count),
    );
  }

  #backgroundCall(call: Call): string | undefined {
    const model = this.#background;
    if (model === undefined) {
      return undefined;
    }
    if (call.outcome === "done" && call.answeredBy === "primary") {
      this.#backgroundAnswered = true;
      return undefined;
    }
    // Only a call that listed the named model first and its fallback second is answered as `fallback`.
    if (call.outcome === "done" && call.answeredBy === "fallback") {
      return this.#found(
        "fallback",
        (count) => !this.#backgroundAnswered && count >= FALLBACK_CALLS,
        (count) => fallbackAnswered(model, this.#fallback, count),
      );
    }
    const status = refusedStatus(call);
    if (status === undefined) {
      return undefined;
    }
    return this.#found(
      "background",
      () => !this.#backgroundAnswered,
      (count) => modelRefused("SYLO_BACKGROUND_MODEL", model, "background calls", status, count),
    );
  }

  /** Counts a finding's call, and gives its words when it holds and was never said, or was said `REPEAT_MS` ago or longer. */
  #found(finding: Finding, holds: (count: number) => boolean, words: (count: number) => string): string | undefined {
    const count = this.#count[finding] + 1;
    this.#count[finding] = count;
    const now = this.#now();
    const said = this.#saidAt[finding];
    if (!holds(count) || (said !== undefined && now - said < REPEAT_MS)) {
      return undefined;
    }
    this.#saidAt[finding] = now;
    return `Warning: ${words(count)}`;
  }
}

function keyRefused(count: number): string {
  return (
    `OpenRouter refused the key in ${MODEL_KEY} (HTTP 401, which it gives for a key that is wrong, disabled or deleted), so no model answers. ` +
    `Make the container again with the right key (docker rm, then docker run). Calls refused since the server started: ${count}.`
  );
}

// OpenRouter's 402 covers a balance run out, a key's own credit limit used up, and a call that would cost more than the credit left can hold (its
// API reference, "Limits"): the words name all three, and the two things the owner can do.
function creditRefused(count: number): string {
  return (
    `OpenRouter refused calls made with the key in ${MODEL_KEY} for want of credit (HTTP 402, which it gives when the account's credit has run out, ` +
    "the key's own credit limit is used up, or the credit left can't cover what a call might cost). Add credit to the account on OpenRouter, or " +
    `raise the key's limit there. Calls refused since the server started: ${count}.`
  );
}

function modelRefused(setting: string, model: string, calls: string, status: number, count: number): string {
  return (
    `OpenRouter refused the ${calls} to ${setting} (${model}), and it has answered none since the server started. ` +
    `The last answer was ${REFUSED[status]}. Calls refused: ${count}.`
  );
}

function fallbackAnswered(model: string, fallback: string, count: number): string {
  return (
    `SYLO_BACKGROUND_MODEL (${model}) has answered no background call since the server started; the image's fallback (${fallback}) answered ` +
    `the ${count} that asked it first. OpenRouter may have no endpoint of it that takes these calls with zero data retention: check its providers ` +
    "on OpenRouter's list of models, or leave SYLO_BACKGROUND_MODEL unset for the image's model."
  );
}
