/**
 * What an item's page says is inside it, in a sentence or two of plain words: pure, so each kind's is tested as it is. Never its code or its text: those are one
 * tap away at "See full source", where the item's own folder of the public mirror opens.
 */
import type { HubEntry } from "./catalogue";
import { HUB_LINES } from "./words";

const sentence = (text: string): string => {
  const plain = text.trim().replace(/[.!?]+$/, "");
  return plain === "" ? "" : `${plain}.`;
};

export function insideLines(entry: HubEntry): string[] {
  if (entry.kind === "app") {
    // an app built into Sylo says so; a tool app says what it does and what it runs in
    if (entry.isolate === undefined)
      return [entry.author === undefined ? HUB_LINES.insideApp : HUB_LINES.insideCommunity(entry.author, entry.review ?? "checked")];
    return [sentence(entry.abilities[0] ?? entry.subtitle), HUB_LINES.insideSandbox(HUB_LINES.kilobytes(entry.isolate.bytes))].filter((line) => line !== "");
  }
  if (entry.kind === "soul") return [HUB_LINES.insideSoul];
  return entry.files.length === 0 ? [HUB_LINES.insideSkill] : [HUB_LINES.insideSkill, HUB_LINES.insideSkillFiles(entry.files.length)];
}
