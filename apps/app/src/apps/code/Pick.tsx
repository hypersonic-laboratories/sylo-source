/**
 * A short list to pick one from, in the app's one sheet: a bottom sheet on a phone, a card on a wide window. Rows have a name, a quiet line under it, and a
 * check on the one standing. Sections have a heading (a computer's name). It closes on a pick. Remote's composer chips (the folder, the model, how careful)
 * open it, as Sylo RS opens its sheets from the composer's chips.
 *
 *   <PickSheet title="Start in" sections={[{ title: "Bison", rows: [{ id: "~/Developer/sylo-app", label: "sylo-app", line: "~/Developer/sylo-app", on: true }] }]} onPick={…} onClose={…} />
 */
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";

import { duration, ms } from "@/design";
import { DetailSheet, SheetSection, Text } from "@/ui";

import { PickBody, type PickRow, type PickSection } from "./PickBody";

export type { PickRow, PickSection };

export function PickSheet({
  title,
  sections,
  onPick,
  onClose,
  foot,
}: {
  title: string;
  sections: readonly PickSection[];
  /** `section` is the key of the section the row is in: a pick of the same folder on two computers is not one. */
  onPick: (id: string, section: string) => void;
  onClose: () => void;
  foot?: ReactNode;
}) {
  const [leaving, setLeaving] = useState(false);
  const close = (then?: () => void) => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(() => {
      onClose();
      then?.();
    }, ms(duration.quick));
  };
  return (
    <DetailSheet
      label={title}
      leaving={leaving}
      onDismiss={() => close()}
      avoidKeyboard={false}
      headerInBar
      header={
        <Text variant="title.3" accessibilityRole="header">
          {title}
        </Text>
      }
      {...(foot ? { foot } : {})}
    >
      <View style={styles.body}>
        {sections.map((section) => (
          <SheetSection key={section.key} {...(section.title ? { title: section.title } : {})} {...(section.note ? { note: section.note } : {})}>
            <PickBody section={section} onPick={(id) => close(() => onPick(id, section.key))} />
          </SheetSection>
        ))}
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16, paddingBottom: 8 },
});
