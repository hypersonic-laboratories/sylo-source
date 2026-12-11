import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// The cards in the thread draw live only for the messages the list says are on screen (./ui/card-live). If the list stops publishing them, `visible` stays
// empty, every inline map goes blank and no brief moves, and nothing else fails: so each list is held to publishing the ids of its viewable items.
describe.each(["Transcript.tsx", "Transcript.web.tsx"])("%s publishes the visible messages to the cards", (file) => {
  const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");

  it("sends the message id of each viewable item when viewability changes", () => {
    expect(src).toContain('import { publishVisibleMessages } from "./ui/card-live";');
    const viewable = src.slice(src.indexOf("onViewableItemsChanged="), src.indexOf("onViewableItemsChanged=") + 400);
    expect(viewable).toMatch(/publishVisibleMessages\(viewableItems\.map\(\(v\) => messageIdOf\(v\.item as ChatItem\)\)\);/);
  });

  it("starts with an empty set while mounted and hands the cards back to live when it goes away", () => {
    expect(src).toMatch(/publishVisibleMessages\(\[\]\);\s*return \(\) => publishVisibleMessages\(null\);/);
  });
});
