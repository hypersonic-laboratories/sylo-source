// The pictures a tool gave back in a Remote thread (`AssistantItem.pictures`) are drawn by AssistantTurn under the work ledger and over the turn's words, and they are never
// part of the ledger: a ledger that is folded away (the default, `tools` off) or open leaves them where they are, and a turn of pictures alone is a whole bubble. AssistantTurn
// needs the whole chat's stores to draw, so this holds its source to that order, as the guards beside it do (../apps/code/thread-is-chat.guard.test.ts).
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { readFileSync } from "../../ui/headlessChrome";

const messages = readFileSync(filePathOf(new URL("./Messages.tsx", import.meta.url)), "utf8");
const at = (piece: string): number => {
  const found = messages.indexOf(piece);
  expect(found, piece).toBeGreaterThan(-1);
  return found;
};

describe("a turn's pictures in AssistantTurn", () => {
  it("are drawn after the ledger and before the words, as the turn's own tiles", () => {
    const ledger = at("<WorkLedger\n");
    const pictures = at('<AttachmentsBlock refs={turn.pictures} side="them" />');
    const words = at("<View ref={wordsRef}");
    expect(ledger).toBeLessThan(pictures);
    expect(pictures).toBeLessThan(words);
  });

  it("are not inside the ledger, so folding it away does not take them", () => {
    const ledgerEnd = at("onUnfold={(dy) => setFlip");
    const pictures = at('<AttachmentsBlock refs={turn.pictures} side="them" />');
    expect(ledgerEnd).toBeLessThan(pictures);
    expect(messages).not.toMatch(/<WorkLedger[^>]*pictures/);
    // the ledger itself draws no tile of them
    const ledgerFile = readFileSync(filePathOf(new URL("./WorkLedger.tsx", import.meta.url)), "utf8");
    expect(ledgerFile).not.toContain("turn.pictures");
  });

  it("count as something above the words, so a turn of pictures alone is a bubble and its words keep their place", () => {
    expect(messages).toContain("const pictured = !!turn.pictures?.length || !!turn.galleries?.length;");
    expect(messages).toMatch(/const beforeWords = turn\.steps\.length > 0 \|\| pictured \|\|/);
    expect(messages).toMatch(/const above = !!turn\.text \|\| beforeWords;/);
  });

  it("draw what a SendUserFile call handed over as a grid of its own with its caption, in the same place", () => {
    const ledger = at("<WorkLedger\n");
    const gallery = at('<AttachmentsBlock refs={gallery.pictures} side="them" caption={gallery.caption} threeUp />');
    const words = at("<View ref={wordsRef}");
    expect(ledger).toBeLessThan(gallery);
    expect(gallery).toBeLessThan(words);
    // one grid for each call: the viewer pages across that call's pictures only
    expect(messages).toContain("turn.galleries?.map((gallery, i) => (");
    expect(messages).toContain("<View key={gallery.key}");
  });

  it("keep a gallery's caption as wide as the message's column, not the grid's, as in Sylo RS", () => {
    const block = readFileSync(filePathOf(new URL("./attachments/AttachmentsBlock.tsx", import.meta.url)), "utf8");
    const caption = block.slice(block.indexOf("said === undefined"), block.indexOf("files.map"));
    expect(caption).toContain("<Text");
    expect(caption).not.toMatch(/style=|maxWidth|GALLERY_W/);
    expect(block).not.toMatch(/caption:\s*\{[^}]*maxWidth/);
  });
});
