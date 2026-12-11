import type { HubStatus } from "@sylo/protocol/client/apps";
import type { HubEntry } from "./catalogue";

/**
 * Where a page's "See full source" goes. An entry's `source` is signed into the Hub's index (hub spec, rule 10), and for every item of the catalogue it is the
 * folder of exactly that version in the public mirror (https://github.com/hypersonic-laboratories/sylo-hub-source; apps/hub/src/mirror-address.ts), so the link
 * opens the files the version was audited as. Only an address in the mirror is opened out: any other (an index signed before the mirror named the company's private
 * repository, which answers 404 to everyone outside it) shows the Hub's own page of the item's source instead (./HubSource.tsx), which always opens. Nothing here depends on remembering a private prefix.
 */
export const MIRROR_SOURCE = "https://github.com/hypersonic-laboratories/sylo-hub-source/tree/main/";

/** The public repository's own folder of community entries: the one place an entry's report opens (./catalogue.ts reads `report` only from here). */
export const REPORT_PREFIX = "https://github.com/hypersonic-laboratories/sylo-hub-source/blob/main/community/";

/** The address "See the report" opens: an address in the community folder of the public repository, and nothing else. */
export function reportLink(report: string | undefined): string | undefined {
  return report !== undefined && report.startsWith(REPORT_PREFIX) ? report : undefined;
}

/** The address "See full source" opens: an address in the public mirror, and nothing else (an address that is not there goes to the Hub's own page of the source). */
export function sourceLink(source: string): string | undefined {
  return source.startsWith(MIRROR_SOURCE) ? source : undefined;
}

/**
 * The version of an item the person holds, which is the index's version unless a Hub tool app of theirs runs an earlier one: the Sylo says which manifest it runs (apps
 * spec, rule 21; `status.manifest`), and the version whose manifest that is, of the index's own and of `isolate.past`, is the one installed. A held app names the
 * manifest it waits to run, so it, a soul and a skill, which keep no version on the device, stand at the index's version.
 */
export function installedVersion(entry: HubEntry, hub: HubStatus | undefined): number {
  const status = entry.kind === "app" ? hub?.[entry.app] : undefined;
  if (entry.kind !== "app" || entry.isolate === undefined || status === undefined || status.state === "held") {
    return entry.version;
  }
  const held = [{ version: entry.version, manifestHash: entry.isolate.manifestHash }, ...entry.isolate.past];
  return held.find((each) => each.manifestHash === status.manifest)?.version ?? entry.version;
}

/** The address of the folder of the version the person holds: the entry's own `source` with its `/v<n>` set to that version (the mirror keeps a folder for every accepted one). */
export function installedSource(entry: HubEntry, hub: HubStatus | undefined): string {
  const version = installedVersion(entry, hub);
  return version === entry.version ? entry.source : entry.source.replace(/\/v\d+$/, `/v${version}`);
}
