// Which model answered a call, as a code for its log line and the person's record: the provider's own name for the model is compared here and never logged.
import type { ModelConfig } from "./config.ts";

/**
 * Whose words a call's reply holds. `primary`: the model the call asked, Sylo's. `fallback`: one behind it, a turn's second route, a background request's second
 * listed model, or any of Sylo's in place of the person's own. `own`: the person's own model. `other`: the reply names a model that is none of these.
 * `unknown`: the reply names no model, two models, or one that can't be told apart, or a home's gateway chose it. `none`: the call failed with nothing of a reply come.
 */
export type AnsweredBy = "primary" | "fallback" | "own" | "other" | "unknown" | "none";

/** What a model id may carry past its name: the variant after a colon, and a snapshot's date (0528, 250528, 20250528, 2025-05-28) with its leading dash. */
const DATED = /-(?:20\d\d-?|\d\d)?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\d|3[01])$/;

interface ModelName {
  readonly base: string;
  readonly date: string;
  readonly variant: string;
}

function nameOf(id: string): ModelName {
  const [name = "", variant = ""] = id.toLowerCase().split(/:(.*)/s);
  const base = name.replace(DATED, "");
  return { base, date: name.slice(base.length).replaceAll("-", ""), variant };
}

/** Whether two ids name one model, each with or without its date and its variant: two dates must be the same day's (1017, 20261017), two variants the same. */
function sameModel(one: ModelName, two: ModelName): boolean {
  const dates = one.date.endsWith(two.date) || two.date.endsWith(one.date);
  return one.base === two.base && dates && (one.variant === "" || two.variant === "" || one.variant === two.variant);
}

/**
 * Which model one reply came from, by the name it gave (`named`; `renamed`: it gave two), on the route that made its request: a route past the call's `first` is a
 * fallback, whatever its model is called. `failed`: the reply did not come whole.
 */
export function answeredBy(reply: {
  readonly first: ModelConfig;
  readonly route: ModelConfig;
  readonly named: string | undefined;
  readonly renamed: boolean;
  readonly nothing: boolean;
}): AnsweredBy {
  const { first, route, named, renamed, nothing } = reply;
  if (named === undefined) {
    return nothing ? "none" : "unknown";
  }
  // A home's request names a role, and the gateway picks the model and its fallback.
  if (renamed || route.gateway !== undefined) {
    return "unknown";
  }
  return routed(route, nameOf(named), route === first);
}

/** Which of a route's models has the name. */
function routed(route: ModelConfig, name: ModelName, first: boolean): AnsweredBy {
  const is = (id: string | undefined): boolean => id !== undefined && sameModel(nameOf(id), name);
  const listed = is(route.fallbackModel === route.model ? undefined : route.fallbackModel);
  if (!is(route.model)) {
    return listed || is(route.fallback?.model) ? "fallback" : "other";
  }
  // A request that lists two models the name could be of says nothing of which: not even by an id written as listed, as either may be named with or without its date.
  if (listed) {
    return "unknown";
  }
  const asked = route.own === undefined ? "primary" : "own";
  return first ? asked : "fallback";
}

/** Whose words a message holds when the words of one reply (`shown`) go on in another's (`next`): one model's when both are, else a fallback's if either is, else not told. */
export function joined(shown: AnsweredBy, next: AnsweredBy): AnsweredBy {
  if (shown === next) {
    return shown;
  }
  return shown === "fallback" || next === "fallback" ? "fallback" : "unknown";
}
