// The device's check of a consent URL before it opens one (connectors spec, rules 16 and 72; client protocol, rule 106): the provider's
// authorization endpoint as this build's own provider table lists it, sending the code only to the callback of the edge this build connects
// to; or, for a connector this build lets connect through Composio, a Connect Link on the origin this build lists. Whatever your Sylo sent, a
// URL that fails is never opened.

import { connectorOf } from "@sylo/connectors/catalogue-entry";
import { COMPOSIO_CONNECT_ORIGIN, checkConnectLink, checkConsent } from "@sylo/connectors/consent";

export type ConsentProblem = "unknown_provider" | "wrong_endpoint" | "wrong_redirect";

/** The check itself, given the endpoint and callback this build holds: what the spec's vectors exercise (operation `check_consent`). */
export function consentCheck(input: { readonly authorize: string; readonly callback: string; readonly url: string }): ConsentProblem | undefined {
  const checked = checkConsent(input);
  return checked.ok ? undefined : checked.code;
}

/** The Connect Link check, given the origin this build lists: what the spec's vectors exercise (operation `check_connect_link`). */
export function connectLinkCheck(input: { readonly origin: string; readonly url: string }): ConsentProblem | undefined {
  const checked = checkConnectLink(input);
  return checked.ok ? undefined : checked.code;
}

/**
 * Why `url` mustn't be opened for `provider`, or undefined when it may: a connector this build doesn't list is never opened. A URL on
 * Composio's Connect Link origin is checked as a link, only for a connector whose entry has a Composio binding; any other as our own
 * client's consent URL, only for one with a native definition.
 */
export function consentProblem(provider: string, url: string, callback: string): ConsentProblem | undefined {
  // The table first, then this build's own catalogue: a row its build lacks is never opened (connectors rule 72).
  const entry = connectorOf(provider);
  if (entry === undefined) {
    return "unknown_provider";
  }
  if (entry.composio !== undefined && url.startsWith(`${COMPOSIO_CONNECT_ORIGIN}/`)) {
    return connectLinkCheck({ origin: COMPOSIO_CONNECT_ORIGIN, url });
  }
  return entry.native === undefined ? "wrong_endpoint" : consentCheck({ authorize: entry.native.authorize, callback, url });
}
