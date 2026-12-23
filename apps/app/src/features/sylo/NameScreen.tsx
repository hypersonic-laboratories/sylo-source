/**
 * Name (Your Sylo → Customize): what your Sylo answers to, changed everywhere at once
 * (the founder's "customize name"; no soul). The naming step's own plate and suggestions,
 * without its reveal: a rename is a quiet change, not a second first meeting.
 *
 *   What Sylo answers to, everywhere.
 *   ┌──────────── Sylo ────────────┐     the plate (display type, shrinking to fit)
 *   ( Juno ) ( Maple ) ( Otto ) ( Rook ) ( Pip )
 *   [ Call it Maple ]
 *
 * Same rules as naming (names.ts): at most 24 characters, empty means Sylo, a job title gets a
 * gentle line and is still your call. Saving writes the onboarding store, which the presence store
 * mirrors (accessory, chat header, notifications).
 *
 *   <NameEditor onDone={back} focusAfter={0} />   // the same, in place (Customize)
 *
 * The plate, its lede and its one button are `PlateEditor`, which Settings → Your name stands on too (features/settings/YourNameScreen).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import { haptic } from "@/design";
import { NamePlate, type NamePlateProps } from "@/features/onboarding/name/NamePlate";
import { finalName, isJobTitle } from "@/features/onboarding/name/names";
import { NameChips } from "@/features/onboarding/name/Suggestions";
import { LEDE } from "@/features/settings/page-air";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName, useOnboarding } from "@/state/onboarding";
import { Button, Text } from "@/ui";

/**
 * The plate, the suggestions and Call it …; `onDone` after a save (or Call it with nothing changed).
 * `focusAfter`: when the field takes focus (ms): after a push lands (400, the default), or at once.
 */
export function NameEditor({ onDone, focusAfter = 400 }: { onDone: () => void; focusAfter?: number }) {
  useLanguageUpdates();
  const current = useAgentName();
  return (
    <PlateEditor
      current={current}
      settle={finalName}
      lede={t`What ${current} answers to, everywhere.`}
      label={(next) => t`Call it ${next}`}
      hint={(changed) => (changed ? t`Renames ${current} everywhere` : t`Keeps the name`)}
      save={(next) => useOnboarding.getState().set({ agentName: next })}
      onDone={onDone}
      focusAfter={focusAfter}
      below={(value, setValue) => (
        <>
          <View style={styles.chips}>
            <NameChips value={value} onPick={setValue} />
          </View>
          {isJobTitle(value) ? (
            <Text variant="footnote" color="secondary" style={styles.nudge}>
              <Trans>That’s a job title. A name works better, but it’s your call.</Trans>
            </Text>
          ) : null}
        </>
      )}
    />
  );
}

export type PlateEditorProps = {
  /** What it is now, as shown. */
  current: string;
  /** What the typed text becomes when saved (cleaned; a default for empty where there is one). */
  settle: (typed: string) => string;
  lede: string;
  /** The button, saying the consequence of saving `next`. */
  label: (next: string) => string;
  hint: (changed: boolean) => string;
  save: (next: string) => void;
  onDone: () => void;
  focusAfter?: number;
  /** What goes under the plate (suggestions, a nudge), from the text typed so far. */
  below?: (value: string, setValue: (value: string) => void) => ReactNode;
  /** The plate's own words and limits (features/onboarding/name/NamePlate): your Sylo's name unless given. */
  plate?: Pick<NamePlateProps, "placeholder" | "maxLength" | "label" | "hint" | "contentType">;
};

/**
 * A name changed in place, quietly: the plate (an ordinary field), what goes under it, and one button that says what saving
 * does. Saving with nothing changed is just done; a change gets `success`, the one haptic for it.
 */
export function PlateEditor({ current, settle, lede, label, hint, save, onDone, focusAfter = 400, below, plate }: PlateEditorProps) {
  const [value, setValue] = useState(current);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const next = settle(value);
  const changed = next !== current;

  // the keyboard rises once the push has landed (a field focused mid-transition jumps)
  useEffect(() => {
    const t = setTimeout(() => field.current?.focus(), focusAfter);
    return () => clearTimeout(t);
  }, [focusAfter]);

  const onSave = () => {
    if (changed) {
      save(next);
      haptic("success");
    }
    onDone();
  };

  return (
    <>
      <Text variant="body" color="secondary" style={styles.lede}>
        {lede}
      </Text>
      <NamePlate ref={field} value={value} onChangeText={setValue} onSubmit={onSave} {...plate} />
      {below?.(value, setValue)}
      <Button
        label={label(next)}
        onPress={onSave}
        // save's own success is the one haptic for a change (the same as the keyboard's Done)
        haptic={null}
        dimmed={!changed}
        accessibilityHint={hint(changed)}
        style={styles.button}
      />
    </>
  );
}

const styles = StyleSheet.create({
  lede: { ...LEDE, marginBottom: 20 },
  chips: { marginTop: 16 },
  nudge: { marginTop: 12 },
  button: { marginTop: 28 },
});
