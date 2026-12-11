/**
 * What a Hub page can ask of your Sylo about the item it shows: "Audit" (read it and tell me what it does and what concerns you) and "Edit" (make me my own
 * private copy and change it with me; offered only for an item whose source the Hub holds). Like Ideas' "Let's do it" and the feed's "Discuss", Chat comes forward with the request ready in the composer and the
 * item over it as what the message is about. Nothing is sent. The message is the person's plain words and the item over it, nothing more: what the Audit and the
 * copy ask of your Sylo is written by the loop from what it finds the item to be (packages/loop/src/hub-item.ts), never by text a message carries.
 */
import { isEditableHubItem } from "@sylo/protocol/client/hub-item";

import { openInChat } from "@/features/things/handoff";

import type { HubEntry } from "./catalogue";
import { HUB_LINES } from "./words";

type Item = Pick<HubEntry, "title" | "kind" | "id"> & {
  /** Present on an app that runs from a bundle the Hub holds (a Hub tool app); absent on one built into Sylo. */
  readonly isolate?: object | undefined;
};

/** What the reference over the composer says, and every screen draws for it: the item's name and nothing else. */
export const itemLabel = (entry: Item): string => entry.title;

/**
 * What the message carries after the name on the wire, "skill: book-a-table", never drawn: the loop finds the item by this id and by nothing else, an edge or a
 * Sylo at home of any version reads it the same way, and so no order of release is needed.
 */
export const itemKey = (entry: Item): string => `${entry.kind}: ${entry.id}`;

// the chat is an app of the same shell: the Hub stays where it is, in the bar's slot, and the chat comes forward with the words
const askAbout = (entry: Item, text: string): void => openInChat(text, { kind: "hub", label: itemLabel(entry), key: itemKey(entry) });

export const auditThis = (entry: Item): void => askAbout(entry, HUB_LINES.auditAsk(entry.title));

/** Whether the page offers Edit for this item: the protocol's one answer by whether the Hub holds its source (an app built into Sylo has no copy to make). */
export const canEdit = (entry: Item): boolean => isEditableHubItem({ kind: entry.kind, runtime: entry.isolate === undefined ? undefined : "isolate" });

/** Edit's request, for an item whose source the Hub holds; for any other it does nothing, so no route from the page can ask for a copy of what has none. */
export const editThis = (entry: Item): void => {
  if (canEdit(entry)) askAbout(entry, HUB_LINES.editAsk(entry.title));
};
