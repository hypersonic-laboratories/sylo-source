/**
 * A detail an Edit a card form keeps sealed: the card number or the name on it. The Vault never gives either back to this screen, so the form
 * shows the field as kept (the number's last four, or dots) beside a "Replace" link, and saving leaves the sealed value exactly as it is.
 * Pressing Replace turns it into the empty field to type the new one in, with "Keep" to go back. On an Add the same component is the plain field.
 *
 *   Card number    [ •••• •••• •••• 4242        Replace ]
 *   Name on card   [ ••••••••••                 Replace ]
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, type ReactNode, type Ref, useEffect, useRef } from "react";
import { StyleSheet, type TextInput } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Field, type FieldProps, PressableScale, Text } from "@/ui";

type Props = Omit<FieldProps, "trailing" | "value"> & {
  /** What the kept field shows: the number's last four in dots, or dots alone. Never the value itself. */
  masked: string;
  /** An Edit: the field may be kept. An Add has nothing to keep, so it is the plain field. */
  editing: boolean;
  /** True while the person is typing a new one in place of the kept one. */
  replacing: boolean;
  onReplace: () => void;
  onKeep: () => void;
  value: string;
  inputRef: Ref<ComponentRef<typeof TextInput>>;
  /** What names the field to a screen reader: "card number". */
  noun: string;
};

/** A word beside the field's text, in the link colour of Show and Copy, with a 44 pt hit area. */
function Action({
  label,
  onPress,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  accessibilityLabel: string;
  accessibilityHint: string;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      style={styles.action}
    >
      <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
        {label}
      </Text>
    </PressableScale>
  );
}

export function KeptField({ masked, editing, replacing, onReplace, onKeep, value, inputRef, noun, ...field }: Props): ReactNode {
  useLanguageUpdates();
  const local = useRef<ComponentRef<typeof TextInput> | null>(null);
  const wasReplacing = useRef(replacing);
  // pressing Replace puts the cursor in the new field, as typing is what the person came to do
  useEffect(() => {
    if (replacing && !wasReplacing.current) local.current?.focus();
    wasReplacing.current = replacing;
  }, [replacing]);
  const attach = (node: ComponentRef<typeof TextInput> | null) => {
    local.current = node;
    if (typeof inputRef === "function") inputRef(node);
    else if (inputRef) (inputRef as { current: ComponentRef<typeof TextInput> | null }).current = node;
  };
  const label = field.label ?? "";
  if (!editing) {
    return <Field {...field} ref={attach} value={value} />;
  }
  // minWidth 0: the field's own text may shrink, so the word beside it stays inside the field at any width
  if (!replacing) {
    return (
      <Field
        label={field.label}
        value={masked}
        editable={false}
        accessibilityLabel={t`${label}, kept as it is`}
        accessibilityHint={t`Your ${noun} stays sealed in your Vault`}
        inputStyle={[field.inputStyle, styles.shrink]}
        trailing={
          <Action
            label={t`Replace`}
            onPress={onReplace}
            accessibilityLabel={t`Replace ${noun}`}
            accessibilityHint={t`Type a new ${noun} instead of the one kept`}
          />
        }
      />
    );
  }
  return (
    <Field
      {...field}
      ref={attach}
      value={value}
      inputStyle={[field.inputStyle, styles.shrink]}
      trailing={
        <Action
          label={t`Keep`}
          onPress={onKeep}
          accessibilityLabel={t`Keep the ${noun} as it is`}
          accessibilityHint={t`Goes back to the ${noun} already kept`}
        />
      }
    />
  );
}

const styles = StyleSheet.create({
  shrink: { minWidth: 0 },
  action: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, marginRight: -8, alignItems: "center", justifyContent: "center" },
});
