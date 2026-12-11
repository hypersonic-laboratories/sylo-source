/**
 * A block's words with their links. A link in a block opens as one in a reply's paragraph does (`openLink`): one open path for every surface that
 * shows words. What a block's own links may be is narrower (./blocks `blockSpans`: https and a domain name only); the ask before a page opens
 * (./ConfirmLink) is for a button or a Link component, whose words are a label written apart from the address (rule 269).
 *
 *   <LinkedText variant="subheadline">See https://example.com/a/long/path</LinkedText>   its words, the address a link
 *   <LinkedWords spans={blockSpans(text, 28)} variant="footnote" />                       spans already read (a table lays out by their words)
 */
import { useMemo } from "react";

import { useTheme } from "@/design";
import type { Span } from "@/fx/markdown";
import { renderSpans } from "@/fx/StreamingText";
import { Text, type TextProps } from "@/ui";

import { blockSpans } from "./blocks";

type WordsProps = Omit<TextProps, "children">;

/** Spans as one Text: a link in them is tappable and underlined in the link colour, as in a reply's paragraph. */
export function LinkedWords({ spans, ...text }: WordsProps & { spans: Span[] }) {
  const { colors } = useTheme();
  const linked = spans.some((span) => span.href !== undefined);
  // no link: plain words, as before, so nothing a block draws changes where there is nothing to tap
  if (!linked) return <Text {...text}>{spans.map((span) => span.text).join("")}</Text>;
  return <Text {...text}>{renderSpans(spans, { variant: text.variant ?? "body", color: text.color ?? "primary", colors })}</Text>;
}

/** A block's string as words with links in them. */
export function LinkedText({ children, compact = 0, ...text }: WordsProps & { children: string; compact?: number }) {
  const spans = useMemo(() => blockSpans(children, compact), [children, compact]);
  return <LinkedWords spans={spans} {...text} />;
}
