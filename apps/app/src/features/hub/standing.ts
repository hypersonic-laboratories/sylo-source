/**
 * How a Hub tool app the person added stands for the page that shows it (client protocol, rule 837; apps spec, rule 21). `held` apps wait on the person: if the
 * page shows the manifest their Sylo now reads, one tap updates it (`update`); if the page shows another, this device is behind their Sylo and can only say so
 * (`behind`). Everything else, an app not added included, is `ok`.
 */
import { t } from "@lingui/core/macro";
import type { HubStatus } from "@sylo/protocol/client/apps";
import { amount } from "@/features/settings/amount";

export type Standing = "ok" | "update" | "behind";

export function standingOf(
  entry: { readonly app: string; readonly isolate?: { readonly manifestHash: string } | undefined },
  hub: HubStatus | undefined,
): Standing {
  const now = hub?.[entry.app];
  if (entry.isolate === undefined || now === undefined || now.state !== "held") {
    return "ok";
  }
  return now.manifest === entry.isolate.manifestHash ? "update" : "behind";
}

/** How an added Hub tool app stands on the person's Sylo, with the Sparks its work cost where it says (client protocol, rule 837); none for any other app or where nothing is said. */
export function statusOf(entry: { readonly app: string; readonly isolate?: unknown }, hub: HubStatus | undefined): HubStatus[string] | undefined {
  return entry.isolate === undefined ? undefined : hub?.[entry.app];
}

/** The tone of the line that says how an app stands: green while it runs, caution once it is paused, since a spent day is not good news. */
export function standingTone(state: HubStatus[string]["state"]): "success" | "warning" {
  return state === "paused" ? "warning" : "success";
}

/** Sparks as the page says them, in the units Plan & Sparks uses: "980K Sparks", "2.5M Sparks", with a no-break space before the word. */
export function sparksWords(sparks: number): string {
  const n = amount(sparks);
  return t`${n}\u00a0Sparks`;
}

/** The line under how an app stands, where there is one: what to do about a held app, and why a failing or off one is not running well. */
export function standingNote(state: HubStatus[string]["state"], waiting: Standing): "held" | "behind" | "failing" | "off" | undefined {
  if (state === "held") {
    return waiting === "update" ? "held" : "behind";
  }
  return state === "failing" || state === "off" ? state : undefined;
}
