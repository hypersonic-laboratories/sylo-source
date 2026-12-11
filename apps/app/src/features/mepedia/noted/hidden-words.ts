import { t } from "@lingui/core/macro";

/** What a sensitive fact says in place of its words (rule 371): written here once, and every screen that hides a fact draws it from here. */
export function sensitiveFact(): string {
  return t`A sensitive fact`;
}

/** What a sensitive fact's Show says and does, in the row, the sheet and everywhere a hidden fact is drawn. */
export const SHOW_FACT = {
  get label() {
    return t`Show`;
  },
  get hint() {
    return t`Shows this sensitive fact`;
  },
};
