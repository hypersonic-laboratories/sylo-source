/**
 * The cards' scenarios, by area: each area's file owns its routes (which message starts which
 * errand) and its named scenarios (what dev states and the lab play).
 *
 *   cardScenarioFor('Email Priya the travel expenses')   // the email draft errand, or null
 *   CARD_SCENARIOS.refund()                               // a named scenario
 */
import type { Scenario } from "../events";
import * as artifacts from "./artifacts";
import * as browser from "./browser";
import * as errands from "./errands";
import * as phone from "./phone";
import * as places from "./places";
import * as requests from "./requests";
import type { CardRoute } from "./route";
import * as stays from "./stays";
import * as weather from "./weather";

export type { CardRoute } from "./route";

// the cross-family errands first: their words are the most specific ("Get my refund from Air Canada");
// then the options, the weather and the phone's drafts ("Book Pátio do Rio." is a stay, before any
// older "book …" route; "Call the dentist and move my cleaning" is a call, before the calendar's)
export const CARD_ROUTES: CardRoute[] = [
  ...errands.ROUTES,
  ...stays.ROUTES,
  ...places.ROUTES,
  ...phone.ROUTES,
  ...weather.ROUTES,
  ...browser.ROUTES,
  ...artifacts.ROUTES,
  ...requests.ROUTES,
];

export const CARD_SCENARIOS: Record<string, () => Scenario> = {
  ...browser.SCENARIOS,
  ...artifacts.SCENARIOS,
  ...requests.SCENARIOS,
  ...errands.SCENARIOS,
  ...stays.SCENARIOS,
  ...places.SCENARIOS,
  ...weather.SCENARIOS,
  ...phone.SCENARIOS,
};

export function cardScenarioFor(text: string): Scenario | null {
  const route = CARD_ROUTES.find((r) => r.test(text));
  return route ? route.build(text) : null;
}
