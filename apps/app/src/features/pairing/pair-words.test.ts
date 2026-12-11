import { describe, expect, it, vi } from "vitest";

import { askingWords, handsAskingWords, webAskingWords } from "../../core/pairing/words.ts";
import { cardLines, computerNoun, endedAction, fitsPinned, HERE, lengthParts, lineOf, PAIR, PINNED_H, showingChoice } from "./pair-words";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("computerNoun", () => {
  it("names a Mac from a desktop webview's User-Agent", () => {
    expect(computerNoun("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)")).toBe("Mac");
  });
  it("names a Windows PC", () => {
    expect(computerNoun("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120.0")).toBe("PC");
  });
  it("calls anything else a computer", () => {
    expect(computerNoun("Mozilla/5.0 (X11; Linux x86_64)")).toBe("computer");
    expect(computerNoun("")).toBe("computer");
  });
});

describe("the words", () => {
  it("say the same thing on both sides for the same state", () => {
    expect(PAIR.show).toBe("Show a code");
    expect(PAIR.scan).toBe("Scan a code");
    expect(HERE.qr("Mac")).toBe("Scan with your phone to add this Mac");
  });
  it("never call Sylo an agent, assistant or bot", () => {
    const all = JSON.stringify([PAIR, HERE, HERE.qr("Mac"), HERE.adding("PC")]);
    expect(all).not.toMatch(/\b(agent|assistant|bot)\b/i);
  });
});

describe("under a code on show", () => {
  it("offers Scan instead where the device has a camera, and only that", () => {
    const scan = vi.fn();
    const type = vi.fn();
    const choice = showingChoice(scan, type);
    expect(choice.label).toBe("Scan instead");
    choice.onPress();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(type).not.toHaveBeenCalled();
  });
  it("offers Type a code where there is no camera (a Mac, a browser), opening the field", () => {
    const type = vi.fn();
    const choice = showingChoice(undefined, type);
    expect(choice.label).toBe("Type a code");
    expect(choice.hint).not.toMatch(/\b(agent|assistant|bot)\b|\u2014/i);
    choice.onPress();
    expect(type).toHaveBeenCalledTimes(1);
  });
});

describe("the approval card's lines", () => {
  it("drops the full stop of a line on its own, and only that", () => {
    expect(lineOf("It says it's “Chrome on macOS”.")).toBe("It says it's “Chrome on macOS”");
    expect(lineOf("Where it is isn't known.")).toBe("Where it is isn't known");
    expect(lineOf("No full stop")).toBe("No full stop");
  });

  it("splits a length into who it is for and how long, in two columns", () => {
    expect(lengthParts("Shared computer, 12 hours")).toEqual({ name: "Shared computer", time: "12 hours" });
    expect(lengthParts("My computer, 30 days")).toEqual({ name: "My computer", time: "30 days" });
    expect(lengthParts("Until you end it")).toEqual({ name: "Until you end it" });
  });
});

describe("the approval card", () => {
  it("always carries what it says it is, where it was seen and the warning, for every kind of ask", () => {
    const place = { city: "Mexico City", country: "MX" };
    for (const words of [webAskingWords("Chrome on macOS", place), askingWords("Pixel 9", place), handsAskingWords("Chrome on Mac", place)]) {
      const card = cardLines(words);
      expect(card.says.length).toBeGreaterThan(0);
      // the name is never drawn alone: the label that marks it as the asker's own word goes with it, and the whole sentence is what a screen reader says
      expect(card.claim.length).toBeGreaterThan(0);
      expect(card.says).toContain(card.name);
      // the name line keeps its quotes, so a label worded like the sheet's own still reads as the asker's claim
      expect(card.name).toMatch(/^“.+”$/u);
      expect(card.says.startsWith(card.claim)).toBe(true);
      expect(card.where.length).toBeGreaterThan(0);
      expect(card.warning).toBe(words.warning);
      expect(card.warning.length).toBeGreaterThan(20);
    }
  });

  it("draws every line of the card, so removing the warning from the sheet fails here", () => {
    const sheet = fs.readFileSync(new URL("./ApprovalSheet.tsx", import.meta.url), "utf8");
    for (const line of ["card.claim", "card.name", "card.where", "card.warning"]) {
      expect(sheet, line).toContain(`{${line}}`);
    }
    // the claimed name is heard as the claim, never as a fact; the warning is its own callout, read whole
    expect(sheet).toContain("accessibilityLabel={card.says}");
    expect(sheet).toContain("accessibilityLabel={card.warning}");
    // the card and its warning are drawn together on every kind of ask
    expect(sheet).toMatch(/<WhoCard words=\{words\} kind=\{kind\} \/>\s*<Warning words=\{words\} \/>/);
    // Approve's place comes only from the rule below
    expect(sheet).toContain("fitsPinned({");
  });
});

describe("a web login asked on onboarding's Approve your computer", () => {
  it("shows the same two lengths and the ending line as the approval sheet, so no length is granted unseen", () => {
    const page = fs.readFileSync(new URL("../onboarding/where/Approve.tsx", import.meta.url), "utf8");
    const sheet = fs.readFileSync(new URL("./ApprovalSheet.tsx", import.meta.url), "utf8");
    // the page draws the sheet's own choice, with the chosen one from the core and the pick going back to it
    expect(page).toContain('import { ComputerName, LengthChoice } from "@/features/pairing/ApprovalSheet"');
    // and asks which computer it is in the same words, the name going back to the core
    expect(page).toContain("<ComputerName value={state.computer");
    expect(page).toContain("onChange={state.nameComputer}");
    expect(sheet).toContain("<ComputerName value={view.computer");
    expect(page).toContain("<LengthChoice lengths={words.lengths} chosen={state.length}");
    expect(page).toContain("onChoose={state.choose}");
    expect(page).toContain("{words.ending}");
    // and the sheet draws it from the same component, My computer first, with the ending as the choice's note
    expect(sheet).toContain("<LengthChoice lengths={lengths.lengths}");
    expect(sheet).toContain("note={lengths.ending}");
    expect(sheet).toContain('const LENGTHS: readonly WebLength[] = ["mine", "shared"]');
  });
});

describe("where Approve may be pinned", () => {
  const page = { bodyH: 400, top: 40, bottom: 20, height: 800, wide: false };
  it("pins Approve only when every word fits above it", () => {
    expect(fitsPinned(page)).toBe(true);
    // 400 + 40 + 24 + 132 + 20 = 616 fits in 800; a page as tall as the room does not
    expect(fitsPinned({ ...page, bodyH: 800 - 40 - 24 - PINNED_H - 20 })).toBe(true);
    expect(fitsPinned({ ...page, bodyH: 800 - 40 - 24 - PINNED_H - 20 + 1 })).toBe(false);
  });
  it("never pins a wide window, an unmeasured page or a page with large text", () => {
    expect(fitsPinned({ ...page, wide: true })).toBe(false);
    expect(fitsPinned({ ...page, bodyH: undefined })).toBe(false);
    expect(fitsPinned({ ...page, height: 500 })).toBe(false);
  });
  it("keeps a floor under the buttons when the device has no bottom inset", () => {
    expect(fitsPinned({ ...page, bottom: 0, bodyH: 800 - 40 - 24 - PINNED_H - 16 })).toBe(true);
    expect(fitsPinned({ ...page, bottom: 0, bodyH: 800 - 40 - 24 - PINNED_H - 15 })).toBe(false);
  });
});

describe("what an ended pairing's main button does", () => {
  it("opens Devices for a fifth computer, where one can be removed, and starts again for any other ending", () => {
    expect(endedAction("web_limit", true)).toBe("devices");
    expect(PAIR.openDevices).toBe("Open Devices");
    expect(endedAction("web_limit", false)).toBe("again");
    expect(endedAction("expired", true)).toBe("again");
    expect(endedAction(undefined, true)).toBe("again");
  });
});
