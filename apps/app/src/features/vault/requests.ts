/**
 * What your Sylo's request to change the Vault opens on this device (client protocol, rules 819 to 824). The ask carries only what isn't
 * secret: a site, a username, a card's nickname, a level. This reads the Vault's labels to say which form to open and how it is prefilled;
 * the person types the secret there themselves.
 *
 *   planVaultRequest({ what: "login", op: "edit", site: "netflix.com" }, vault)
 *     // { kind: "open", route: "/settings/vault/add-login", edit: "login-3", params: { site: "netflix.com" } }
 *
 * - An edit opens the one record that matches. Nothing or several matching opens the Add form prefilled instead, and the answer never says
 *   which: the server must not learn whether the Vault holds a login for a site (rule 598).
 * - A login may carry how it signs in (`method`, and `provider` for a social one) and, for an add, who signs in with it (`fills`): route params the screen
 *   only preselects.
 * - A login to add may name no site, or no username: the sheet opens with those fields empty and the person types them there, with the password.
 * - A login matches on its site, and on its username when the ask names one (the Vault's labels keep the username masked, so the masks are compared).
 * - A card matches on its nickname, whatever the case.
 * - Details open the personal details form with only the fields asked for (route param `fields`, a comma list), prefilled from what the book holds.
 * - A level is no form: the dock itself asks the person to pass the device's check. So is a login your Sylo is making: the check confirms it, and nothing is typed.
 */
import type { VaultAsk } from "@sylo/protocol/client/vault-requests";

import { maskAccount } from "./mask";
import { fieldsParam } from "./personal";
import { OTHER_PROVIDER, offeredMethods, PROVIDERS, type SignInChoice } from "./sign-in";
import type { SignInMethod, VaultCardEntry, VaultLogin } from "./types";

/** The Vault as the plan reads it: labels alone. */
export interface VaultLabels {
  readonly logins: readonly VaultLogin[];
  readonly cards: readonly VaultCardEntry[];
}

export type VaultRoute = "/settings/vault/add-login" | "/settings/vault/add-card" | "/settings/vault/details";

export type VaultPlan =
  | {
      readonly kind: "open";
      readonly route: VaultRoute;
      /** The record to edit, when the ask's matches exactly one; absent to add. */
      readonly edit?: string;
      /** The prefill, as route params: never a secret. */
      readonly params: Readonly<Record<string, string>>;
    }
  | { readonly kind: "level"; readonly level: Extract<VaultAsk, { what: "autonomy" }>["level"] }
  /** Your Sylo is making an account: no form, the dock asks the device's own check and the device signs `logins` (`ChatStore.grantLogins`). */
  | { readonly kind: "make" };

export function planVaultRequest(ask: VaultAsk, vault: VaultLabels): VaultPlan {
  if (ask.what === "autonomy") {
    return { kind: "level", level: ask.level };
  }
  if (ask.what === "details") {
    return { kind: "open", route: "/settings/vault/details", params: { fields: fieldsParam(ask.fields) } };
  }
  if (ask.what === "login" && ask.op === "make") {
    return { kind: "make" };
  }
  if (ask.what === "login") {
    const mask = ask.username === undefined ? undefined : maskAccount(ask.username);
    const matches =
      ask.op === "edit" && ask.site !== undefined
        ? vault.logins.filter((login) => login.site.domain === ask.site && (mask === undefined || login.account === mask))
        : [];
    const [only, ...more] = matches;
    // how it signs in, when the person said: the screen only preselects it (who signs in with it is asked for an add alone, and written only after its check)
    const how = {
      ...(ask.method === undefined ? {} : { method: ask.method }),
      ...(ask.provider === undefined ? {} : { provider: ask.provider }),
    };
    if (only !== undefined && more.length === 0) {
      // an edit keeps the username the Vault holds unless the person types another: a mask matches more than one address, so the ask's own
      // username is never put in its place
      return { kind: "open", route: "/settings/vault/add-login", edit: only.id, params: { site: ask.site as string, ...how } };
    }
    // an add that names no site opens the sheet with every field empty: the person types the site, the username and the password there
    const params = {
      ...(ask.site === undefined ? {} : { site: ask.site }),
      ...(ask.username === undefined ? {} : { account: ask.username }),
      ...how,
      ...(ask.fills === undefined ? {} : { fills: ask.fills }),
    };
    return { kind: "open", route: "/settings/vault/add-login", params };
  }
  const nickname = ask.name?.trim();
  const wanted = nickname?.toLowerCase();
  const params: Record<string, string> = nickname === undefined || nickname === "" ? {} : { nickname };
  const matches = ask.op === "edit" && wanted !== undefined ? vault.cards.filter((card) => card.nickname?.trim().toLowerCase() === wanted) : [];
  const [only, ...more] = matches;
  return { kind: "open", route: "/settings/vault/add-card", ...(only !== undefined && more.length === 0 ? { edit: only.id } : {}), params };
}

/** The choices a request left on Add a login, as the screen starts from them: what is offered, and only for the person to change or keep. */
export interface AskedChoices {
  readonly method?: SignInChoice;
  /** The provider's list entry, or `OTHER_PROVIDER` with its own name in `other`. */
  readonly provider?: string;
  readonly other?: string;
  /** Who signs in with it, preselected: writing `own` still takes the passkey check (`addFills`). */
  readonly fills?: "ask" | "own";
}

/**
 * The route params of a request as the screen reads them. A method the form does not offer is ignored, a provider only with a social method, and who signs in
 * only for an add on a build that shows the switch (`showsFills`).
 */
export function askedChoices(
  params: { readonly method?: string; readonly provider?: string; readonly fills?: string },
  held: SignInMethod | undefined,
  showsFills: boolean,
): AskedChoices {
  const method = offeredMethods(held).find((offered) => offered.id === params.method)?.id;
  const named = method === "social" ? params.provider?.trim() : undefined;
  const listed = (PROVIDERS as readonly string[]).find((provider) => provider.toLowerCase() === named?.toLowerCase());
  const provider = listed ?? (named ? OTHER_PROVIDER : undefined);
  return {
    ...(method === undefined ? {} : { method }),
    ...(provider === undefined ? {} : { provider }),
    ...(provider === OTHER_PROVIDER && named ? { other: named } : {}),
    ...(showsFills && (params.fills === "ask" || params.fills === "own") ? { fills: params.fills } : {}),
  };
}
