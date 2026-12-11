/**
 * Which rows of the catalogue connect, and the provider the connect sheet draws for one (connectors spec, rules 132 to 137; client protocol, rule 1144).
 * Words and data only, so it is tested without a screen.
 */
import { catalogueRow } from "@sylo/connectors/catalogue";
import { authOf } from "@sylo/connectors/catalogue-entry";
import type { ConnectorProvider } from "../source";
import type { CatalogueApp } from "./catalogue";

/** What of the catalogue this deployment connects, as your Sylo's `connectors` frame says (absent: none). */
export type CatalogueOfferState = { readonly access: readonly string[]; readonly off: readonly string[] };

/**
 * Whether a row's Connect shows: this build's catalogue has it with a sign-in kind your Sylo connects, and its id is not switched off. A row this build lacks is never
 * opened (the spec's rule 72), and a kind this build does not connect (a pasted key, an app of ours) is listed as not available yet.
 */
export function connectable(app: Pick<CatalogueApp, "connector" | "access">, offer: CatalogueOfferState | undefined): boolean {
  if (offer === undefined || app.access === "key" || app.access === "own" || offer.off.includes(app.connector)) {
    return false;
  }
  return offer.access.includes(app.access);
}

/** The provider the connect sheet draws for a catalogue row's connector id, or undefined for an id the catalogue does not have or cannot connect. */
export function catalogueProvider(connector: string): ConnectorProvider | undefined {
  const row = catalogueRow(connector);
  const auth = row === undefined ? undefined : authOf(row);
  if (row === undefined || auth === undefined) {
    return undefined;
  }
  // Composio's own app and an MCP server's open registration both show Composio's name on the provider's page, which the sheet says before it opens.
  return {
    id: connector,
    name: row.name,
    levels: ["read", "act"],
    revokes: true,
    mail: false,
    backend: "composio",
    namesComposio: auth === "managed" || auth === "open",
  };
}
