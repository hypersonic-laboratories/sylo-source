// A Markdown document your Sylo wrote, opened in the Drive, is drawn as Markdown (headings, lists, rules), as the same file kept as a file is. The
// Drive's body for it is a flat run of plain words (the face's): drawing that ran every heading into one paragraph, the "broken preview" beside the
// file's good one.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { describe, expect, it, vi } from "vitest";

import { asksForBody, excerptIsWhole, markdownSource } from "./markdown-reading";
import { itemFromDocument } from "./stored";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const WORDS = "# Heading 1 (largest)\n\n## Heading 2\n\n---\n\n### Font sizes\n\nMarkdown itself has no size syntax.\n";
const ref = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({
  id: "CCCCCCCCCCCCCCCCCCCCCC",
  kind: "document",
  format: "md",
  title: "Markdown Headers and Font Sizes",
  version: 1,
  state: "ready",
  excerpt: WORDS,
  bytes: new TextEncoder().encode(WORDS).length,
  at: "2026-11-07T16:56:00.000Z",
  changedAt: "2026-11-07T16:56:00.000Z",
  kept: false,
  ...over,
});

describe("a Markdown document your Sylo wrote, opened in the Drive", () => {
  it("is drawn from its Markdown, not from the Drive's flat plain words", () => {
    const item = itemFromDocument(ref());
    expect(item.document.format).toBe("Markdown");
    // the list's body is the plain words the face uses: no heading marks left to draw
    expect(item.document.body).not.toContain("#");
    expect(markdownSource(item, undefined)).toBe(WORDS);
    expect(markdownSource(item, undefined)).toContain("## Heading 2");
  });

  it("asks for nothing more when its excerpt is all of it, and for the rest when it is not", () => {
    const whole = itemFromDocument(ref());
    expect(excerptIsWhole(whole)).toBe(true);
    expect(asksForBody(whole, false, false)).toBe(false);
    const long = itemFromDocument(ref({ bytes: 9000 }));
    expect(excerptIsWhole(long)).toBe(false);
    expect(asksForBody(long, false, false)).toBe(true);
    // folded into a pane it asks for nothing: a selection is not an opening
    expect(asksForBody(long, true, false)).toBe(false);
  });

  it("draws the whole text once it is here", () => {
    const long = itemFromDocument(ref({ bytes: 9000 }));
    expect(markdownSource(long, `${WORDS}\n## More\n`)).toContain("## More");
  });

  it("is a page asked for in full as before", () => {
    expect(asksForBody(itemFromDocument(ref()), false, true)).toBe(true);
  });
});
