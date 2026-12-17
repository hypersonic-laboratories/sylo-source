/**
 * Two small controls for Settings' forms.
 *
 *   <Chips id="report-category" label="Category" options={CATEGORIES} value={c} onChange={set} />
 *   <CheckRow title="Include the app's logs and diagnostics" line="…" checked={on} onChange={set} />
 *
 * - Chips: one of a few short choices, all in view (Report an issue's category: eight short words
 *   read faster as chips than behind a dropdown, and a chip list never opens over the form). A radio
 *   group: on the web only the chosen chip is in the Tab order and the arrows move the choice. Even
 *   (ui/EvenOptions): one line, full rows of equal chips, or one line that scrolls; never a ragged row.
 * - CheckRow: a box and its words as one control (role checkbox); the whole row toggles it.
 * - StepperRow: a number of minutes (or calls) in a range, one step at a time: − and + at the row's end, the value between them, one
 *   adjustable control to assistive tech (swipe up or down).
 * - ChoicesRow: a setting's few choices as even chips under its name, inside a Group's card.
 */
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { haptic, radius, typeScale, useTheme } from "@/design";
import { EvenOptions, labelWidth, lastWordsTogether, narrowestWidth, PressableScale, Text } from "@/ui";
import { CHIP_HEIGHT, CHIP_REACH } from "@/ui/hit-area";
import { useFontScale } from "../../ui/useFontScale";
import { useWellFill } from "./shell/dialog";
import { STEP_BUTTON, STEP_DISC, STEP_REACH } from "./step-layout";

export function Chips<T extends string>({
  id,
  label,
  options,
  value,
  onChange,
  fillRow = false,
  optionLabel,
  disabled = false,
  overflow,
}: {
  id: string;
  label: string;
  options: readonly { id: T; title: string }[];
  value: T;
  onChange: (v: T) => void;
  /** One row of equal chips across the whole width, whenever they fit (a setting's few choices). */
  fillRow?: boolean;
  /** What a screen reader calls a chip, where its title alone doesn't say it ("Family, selected, only you see this"). */
  optionLabel?: (option: { id: T; title: string }, selected: boolean) => string;
  /** Shown, not changed (a device that only reads). */
  disabled?: boolean;
  /** Where no line or even rows fit: one line that scrolls (the default), or one to a row, so no chip sits half past the card's edge. */
  overflow?: "scroll" | "stack";
}) {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const well = useWellFill();
  const at = options.findIndex((o) => o.id === value);
  const choose = (i: number) => {
    const o = options[(i + options.length) % options.length];
    if (o.id !== value) {
      haptic("select");
      onChange(o.id);
    }
    if (Platform.OS === "web") document.getElementById(`${id}-${o.id}`)?.focus();
  };
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step || disabled) return;
    e.preventDefault();
    choose(at + step);
  };
  return (
    <EvenOptions
      widths={options.map((o) => labelWidth(o.title, { size: typeScale.subheadline.fontSize, scale: fontScale, chrome: CHIP_PAD * 2 }))}
      // a chip's words wrap inside it, so eight sit as two full rows of four or four of two rather than a column of eight
      narrowest={options.map((o) => narrowestWidth(o.title, { size: typeScale.subheadline.fontSize, scale: fontScale, chrome: CHIP_PAD * 2 }))}
      role="radiogroup"
      aria-label={label}
      fillRow={fillRow}
      reach={CHIP_REACH}
      {...(overflow === undefined ? {} : { overflow })}
      {...({ onKeyDown } as object)}
    >
      {(fill) =>
        options.map((o, i) => {
          const on = o.id === value;
          return (
            <PressableScale
              key={o.id}
              nativeID={`${id}-${o.id}`}
              onPress={() => choose(i)}
              disabled={disabled}
              pressScale="pressSmall"
              accessibilityRole="radio"
              accessibilityLabel={optionLabel ? optionLabel(o, on) : o.title}
              accessibilityState={{ checked: on, disabled }}
              aria-checked={on}
              {...(Platform.OS === "web" ? ({ focusable: on, tabIndex: on ? 0 : -1 } as object) : null)}
              // the chip's own box is 48 tall to press, the pill inside it 36 as drawn (EvenOptions takes the difference back)
              hitSlop={0}
              containerStyle={fill ? styles.chipBoxFill : styles.chipBox}
              style={[
                styles.chip,
                fill ? styles.fill : null,
                on ? { backgroundColor: colors.accent.subtle, boxShadow: `inset 0 0 0 1.5px ${colors.accent.border}` } : { backgroundColor: well },
              ]}
            >
              <Text variant="subheadline" style={[styles.chipLabel, on ? { color: colors.accent.text } : null]}>
                {o.title}
              </Text>
            </PressableScale>
          );
        })
      }
    </EvenOptions>
  );
}

export function CheckRow({
  title,
  words,
  actions,
  line,
  checked,
  onChange,
}: {
  title: string;
  /** The title's words drawn as the caller likes (links inside them); `title` stays what a screen reader says. */
  words?: ReactNode;
  /** What a screen reader can do on the row besides toggling it (the links inside `words`, which it can't reach through the checkbox). */
  actions?: readonly { name: string; label: string; run: () => void }[];
  line?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  // the box sits on the title's first line, however large the words get
  const boxTop = Math.max(0, (typeScale.body.lineHeight * fontScale - BOX) / 2);
  return (
    <PressableScale
      onPress={() => onChange(!checked)}
      haptic="select"
      pressScale="pressLarge"
      accessibilityRole="checkbox"
      accessibilityLabel={title}
      accessibilityHint={line}
      accessibilityState={{ checked }}
      aria-checked={checked}
      accessibilityActions={actions?.map(({ name, label }) => ({ name, label }))}
      onAccessibilityAction={(e) => actions?.find((a) => a.name === e.nativeEvent.actionName)?.run()}
      style={styles.check}
    >
      <View
        style={[
          styles.box,
          { marginTop: boxTop },
          checked ? { backgroundColor: colors.accent.solid } : { backgroundColor: colors.bg.surface, boxShadow: `inset 0 0 0 1.5px ${colors.border.strong}` },
        ]}
      >
        {checked ? <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={14} weight="bold" tintColor={colors.text.inverse} /> : null}
      </View>
      <View style={styles.flex}>
        <Text variant="body">{words ?? title}</Text>
        {line ? (
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(line)}
          </Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

/**
 * A number in a range, stepped by one: the title and its line, then − value +. To assistive tech the row is one adjustable control (its
 * value read out, increment and decrement), never two loose buttons.
 */
export function StepperRow({
  title,
  line,
  value,
  words,
  min,
  max,
  onChange,
  disabled = false,
}: {
  title: string;
  line?: string;
  value: number;
  /** The value as read: "5 min". */
  words: string;
  min: number;
  max: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const well = useWellFill();
  const step = (by: 1 | -1) => {
    const next = Math.min(max, Math.max(min, value + by));
    if (next === value || disabled) return;
    haptic("select");
    onChange(next);
  };
  const button = (by: 1 | -1) => {
    const off = disabled || (by < 0 ? value <= min : value >= max);
    return (
      <PressableScale
        onPress={() => step(by)}
        pressScale="pressSmall"
        disabled={off}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        {...(Platform.OS === "web" ? ({ tabIndex: -1 } as object) : null)}
        style={[styles.stepButton, { opacity: off ? 0.4 : 1 }]}
      >
        <View style={[styles.stepDisc, { backgroundColor: well }]}>
          <SymbolView
            name={by < 0 ? { ios: "minus", android: "remove", web: "remove" } : { ios: "plus", android: "add", web: "add" }}
            size={14}
            weight="semibold"
            tintColor={colors.text.primary}
          />
        </View>
      </PressableScale>
    );
  };
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const by = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    step(by);
  };
  return (
    <View
      style={styles.stepRow}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={title}
      accessibilityHint={line}
      accessibilityValue={{ min, max, now: value, text: words }}
      accessibilityState={{ disabled }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === "increment" ? 1 : -1)}
      {...(Platform.OS === "web" ? ({ tabIndex: disabled ? -1 : 0, onKeyDown, role: "spinbutton", "aria-valuetext": words } as object) : null)}
    >
      <View style={styles.flex}>
        <Text variant="body" color={disabled ? "secondary" : "primary"}>
          {title}
        </Text>
        {line ? (
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(line)}
          </Text>
        ) : null}
      </View>
      <View style={styles.stepper}>
        {button(-1)}
        <Text variant="body" style={styles.stepValue}>
          {words}
        </Text>
        {button(1)}
      </View>
    </View>
  );
}

/** A setting's few choices as even chips under its name, the whole of one row of a Group's card. */
export function ChoicesRow<T extends string>({
  id,
  title,
  line,
  options,
  value,
  onChange,
  optionLabel,
  disabled,
}: {
  id: string;
  title: string;
  line?: string;
  options: readonly { id: T; title: string }[];
  value: T;
  onChange: (v: T) => void;
  optionLabel?: (option: { id: T; title: string }, selected: boolean) => string;
  disabled?: boolean;
}) {
  return (
    <View style={styles.choices}>
      <View style={styles.flex}>
        <Text variant="body">{title}</Text>
        {line ? (
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(line)}
          </Text>
        ) : null}
      </View>
      <Chips
        id={id}
        label={title}
        options={options}
        value={value}
        onChange={onChange}
        fillRow
        // a setting's few choices stay in view: at the largest text sizes one to a row, never a line whose last chip is cut by the card
        overflow="stack"
        {...(optionLabel === undefined ? {} : { optionLabel })}
        {...(disabled === undefined ? {} : { disabled })}
      />
    </View>
  );
}

const BOX = 22;
/** A chip's padding on each side of its words. */
const CHIP_PAD = 14;

const styles = StyleSheet.create({
  chipBox: { paddingVertical: CHIP_REACH },
  chipBoxFill: { paddingVertical: CHIP_REACH, flexGrow: 1 },
  chip: { minHeight: CHIP_HEIGHT, paddingHorizontal: CHIP_PAD, alignItems: "center", paddingVertical: 8, borderRadius: radius.full, justifyContent: "center" },
  // a label wrapped inside its cell stays centred
  chipLabel: { textAlign: "center" },
  check: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 4 },
  box: { width: BOX, height: BOX, borderRadius: 7, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  flex: { flex: 1, minWidth: 0, gap: 2 },
  // a grid's chip fills its cell
  fill: { flexGrow: 1 },
  stepRow: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingHorizontal: 16, paddingVertical: 10, gap: 12 },
  // the boxes reach past the discs by STEP_REACH each side: the row's height and the discs' places are what they were
  stepper: { flexDirection: "row", alignItems: "center", gap: 10 - STEP_REACH * 2, marginVertical: -STEP_REACH, marginEnd: -STEP_REACH },
  // the press box is the button's laid-out box: HIT_TARGET each way (the web ignores `hitSlop`), the 32 pt disc drawn in it
  stepButton: STEP_BUTTON,
  stepDisc: { width: STEP_DISC, height: STEP_DISC, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  // the value's room holds "10 min" whatever the value, so the buttons never move
  stepValue: { minWidth: 56, textAlign: "center", fontVariant: ["tabular-nums"] },
  choices: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14, gap: 10 },
});
