/**
 * The to-do's checkbox: an 18 pt rounded square with a 1.5 pt outline, filled with our accent and a check when it is ticked, and
 * celebrating when it is ticked in front of you (./CheckBurst.tsx). It sits in the list's mark column (20 pt), level with the title's first
 * line, and takes a touch from a 44 pt column around it. Press feedback is the control's own; what a tick does is the caller's, and so is its
 * haptic: it plays only when the tick changed the list (./todo-source.ts), never for a press that changed nothing (the Emergency Kit's box,
 * which opens the Kit; a tick your Sylo refused).
 *
 * Its words are a checkbox's: the title, and whether it is ticked.
 */
import { t } from "@lingui/core/macro";

import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale } from "@/ui";

import { CheckBurst } from "./CheckBurst";
import { markTouch } from "./row-layout";

export function Checkbox({
  id,
  checked,
  onToggle,
  label,
  top = 0,
  hint,
}: {
  /** What seeds the celebration (the to-do's id). */
  id: string;
  checked: boolean;
  onToggle: () => void;
  /** What it ticks: the title. */
  label: string;
  /** Pushes the box down to the title's first line. */
  top?: number;
  hint?: string;
}) {
  useLanguageUpdates();
  return (
    <PressableScale
      onPress={onToggle}
      pressScale="pressSmall"
      hitSlop={{ top: 14, bottom: 14 }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
      accessibilityHint={hint ?? (checked ? t`Marks it not done` : t`Marks it done`)}
      containerStyle={markTouch(top)}
    >
      <CheckBurst id={id} checked={checked} />
    </PressableScale>
  );
}
