// What a person may do with a Hub item, by what the Hub holds of it. One answer for every place that offers or answers it: the app's page (its Edit button),
// and `sylo skill inspect` (what your Sylo is told of the item it reads), so neither keeps a list of its own and the two cannot disagree.
//
// The rule is about source, not kind: Hub items are open to read, and the ones the Hub holds whole, pinned by hash, can be copied and changed as the person's
// own private version. A skill's or a soul's body is its whole source, and so is the bundle of an app that runs in a sandbox from the Hub (`runtime:
// "isolate"`). An app built into Sylo (its entry names the app it stands for, never a body of text or a bundle) has no source to copy, so there is nothing
// to edit.

import { plainTitle } from "./plain-title.ts";

/** The kinds of Hub item. */
export type HubItemKind = "skill" | "soul" | "app";

/** How an app from the Hub runs: in a sandbox on the person's Sylo, from a bundle the Hub holds. Absent for an app built into Sylo, and for any other kind. */
export type HubItemRuntime = "isolate";

/** What decides whether the Hub holds an item's source: its kind, and for an app how it runs. */
export interface HubItemShape {
  readonly kind: HubItemKind;
  readonly runtime?: HubItemRuntime | undefined;
}

/**
 * Whether an item can be copied and changed as the person's own: only an item whose whole source the Hub holds for the person to read, which is a skill's or a
 * soul's body or the bundle of an app that runs from the Hub. False for an app built into Sylo.
 */
export const isEditableHubItem = (item: HubItemShape): boolean => item.kind !== "app" || item.runtime === "isolate";

/** What your Sylo says when asked to edit what cannot be: plain, and the end of the matter. */
export const NOT_EDITABLE_LINE = "It is an app built into Sylo, so there is no copy to make and nothing to change.";

/**
 * A Hub item's name as two titles are compared: the words alone (the one washer of a title, `plainTitle`), in one case. The Hub's build refuses two entries
 * with one, so the name a person reads on a reference is never one of two.
 */
export const hubNameKey = (name: string): string => plainTitle(name).normalize("NFC").toLowerCase();
