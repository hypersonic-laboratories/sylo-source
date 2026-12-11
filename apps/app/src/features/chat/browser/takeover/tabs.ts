/** What the tab strip of a Chrome shown as pictures says of its tabs (`TabStrip`), apart from how it is drawn. */

import { t } from "@lingui/core/macro";
import type { ViewTab } from "@sylo/protocol/box/view";

/** What a tab is called on the strip: its title, else where it is, else that it is new. */
export function tabName(tab: ViewTab): string {
  return tab.title.trim() !== "" ? tab.title.trim() : tab.host !== "" ? tab.host : t`New tab`;
}

/** Whether the strip is drawn: a window with a single tab has no other to choose. */
export function showsTabs(tabs: readonly ViewTab[] | undefined): tabs is readonly ViewTab[] {
  return tabs !== undefined && tabs.length > 1;
}
