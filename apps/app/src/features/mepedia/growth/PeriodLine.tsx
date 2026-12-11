/**
 * The one sentence under a period header, the same in Mepedia and in the Journal: left aligned, in the secondary colour, with the lead phrases the sentence
 * marks (a count, a theme) in the primary one. Both screens draw it through here, so the two read as one.
 */
import type { ReactNode } from "react";
import { StyleSheet } from "react-native";

import { face } from "@/design";
import { Text } from "@/ui";

/** A piece of the sentence; `strong` ones are what the eye is to find. */
export type LinePart = { readonly text: string; readonly strong?: boolean | undefined };

export function PeriodLine({ parts, label, placeholder = false }: { parts: readonly LinePart[]; label: string; placeholder?: boolean }): ReactNode {
  return (
    <Text
      variant="title.3"
      color={placeholder ? "tertiary" : "secondary"}
      align="left"
      style={styles.line}
      accessibilityLiveRegion="polite"
      accessibilityLabel={label}
    >
      {parts.map((part, i) => (
        <Text
          key={`${i}:${part.text}`}
          variant="title.3"
          color={part.strong === true ? "primary" : placeholder ? "tertiary" : "secondary"}
          style={part.strong === true ? styles.strong : styles.rest}
        >
          {part.text}
        </Text>
      ))}
    </Text>
  );
}

// The lead and the key phrases are in the heavier face and the rest in the lighter one, so the eye finds them (colour alone is too faint at a glance). The faces are
// named here, not left to a nested Text's weight: Android takes a span's face from its family.
const styles = StyleSheet.create({ line: { letterSpacing: -0.3, ...face("400") }, strong: face("600"), rest: face("400") });
