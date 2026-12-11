/**
 * The small sheets the Drive asks with: a name (New folder, Rename: one field and one button, the refusal's words under it), a delete in Locked (what goes with
 * it, then a destructive confirm) and the hold for what goes for good. A Move to Trash asks nothing: Trash is its safety.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import { useTheme } from "@/design";
import { HoldToConfirm } from "@/features/chat/approval/HoldToConfirm";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { TabMenu } from "@/nav/TabAction";
import { Button, DetailSheet, Field, PressableScale, Text } from "@/ui";
import { Glyph } from "./DriveFolders";
import type { DeleteAsk } from "./drive-nav";
import type { OpAnswer } from "./drive-ops";

export function NameSheet({
  title,
  action,
  initial = "",
  placeholder,
  onSubmit,
  onDismiss,
}: {
  title: string;
  /** The button's word: "Create", "Rename". */
  action: string;
  initial?: string;
  placeholder?: string;
  onSubmit: (name: string) => Promise<OpAnswer>;
  onDismiss: () => void;
}) {
  useLanguageUpdates();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<TextInput>(null);
  // the web dialog puts the focus on its own first control after it mounts, which beats `autoFocus`: take it back once that has happened
  useEffect(() => {
    const timer = setTimeout(() => {
      field.current?.focus();
      if (initial) field.current?.setSelection?.(0, initial.length);
    }, 60);
    return () => clearTimeout(timer);
  }, [initial]);
  const go = async () => {
    if (busy) return;
    if (!name.trim()) {
      setError(t`Give it a name`);
      return;
    }
    setBusy(true);
    const answer = await onSubmit(name.trim());
    setBusy(false);
    if (answer.ok) onDismiss();
    else setError(answer.words);
  };
  return (
    <DetailSheet
      label={title}
      onDismiss={onDismiss}
      maxWidth={420}
      header={
        <Text variant="title.3" accessibilityRole="header">
          {title}
        </Text>
      }
      foot={
        <View style={styles.foot}>
          <Button label={action} variant="ink" loading={busy} onPress={go} />
        </View>
      }
    >
      <Field
        ref={field}
        label={t`Name`}
        value={name}
        onChangeText={(v) => {
          setName(v);
          setError(null);
        }}
        error={error}
        placeholder={placeholder}
        autoFocus
        selectTextOnFocus
        autoCapitalize="sentences"
        returnKeyType="done"
        onSubmitEditing={go}
        maxLength={255}
      />
    </DetailSheet>
  );
}

/** Google Drive's "New": one sheet of what to add (Upload files, Upload photo, New folder), each a row with its glyph; the sheet closes first, then the thing starts. */
export function NewSheet({ items, onDismiss }: { items: TabMenu["items"]; onDismiss: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <DetailSheet label={t({ message: "New", context: "add to Drive" })} onDismiss={onDismiss} maxWidth={420} avoidKeyboard={false}>
      <View style={styles.body}>
        <Text variant="title.3" accessibilityRole="header">
          {t({ message: "New", context: "add to Drive" })}
        </Text>
        <View style={styles.rows}>
          {items.map((item) => (
            <PressableScale
              key={item.key}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              onPress={() => {
                onDismiss();
                // after the sheet has left: a picker presented while it closes is dropped
                setTimeout(item.onPress, 350);
              }}
              style={styles.row}
            >
              <Glyph ios={item.icon.ios} web={item.icon.material} size={22} tint={colors.text.primary} weight="regular" />
              <Text variant="body">{item.label}</Text>
            </PressableScale>
          ))}
        </View>
      </View>
    </DetailSheet>
  );
}

export function DeleteSheet({ ask, onConfirm, onDismiss }: { ask: DeleteAsk; onConfirm: () => void; onDismiss: () => void }) {
  useLanguageUpdates();
  return (
    <DetailSheet label={ask.title} onDismiss={onDismiss} maxWidth={420} avoidKeyboard={false}>
      <View style={styles.body}>
        <Text variant="title.3" accessibilityRole="header">
          {ask.title}
        </Text>
        <Text variant="callout" color="secondary">
          {ask.body}
        </Text>
        <View style={styles.acts}>
          <Button
            label={ask.confirm}
            variant="danger"
            onPress={() => {
              onConfirm();
              onDismiss();
            }}
          />
          <Button label={t`Cancel`} variant="ghost" onPress={onDismiss} />
        </View>
      </View>
    </DetailSheet>
  );
}

/**
 * The hold for the two acts that are for good (Delete forever, Empty Trash) and a document's delete: the fill is the confirmation, and the words say it can't be
 * undone. One place, so every such act asks the same way.
 */
export function ForeverHold({ label, action, onConfirm }: { label: string; action: string; onConfirm: () => void }) {
  return <HoldToConfirm label={label} action={action} hint={holdWords()} onConfirm={onConfirm} />;
}

/** What the hold says about itself, spoken to assistive tech and written under the pill. */
export const holdWords = () => t`Hold until it fills. This can’t be undone.`;

/** What asks before something goes for good: the title, what it is, and the hold. `testID`s: `forever-sheet`, `forever-hold`. */
export function ForeverSheet({
  title,
  body,
  label,
  action,
  onConfirm,
  onDismiss,
}: {
  title: string;
  /** What is lost, when the title alone doesn't say; the hold's own line says it can't be undone. */
  body?: string;
  label: string;
  action: string;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  useLanguageUpdates();
  return (
    <DetailSheet label={title} onDismiss={onDismiss} maxWidth={420} avoidKeyboard={false}>
      <View style={styles.body} testID="forever-sheet">
        <Text variant="title.3" accessibilityRole="header">
          {title}
        </Text>
        {body ? (
          <Text variant="callout" color="secondary">
            {body}
          </Text>
        ) : null}
        <View style={styles.acts} testID="forever-hold">
          <ForeverHold
            label={label}
            action={action}
            onConfirm={() => {
              onConfirm();
              onDismiss();
            }}
          />
          <Text variant="footnote" color="secondary" align="center" testID="forever-hint">
            {holdWords()}
          </Text>
          <Button label={t`Cancel`} variant="ghost" onPress={onDismiss} />
        </View>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  foot: { paddingTop: 8 },
  body: { gap: 8 },
  acts: { gap: 4, marginTop: 12 },
  rows: { marginTop: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 52 },
});
