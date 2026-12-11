/**
 * The sample chat's receipt ("Added to Mepedia · Undo · View"), as the capsule draws it (./receipt): what a "Remember that …" turn of
 * the sample-data build kept, on your sample page or in Your ways. Undo takes it back out of the sample store and the receipt says so;
 * View opens where it went. Its words are the sample chat's own, as they were before the capsule drew a live receipt too.
 */
import type { AssistantItem } from "../store";
import type { ReceiptView } from "./receipt";

type Kept = NonNullable<AssistantItem["kept"]>;

export function sampleView(kept: Kept, name: string): ReceiptView {
  const off = !!kept.undone;
  const ways = kept.place === "ways";
  const added = ways ? "Added to your ways" : "Added to Mepedia";
  const removed = ways ? "Taken out of your ways" : "Taken off your page";
  return {
    mark: off ? "minus" : "plus",
    quiet: off,
    title: off ? removed : added,
    acts: off
      ? []
      : [
          { key: "undo", label: "Undo", hint: ways ? "Takes it out of your ways" : "Takes it off your page in Mepedia" },
          { key: "view", label: "View", hint: ways ? `Opens it in Your ways, on ${name}’s page` : "Opens your page in Mepedia at this line" },
        ],
    label: off ? removed : `${added}: ${kept.text}`,
    reading: off ? "off" : "kept",
  };
}
