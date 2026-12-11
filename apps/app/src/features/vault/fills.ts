import { t } from "@lingui/core/macro";
/**
 * The per-login switch (crypto objects spec, rule 122, `ext.fills`; client protocol, rule 593): who answers a sign-in with one saved login,
 * "Ask me first" or "On its own". Words and rules for Add a login and the login's own page; the writing is `useVault.setFills` / `keepLogin`.
 *
 * - Add starts on the person's last choice on a login (`lastFills`), else "Ask me first". A login that says nothing is answered by itself, so the switch shows "On its own" for it (`resolved`).
 * - Add writes the value explicitly. `own` only after a passkey confirmation that names it, which makes the choice theirs (rules 222, 821 and 822); `ask`
 *   is the safe way and needs none, so a device that cannot confirm writes `ask`.
 * - A change on a saved login is written only after that confirmation too (`changeFills`), and never on a device that cannot confirm: there the
 *   switch is read-only, showing what it holds.
 */
import { confirmWithPasskey, type PasskeyResult } from "./passkey";
import { useVault } from "./store";
import type { LoginFills, VaultLogin } from "./types";

/** The section's heading. It has no line of its own under it: each choice says what it does. */
export const fillsTitle = (): string => t`When your Sylo signs in`;

/** The two choices, in order, each with its one line. */
export const FILLS_CHOICES: readonly { readonly id: LoginFills; readonly title: string; readonly line: string }[] = [
  {
    id: "ask",
    get title() {
      return t`Ask me first`;
    },
    get line() {
      return t`Before every sign-in or fill with this login.`;
    },
  },
  {
    id: "own",
    get title() {
      return t`On its own`;
    },
    get line() {
      return t`Even when your phone is away.`;
    },
  },
];

/**
 * Where Add's switch starts: the choice the person made on the login saved most recently that says one (Add writes it explicitly, the login's page
 * changes it), else "Ask me first". A login that says nothing (an import, one saved before the switch) is not a choice anyone made.
 */
export function lastFills(logins: readonly Pick<VaultLogin, "fills" | "savedAt">[]): LoginFills {
  let last: { at: number; fills: LoginFills } | undefined;
  for (const login of logins) {
    if (login.fills !== undefined && (last === undefined || login.savedAt > last.at)) last = { at: login.savedAt, fills: login.fills };
  }
  return last?.fills ?? "ask";
}

/** The value a login shows: its own word, else `own`: a login that says nothing is answered by itself. */
export const resolved = (fills: LoginFills | undefined): LoginFills => fills ?? "own";

/** What a saved login's page says under the choices. */
export const laterLine = (check: string): string => t`Changing this later asks for ${check}.`;

/** What a device that cannot confirm it is the person says where the choices cannot be changed. */
export const readOnlyLine = (): string => t`This device can’t confirm it’s you, so this can’t be changed here. Use a device that can.`;

/** The prompt of the check that makes a choice the person's own. */
export const confirmReason = (site: string, next: LoginFills): string =>
  next === "own" ? t`Let your Sylo use your ${site} login on its own` : t`Have your Sylo ask before using your ${site} login`;

/** What a change came to: made, or why nothing was written. */
export type FillsChange = { readonly ok: true } | { readonly ok: false; readonly why: "cancelled" | "failed" | "unable" | "refused"; readonly message: string };

/** The words for a change that was not made: nothing changed, and what to do. */
export function notChanged(why: "cancelled" | "failed" | "unable" | "refused"): string {
  switch (why) {
    case "cancelled":
      return t`Nothing changed. The check was cancelled or timed out.`;
    case "unable":
      return readOnlyLine();
    case "failed":
      return t`Couldn’t check that it’s you, so nothing changed. Try again.`;
    case "refused":
      return t`Your Vault couldn’t keep it, so nothing changed. Try again.`;
  }
}

export interface FillsDeps {
  readonly confirm: (reason: string) => Promise<PasskeyResult>;
  readonly write: (id: string, fills: LoginFills) => Promise<{ readonly ok: boolean }>;
}

const live: FillsDeps = { confirm: confirmWithPasskey, write: (id, fills) => useVault.getState().setFills(id, fills) };

/**
 * Changes a saved login's choice: the person's passkey confirms it first, and only a passed check writes. A check that fails, is dismissed or cannot be
 * made writes nothing, so the login is as it was.
 */
export async function changeFills(id: string, site: string, next: LoginFills, deps: FillsDeps = live): Promise<FillsChange> {
  const checked = await deps.confirm(confirmReason(site, next));
  if (checked !== "ok") {
    const why = checked === "cancelled" || checked === "unable" ? checked : "failed";
    return { ok: false, why, message: notChanged(why) };
  }
  const written = await deps.write(id, next);
  return written.ok ? { ok: true } : { ok: false, why: "refused", message: notChanged("refused") };
}

/** What Add writes for the choice it shows, or why nothing was saved. */
export type AddFills = { readonly ok: true; readonly fills?: LoginFills } | { readonly ok: false; readonly why: "cancelled" | "failed" | "unable" };

/**
 * What Add writes for the choice it shows: `ask` on a device that cannot confirm (only `own` needs the person's
 * check) and for `ask` as it is; `own` only after a passkey check that names it (`confirmReason`), always its own: the check of a request that asked for the
 * login says nothing of "On its own", so it never covers it. A check that fails or is dismissed saves nothing.
 */
export async function addFills(
  input: {
    readonly choice: LoginFills;
    readonly canConfirm: boolean | undefined;
    readonly site: string;
  },
  deps: Pick<FillsDeps, "confirm"> = live,
): Promise<AddFills> {
  if (input.choice === "ask" || input.canConfirm !== true) return { ok: true, fills: "ask" };
  const checked = await deps.confirm(confirmReason(input.site, "own"));
  if (checked !== "ok") return { ok: false, why: checked === "cancelled" || checked === "unable" ? checked : "failed" };
  return { ok: true, fills: "own" };
}
