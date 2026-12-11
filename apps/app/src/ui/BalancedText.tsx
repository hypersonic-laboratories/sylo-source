/**
 * BalancedText: a title whose lines come out even, so a language with no spaces (Japanese, Chinese) never leaves one character alone on its
 * last line, and no language needs a list of words to do it.
 *
 *   <BalancedText variant="headline" accessibilityRole="header">{title}</BalancedText>
 *
 * - Web: the browser's own `text-wrap: balance`.
 * - Android: the platform's `balanced` break strategy.
 * - iOS has none: the text is laid out once, and a stranded last line (`balancedWidth`) narrows it to its even share, widened a little
 *   at a time if that makes it a line longer.
 */
import { useState } from "react";
import { type NativeSyntheticEvent, Platform, type TextLayoutEventData, type TextStyle } from "react-native";

import { Text, type TextProps } from "./Text";
import { balancedWidth } from "./typeset";

/** Times it widens before it keeps the lines it has. */
const WIDEN_STEPS = 6;

type Fit = { readonly text: string; readonly width?: number; readonly lines: number; readonly steps: number };

export function BalancedText({ children, style, variant = "body", ...rest }: TextProps) {
  const text = typeof children === "string" ? children : undefined;
  const [fit, setFit] = useState<Fit>({ text: text ?? "", lines: 0, steps: 0 });
  const mine = text !== undefined && fit.text === text ? fit : { text: text ?? "", lines: 0, steps: 0 };
  if (Platform.OS === "web") {
    // Korean has spaces and the browser would still break it between any two syllables ("아래 / 로"): it breaks at its spaces, by its script and
    // not by a word list. Japanese and Chinese have none, so they keep breaking between characters.
    const hangul = text !== undefined && HANGUL.test(text);
    return (
      <Text variant={variant} style={[style, WEB_BALANCE, hangul ? WEB_KEEP : null]} {...rest}>
        {children}
      </Text>
    );
  }
  if (Platform.OS === "android" || text === undefined) {
    return (
      <Text variant={variant} textBreakStrategy="balanced" style={style} {...rest}>
        {children}
      </Text>
    );
  }
  const onTextLayout = (event: NativeSyntheticEvent<TextLayoutEventData>) => {
    const lines = event.nativeEvent.lines;
    const size = lines[0]?.height ?? 17;
    // a line limit that the text already fills may be hiding lines: narrowing it would cut its end, so it keeps its own width
    if (mine.width === undefined && rest.numberOfLines !== undefined && lines.length >= rest.numberOfLines) return;
    if (mine.width === undefined) {
      const width = balancedWidth(
        lines.map((line) => line.width),
        size,
      );
      if (width !== undefined && mine.steps === 0) {
        setFit({ text, width, lines: lines.length, steps: 1 });
      }
    } else if (lines.length > mine.lines && mine.steps <= WIDEN_STEPS) {
      setFit({ text, width: mine.width + size, lines: mine.lines, steps: mine.steps + 1 });
    }
  };
  return (
    <Text
      variant={variant}
      lineBreakStrategyIOS="push-out"
      onTextLayout={onTextLayout}
      style={[style, mine.width === undefined ? null : { maxWidth: mine.width }]}
      {...rest}
    >
      {children}
    </Text>
  );
}

// (a template, not a plain string: the font-subset test reads every plain string that is the name of an icon)
const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u;
const WEB_KEEP = { wordBreak: "keep-all" } as TextStyle;
const WEB_BALANCE = { textWrap: `balance` } as TextStyle;
