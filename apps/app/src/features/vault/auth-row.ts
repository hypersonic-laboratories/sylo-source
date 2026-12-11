import { t } from "@lingui/core/macro";
/**
 * The Edit and Add login form's "Authenticator code" row: what it says under its title and at its end. A login that already has a code
 * reads as Added (the code is shown, with Show and Remove, on the login's own page), never as if no key were stored.
 */
export function authenticatorRow(state: { open: boolean; typed: boolean; kept: boolean }): { line?: string; detail?: string } {
  if (state.open) return {};
  if (state.typed) return { detail: t`Added` };
  if (state.kept) return { line: t`Kept with this login`, detail: t`Added` };
  return { line: t`Add the key if the site asks for a code`, detail: t`Add` };
}
