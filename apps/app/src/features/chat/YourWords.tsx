/**
 * Your own words in your bubble, with the addresses in them as links: the same detection the reply's paragraphs use (fx/markdown `linkSpans`),
 * opened the same way (`openLink`), in the bubble's own ink so they read on its colour.
 */
import type { StyleProp, TextStyle } from "react-native";

import { useTheme } from "@/design";
import { linkSpans } from "@/fx/markdown";
import { renderSpans } from "@/fx/StreamingText";
import { BubbleWords } from "./BubbleParts";
import { bubbleInk } from "./bubble-style";

export function YourWords({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme();
  const spans = linkSpans(text);
  const ink = bubbleInk(colors);
  return (
    <BubbleWords side="me" style={style}>
      {spans.some((span) => span.href !== undefined) ? renderSpans(spans, { variant: "body", color: "primary", colors, linkColor: ink }) : text}
    </BubbleWords>
  );
}
