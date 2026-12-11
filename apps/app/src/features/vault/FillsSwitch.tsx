/**
 * "When your Sylo signs in": the per-login switch, two radio rows (Ask me first, On its own), each with its one line and no line under the heading.
 * The words and rules are ./fills.ts. Add a login and a saved login's page draw the same group, so they agree.
 *
 *   <FillsSwitch value={value} onChange={choose} note={laterLine(check)} readOnly={!canConfirm} />
 *
 * Read-only (a device that cannot confirm with a passkey): the held value stays visible and no row takes a press.
 */
import { ChoiceRow, RadioRows } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";

import { FILLS_CHOICES, fillsTitle } from "./fills";
import type { LoginFills } from "./types";

export function FillsSwitch({
  value,
  onChange,
  note,
  readOnly = false,
  busy = false,
}: {
  value: LoginFills;
  onChange: (next: LoginFills) => void;
  /** What stands under the rows: where Add starts, or what changing it later asks for, or why it cannot be changed here. */
  note?: string;
  readOnly?: boolean;
  /** A change is being confirmed or written: the rows wait. */
  busy?: boolean;
}) {
  useLanguageUpdates();
  const locked = readOnly || busy;
  return (
    <RadioRows
      id="login-fills"
      label={fillsTitle()}
      title={fillsTitle()}
      {...(note === undefined ? {} : { note })}
      values={FILLS_CHOICES.map((choice) => choice.id)}
      value={value}
      onChange={(next) => !locked && onChange(next)}
    >
      {FILLS_CHOICES.map((choice) => (
        <ChoiceRow
          key={choice.id}
          id={`login-fills-${choice.id}`}
          title={choice.title}
          line={choice.line}
          selected={value === choice.id}
          disabled={locked}
          onPress={() => onChange(choice.id)}
        />
      ))}
    </RadioRows>
  );
}
