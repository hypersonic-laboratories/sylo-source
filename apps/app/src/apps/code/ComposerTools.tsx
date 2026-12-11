/**
 * The chips over a Remote composer's field, as Sylo RS lays its composer out: where the session runs (the computer and its folder) and the model. A tap opens a
 * short list. In a new session both are open; in a session that is running the folder is a fact (the header says it) and the model is what the next words switch it to.
 *
 *   ( ▭ Bison · sylo-app ⌄ )  ( ✦ Sonnet ⌄ )
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { CHIP_INSET, TOOLS_INSET } from "@/features/chat/composer-field";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, Text } from "@/ui";
import { type Choice, fixedModelWords, type Harness, type Model } from "./harness";
import { codeOffWords, didntAnswerWords, folderName, type Host, noFoldersWords, typedFolder } from "./model";
import { icons } from "./Parts";
import { type PickSection, PickSheet } from "./Pick";
import { modelRows, nameOfModel } from "./settingsSheet";
import type { Folder } from "./source";

const sym = (ios: string, material: string): SymbolViewProps["name"] => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** One chip: a glyph, a few words and a chevron, in the composer's quiet tone. */
export function Chip({
  icon,
  label,
  hint,
  onPress,
  disabled,
}: {
  icon: SymbolViewProps["name"];
  label: string;
  hint: string;
  onPress?: (() => void) | undefined;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      disabled={onPress === undefined || disabled === true}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={[styles.chip, { backgroundColor: colors.bg.muted }]}
    >
      <SymbolView name={icon} size={14} tintColor={colors.text.secondary} />
      <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.chipWords}>
        {label}
      </Text>
      {onPress ? <SymbolView name={icons.chevronDown} size={12} tintColor={colors.text.tertiary} /> : null}
    </PressableScale>
  );
}

export { nameOfModel };

/**
 * The model chip: `choices` are what the computer's program offers (./models.ts `useModelChoices`), Default first. `value` is the model the host says the
 * session is on (none yet: the chip says only "Model"), and `next` one picked for the next words, which is shown as such and never as how the session runs. A
 * value among none of the choices (a model a session runs on that the list does not hold) still reads as its plain name.
 *
 * `fixedOn` is the name of the computer a session started there runs on: the model cannot be switched from here, so the chip shows the model and the list is
 * read-only, with a line saying where to change it (./harness.ts `fixed`).
 */
export function ModelChip({
  harness,
  choices,
  value,
  next,
  onPick,
  onOpen,
  onClosed,
  fixedOn,
  continuesNew,
}: {
  harness: Harness;
  choices: readonly Choice<Model>[];
  value: Model | "" | undefined;
  next?: Model | undefined;
  onPick: (model: Model | "") => void;
  /** The list is about to open, by whatever path: the caller reads the keyboard before the sheet takes it. */
  onOpen?: () => void;
  onClosed?: () => void;
  fixedOn?: string | undefined;
  /** A model picked for the next message carries the conversation on as a new session (capability `remote_fork_live`), not as a switch of this one. */
  continuesNew?: boolean;
}) {
  useLanguageUpdates();
  const [open, setOpen] = useState(false);
  if (choices.length === 0) return null;
  // a model is called by its exact name (./models.ts `modelName`): the listed choice's, else the one its own full id gives
  const nameOf = (id: Model | "") => nameOfModel(harness, choices, id);
  const fixed = fixedOn !== undefined;
  const nextModel = next === undefined ? "" : nameOf(next);
  const modelNow = value === undefined ? t`its own` : nameOf(value);
  const label = next !== undefined ? t`Next: ${nextModel}` : value === undefined ? t`Model` : nameOf(value);
  const rows = modelRows(harness, choices, value, next, fixed);
  return (
    <>
      <Chip
        icon={sym("sparkles", "auto_awesome")}
        label={label}
        hint={
          fixed
            ? t`Shows the model this session runs on`
            : next !== undefined && continuesNew === true
              ? t`Your next message continues this on ${nextModel} as a new session. Choose the model`
              : next !== undefined
                ? t`Model for your next message. It is on ${modelNow} until then. Choose the model`
                : t`Choose the model`
        }
        onPress={() => {
          onOpen?.();
          setOpen(true);
        }}
      />
      {open ? (
        <PickSheet
          title={t`Model`}
          sections={[{ key: "model", rows, ...(fixed ? { note: fixedModelWords(fixedOn) } : {}) }]}
          onPick={(id) => {
            if (!fixed) onPick(id);
          }}
          onClose={() => {
            setOpen(false);
            onClosed?.();
          }}
        />
      ) : null}
    </>
  );
}

/** Where a new session starts: the computer and its folder, from the computers that are on and the folders each knows. */
export function PlaceChip({
  hosts,
  hostId,
  folder,
  folders,
  off,
  late,
  onRetry,
  open,
  onOpenChange,
  onPick,
  onClosed,
  fixed,
}: {
  hosts: readonly Host[];
  hostId: string | undefined;
  folder: string | undefined;
  /** What each computer says it can start in: undefined while it is being asked. */
  folders: (hostId: string) => readonly Folder[] | undefined;
  /** The computers that have Remote off: they offer no folder, and say how to turn it on. */
  off: ReadonlySet<string>;
  /** The computers that were asked and have not answered in time: they say so, and `onRetry` asks again. */
  late?: ReadonlySet<string>;
  onRetry?: (hostId: string) => void;
  /** The list is up (it asks each computer for its folders as it comes up: the caller's to do). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (hostId: string, folder: string) => void;
  /** The list is closed: the caller hands the keyboard back to the field. */
  onClosed?: () => void;
  /** A guest: the folder is the owner's to set, so the chip only says it and opens no list. */
  fixed?: boolean;
}) {
  useLanguageUpdates();
  const host = hosts.find((h) => h.id === hostId);
  const many = hosts.length > 1;
  const label = folder ? `${many && host ? `${host.label} · ` : ""}${folderName(folder)}` : t`Choose a folder`;
  const sections: PickSection[] = hosts.map((h) => {
    const list = folders(h.id);
    if (off.has(h.id)) return { key: h.id, title: h.label, rows: [], none: codeOffWords(h.label) };
    return {
      key: h.id,
      title: h.label,
      rows: (list ?? []).map((f) => ({ id: f.path, label: f.name, line: f.path, on: h.id === hostId && f.path === folder })),
      none: late?.has(h.id) === true ? didntAnswerWords(h.label) : list === undefined ? t`Asking this computer…` : noFoldersWords(h.label),
      ...(late?.has(h.id) === true && onRetry !== undefined ? { retry: { label: t`Try again`, onPress: () => onRetry(h.id) } } : {}),
      // any folder under the home folder starts a session: the list is only what the computer already knows
      type: { label: t`Another folder`, placeholder: "~/Developer/app", accept: (typed) => typedFolder(typed, many ? h.label : undefined) },
    };
  });
  return (
    <>
      <Chip
        icon={icons.folder}
        label={label}
        hint={t`Choose the computer and the folder it starts in`}
        onPress={fixed === true ? undefined : () => onOpenChange(true)}
      />
      {open && fixed !== true ? (
        <PickSheet
          title={t`Start in`}
          sections={sections}
          onPick={(path, section) => onPick(section, path)}
          onClose={() => {
            onOpenChange(false);
            onClosed?.();
          }}
        />
      ) : null}
    </>
  );
}

/** The chips, side by side, wrapping onto a second line when a window is narrow. */
export function Tools({ children }: { children: React.ReactNode }) {
  return <View style={styles.tools}>{children}</View>;
}

const styles = StyleSheet.create({
  tools: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: TOOLS_INSET, paddingTop: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 30, paddingHorizontal: CHIP_INSET, borderRadius: radius.full, maxWidth: "100%" },
  chipWords: { flexShrink: 1 },
});
