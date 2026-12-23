/**
 * The small parts the People pages share: a person's creature in its round window, the label badge only the person sees, and the safety
 * code tucked under a row that opens it.
 *
 *   (🦊) Sam                                   [Family] ›     a contact's row: the badge is a tint with its word, never a coloured edge
 *
 *   ✓ Check it’s really Sam                               ⌄     the code stays closed until asked for
 *     12345 67890 12345
 *     67890 12345 67890
 *     Compare this code with Sam in person or on a call…
 */
import { t } from "@lingui/core/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { CardCreature } from "@/core/people/contact-store";
import type { Label } from "@/core/people/link-records";
import { radius, useTheme } from "@/design";
import { type Glyph, Row } from "@/features/settings/parts";
import { Avatar } from "@/presence/rig/Avatar";
import type { Species } from "@/presence/store";
import { Text } from "@/ui";
import { codeLines, labelWord } from "./people-words";

export const INVITE_GLYPH: Glyph = { ios: "square.and.arrow.up", android: "share", web: "share" };
export const LINK_GLYPH: Glyph = { ios: "link", android: "link", web: "link" };
export const SAFETY_GLYPH: Glyph = { ios: "checkmark.shield", android: "verified_user", web: "verified_user" };
export const REMOVE_GLYPH: Glyph = { ios: "person.crop.circle.badge.minus", android: "remove", web: "remove" };
export const BLOCK_GLYPH: Glyph = { ios: "nosign", android: "block", web: "block" };
export const REPORT_GLYPH: Glyph = { ios: "flag", android: "flag", web: "flag" };

/** A Sylo's creature, still, in its round window, where the person's own Sylo asks something. A person is drawn by PersonDisc, never as a creature. */
export function CreatureDisc({ creature, size = 40 }: { creature: CardCreature; size?: number }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.disc, { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.pod.interior }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Avatar species={creature as Species} state="idle" size={size} live={false} shadow={false} framing="round" />
    </View>
  );
}

/** The label only the person sees, as a tinted badge with its word. */
export function LabelBadge({ label }: { label: Label }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.accent.subtle }]}>
      <Text variant="caption.strong" style={{ color: colors.accent.text }}>
        {labelWord(label)}
      </Text>
    </View>
  );
}

/**
 * A row that opens the safety code under it: closed until asked for, since most people never need it. `code` is the code's text, or a line
 * that says why there is none; `lines` what the person should know about it.
 */
export function SafetyCodeRow({ title, code, lines }: { title: string; code: { readonly text: string } | { readonly why: string }; lines: readonly string[] }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Row icon={SAFETY_GLYPH} title={title} expanded={open} onPress={() => setOpen(!open)} />
      {open ? (
        <View style={styles.code} testID="safety-code">
          {"text" in code ? (
            <View accessible accessibilityLabel={codeSpoken(code.text)} style={[styles.digits, { backgroundColor: colors.bg.muted }]}>
              {codeLines(code.text).map((line) => (
                <Text key={line} variant="mono.words" style={styles.tabular} selectable>
                  {line}
                </Text>
              ))}
            </View>
          ) : (
            <Text variant="footnote" color="secondary">
              {code.why}
            </Text>
          )}
          {"text" in code
            ? lines.map((line) => (
                <Text key={line} variant="footnote" color="secondary">
                  {line}
                </Text>
              ))
            : null}
        </View>
      ) : null}
    </>
  );
}

/** The safety code as a screen reader says it: one digit at a time, a pause between groups. */
export function codeSpoken(text: string): string {
  const spoken = text
    .split(/\s+/u)
    .filter((each) => each.length > 0)
    .map((group) => group.split("").join(" "))
    .join(", ");
  return t`Safety code: ${spoken}`;
}

const styles = StyleSheet.create({
  disc: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  badge: { borderRadius: radius.tag, paddingHorizontal: 8, paddingVertical: 2 },
  code: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16, gap: 10 },
  digits: { borderRadius: radius.tile, paddingHorizontal: 14, paddingVertical: 10, alignSelf: "flex-start", gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
});
