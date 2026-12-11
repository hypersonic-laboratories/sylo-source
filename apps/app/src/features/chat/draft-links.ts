/**
 * The web addresses in what is being written, by the detection the thread's own words use (fx/markdown `linkRanges`). The composer's field is
 * uncontrolled and typing never wakes React, so the field paints them in its own words without it: on the web a layer behind the transparent
 * words colours each address as a link (./DraftLinkPaint.web.tsx), read from the field's text on every change by `draftParts`. A phone's field
 * keeps its words plain (its native input draws no styled spans without becoming a controlled field).
 */
import { linkRanges } from "../../fx/markdown";

export type DraftPart = { readonly text: string; readonly link: boolean };

/**
 * `text` cut into its plain words and its web addresses, in order, so that joined they are exactly `text`. A phone number or a mail address in it is only words.
 * `[label](address)` is one link as written. An empty cut is never returned.
 */
export function draftParts(text: string): DraftPart[] {
  const parts: DraftPart[] = [];
  let at = 0;
  for (const range of linkRanges(text)) {
    if (!/^https?:\/\//i.test(range.href)) continue;
    if (range.start > at) parts.push({ text: text.slice(at, range.start), link: false });
    parts.push({ text: text.slice(range.start, range.end), link: true });
    at = range.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), link: false });
  return parts;
}

/** Whether `parts` holds a link: the field's own words are drawn only then, over the layer that colours them. */
export const hasLink = (parts: readonly DraftPart[]): boolean => parts.some((p) => p.link);
