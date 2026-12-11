import { describe, expect, it } from "vitest";

import { REPLIES } from "@/features/chat/ui/reply-format-fixtures";
import { holdBackLink } from "@/features/chat/ui/source-chips";

import { type Block, type ParsedBlocks, parseBlocksFrom, wholeWords } from "./markdown";
import { shapeReply } from "./reply-shape";

const fx = REPLIES;
const hrefs = (blocks: Block[]) => blocks.flatMap((b) => ("spans" in b ? b.spans.filter((s) => s.href !== undefined) : []));

/** The reply streamed in 7-character chunks as StreamingText reads it: the shape after each. */
function stream(md: string) {
  let parsed: ParsedBlocks | null = null;
  let prev: Block[] = [];
  const frames: { shape: ReturnType<typeof shapeReply>; changed: number; parsedChanged: number }[] = [];
  let before: Block[] = [];
  for (let n = 7; n <= md.length + 6; n += 7) {
    parsed = parseBlocksFrom(parsed, holdBackLink(wholeWords(md.slice(0, n))));
    const shape = shapeReply(parsed.blocks, n < md.length, false);
    frames.push({ shape, changed: shape.shown.filter((b, i) => prev[i] !== b).length, parsedChanged: parsed.blocks.filter((b, i) => before[i] !== b).length });
    prev = shape.shown;
    before = parsed.blocks;
  }
  return frames;
}

describe("a streamed reply", () => {
  for (const [name, md] of Object.entries({ long: fx.now?.long ?? "", howto: fx.now?.howto ?? "", v2b: fx.v2b?.long ?? "" })) {
    it(`never shifts the blocks above, at any chunk (${name})`, () => {
      let shown = 0;
      for (const { shape } of stream(md)) {
        // blocks already drawn are only ever added to (a dropped link's own paragraph is the one allowed to vanish before it was drawn)
        expect(shape.shown.length).toBeGreaterThanOrEqual(shown - 1);
        shown = shape.shown.length;
      }
    });
    it(`re-draws no more blocks per chunk than the parse itself changes (${name})`, () => {
      for (const { changed, parsedChanged } of stream(md).slice(1)) expect(changed).toBeLessThanOrEqual(parsedChanged);
    });
  }
  it("leaves an inline link in the words and makes the pill from the closing Sources paragraph only", () => {
    const shape = shapeReply(parseBlocksFrom(null, "See [the guide](https://example.com/g).\n\n[B](https://b.example.com/y)").blocks, false, false);
    expect(hrefs(shape.shown).map((s) => s.href)).toEqual(["https://example.com/g"]);
    expect(shape.run?.sources.map((s) => s.href)).toEqual(["https://b.example.com/y"]);
    expect(shapeReply(parseBlocksFrom(null, "See [the guide](https://example.com/g).").blocks, false, false).run).toBeNull();
  });
  it("splits nothing it streamed in, and a whole mount of the same words splits", () => {
    const wall = "This is a sentence that runs on for a while. ".repeat(15).trim();
    const parsed = parseBlocksFrom(null, wall);
    expect(shapeReply(parsed.blocks, false, false).shown).toHaveLength(1);
    expect(shapeReply(parsed.blocks, false, true).shown.length).toBeGreaterThanOrEqual(3);
  });
});
