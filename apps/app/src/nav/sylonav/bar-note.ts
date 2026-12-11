/** What the bar says about a menu action that the bar itself does not show (pure; useBar.ts shows it above the bar). */
import { t } from "@lingui/core/macro";

import { appById } from "@/apps/registry";
import { displacedHint } from "@/nav/apps";
import type { Surface } from "@/nav/surface";

/** Said when a change cannot be taken yet: the record of the person's apps has not come in (the same words as Manage apps). */
export const appsLoading = () => t`Your apps are still loading. Try again in a moment.`;

/** The line for a Pin that gave a docked app's place up: who moved, in the record's words for it. */
export function pinNote(moved: string | undefined, surface: Surface): string | null {
  return moved === undefined ? null : displacedHint(appById(moved)?.name ?? moved, surface);
}
