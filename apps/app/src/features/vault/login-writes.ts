/**
 * What the Add and Edit a login form hands the Vault, as plain values: the choice "Password" is no method at all (rule 122 holds a `method`
 * only for a way in that is not the password, so a device before it reads every password login this writes), the others are the method.
 */
import type { SignInChoice } from "./sign-in";
import type { LoginInput, useVault } from "./store";
import type { LoginFills } from "./types";

type Edit = Parameters<ReturnType<typeof useVault.getState>["editLogin"]>[1];

type Typed = {
  readonly choice: SignInChoice;
  readonly account: string;
  readonly password: string;
  /** Who a social account is with, as typed or picked; empty when none. */
  readonly provider: string;
};

/** A new login. `fills` is who answers a sign-in with it, when the form writes one (./fills.ts `fillsToWrite`). */
export function newLogin(site: string, { choice, account, password, provider }: Typed, authenticator: string, fills?: LoginFills): LoginInput {
  const usesPassword = choice === "password";
  return {
    site,
    account,
    ...(usesPassword && password ? { password } : {}),
    ...(usesPassword ? {} : { method: choice }),
    ...(choice === "social" && provider ? { provider } : {}),
    ...(authenticator ? { authenticator } : {}),
    ...(fills ? { fills } : {}),
  };
}

/**
 * An edit: a site typed moves the login there, a password typed replaces the one kept, and moving off Password (`dropsPassword`) removes it;
 * back to Password sends no method.
 */
export function editedLogin(site: string, { choice, account, password, provider }: Typed, dropsPassword: boolean): Edit {
  const usesPassword = choice === "password";
  return {
    site,
    account,
    ...(usesPassword && password ? { password } : dropsPassword ? { password: null } : {}),
    method: usesPassword ? null : choice,
    provider: choice === "social" ? provider : null,
  };
}
