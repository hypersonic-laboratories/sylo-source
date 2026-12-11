/**
 * What a row's Hub app name is worked out from, without the Hub or a screen: the catalogue's names by app id, and when a row asks the Hub again. app-name.ts
 * (the store a row selects its name through, which reads the Hub) and its tests both take these from here, so a test never loads the Hub's own modules.
 */
import type { Catalogue } from "../hub/catalogue";

/** How long after the Hub failed to answer a row asks it again: a screen of rows that mount while the Hub is unavailable ask once, not once each. */
export const HUB_RETRY_MS = 30_000;

export type Names = {
  readonly names: ReadonlyMap<string, string>;
  /** The catalogue was read: no row asks again. */
  readonly loaded: boolean;
  /** A read is on its way. */
  readonly asking: boolean;
  /** When the Hub last had no catalogue to give. */
  readonly failedAt: number | undefined;
};

/** The names the catalogue gives its apps, by the id a source holds (`a-` and the app's id), and no others. */
export function hubAppNames(catalogue: Pick<Catalogue, "apps"> | undefined): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const entry of catalogue?.apps ?? []) {
    names.set(`a-${entry.app}`, entry.title);
  }
  return names;
}

/** Whether a row that mounts now asks the Hub: never while a read is on its way or once one has answered, and after a failure only when the pause is over. */
export function mayAskHub(state: Pick<Names, "loaded" | "asking" | "failedAt">, now: number): boolean {
  if (state.loaded || state.asking) return false;
  return state.failedAt === undefined || now - state.failedAt >= HUB_RETRY_MS;
}
