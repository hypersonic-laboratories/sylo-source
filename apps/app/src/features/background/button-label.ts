import { plural, t } from "@lingui/core/macro";
import type { Tally } from "./model";

/** The button's name, for a screen reader and the large-content viewer alike. */
export const buttonName = (): string => t`Background tasks`;

/** What a screen reader hears of the button: its name, then how many are running, or that one needs you. */
export function buttonLabel(tally: Tally): string {
  const name = buttonName();
  if (tally.asking > 0) return plural(tally.asking, { one: `${name}, one needs you`, other: `${name}, # need you` });
  const running = tally.working;
  if (running > 0) return t`${name}, ${running} running`;
  return tally.finished > 0 ? t`${name}, all done` : name;
}
