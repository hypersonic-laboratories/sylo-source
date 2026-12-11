/**
 * What an update of an app from the Hub says it asks for beyond what the person allowed (client protocol rule 1087, capability `pod_app_update`): one plain line for each thing, and the
 * set of capabilities the person's Update allows (the ones held and the ones the update adds). The update waits on the person's Sylo; the installed version keeps running.
 */
import { t } from "@lingui/core/macro";
import type { AppGrantsFrame } from "@sylo/protocol/client/frames";
import type { UpdateAdd } from "@sylo/protocol/client/pod-bundles";

import { capabilityLabel } from "./index";

/** One add as a line a person reads. */
export function addLine(add: UpdateAdd): string {
  const what = add.what;
  const to = add.to ?? "";
  const origin = to.replace(/^https:\/\//u, "");
  switch (add.kind) {
    case "use": {
      const label = capabilityLabel(what);
      return t`Use: ${label}`;
    }
    case "reach": {
      const site = what.replace(/^https:\/\//u, "");
      return t`Reach ${site}`;
    }
    case "key":
      return t`Send your ${what} key to ${origin}`;
    case "keyin":
      return to === "json" ? t`Put your ${what} key in the data it sends` : t`Put your ${what} key in the body of what it sends`;
    case "run": {
      // the edge says when as "every 6h" or "at 08:00, 12:00"
      const when = to.replace(/^(?:every|at) /u, "");
      return to.startsWith("at ") ? t`Run ${what} at ${when}` : t`Run ${what} every ${when}`;
    }
  }
}

/** The whole set an Update allows: what the app holds now and each capability the update adds, so nothing the person had is taken back and nothing else is allowed. */
export function capabilitiesAfter(held: AppGrantsFrame["apps"][number] | undefined, adds: readonly UpdateAdd[]): string[] {
  return [...new Set([...(held?.capabilities ?? []), ...adds.filter((add) => add.kind === "use").map((add) => add.what)])];
}
