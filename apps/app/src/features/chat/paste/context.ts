/**
 * What the conversation says of a reply from another AI app being on its way: whether an Import card is in it (the guided start's, or one
 * your Sylo wrote), read as the app draws any block (client protocol, rules 265 to 276).
 */
import { findUiBlocks, validateUiBlock } from "@sylo/protocol/client/ui";

/** How far back the check looks: the card is in the recent conversation, not its start. */
const RECENT = 40;

/** Whether one of the last messages of `items` holds an `Import()` card that reads as one. */
export function importCardShown(items: readonly { kind: string; text?: string }[]): boolean {
  for (const item of items.slice(-RECENT)) {
    if (item.kind !== "assistant" || item.text === undefined || !item.text.includes("Import")) continue;
    for (const span of findUiBlocks(item.text)) {
      const read = validateUiBlock(span.body);
      if (read.kind === "ui" && JSON.stringify(read.root).includes('"type":"Import"')) return true;
    }
  }
  return false;
}
