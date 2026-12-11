// What a request to change the Vault opens: an edit finds its one record, anything else adds, and a level asks in the dock.
import type { VaultAsk } from "@sylo/protocol/client/vault-requests";
import { describe, expect, it } from "vitest";

import { askedChoices, planVaultRequest } from "./requests";
import type { VaultCardEntry, VaultLogin } from "./types";

const login = (id: string, domain: string, account: string): VaultLogin => ({ id, kind: "login", site: { domain }, account, savedAt: 1 });
const card = (id: string, nickname: string | undefined): VaultCardEntry => ({
  id,
  kind: "card",
  brand: "Visa",
  last4: "4242",
  expires: "08/28",
  savedAt: 1,
  ...(nickname === undefined ? {} : { nickname }),
});

const vault = {
  logins: [login("a", "netflix.com", "a···@example.com"), login("b", "github.com", "b···@example.com"), login("c", "github.com", "c···@example.com")],
  cards: [card("v", "Work Visa"), card("t", "Travel"), card("t2", "travel"), card("n", undefined)],
};

describe("planning a request to change the Vault", () => {
  it("opens Add a login prefilled with the site and username", () => {
    expect(planVaultRequest({ what: "login", op: "add", site: "netflix.com", username: "ana@example.com" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      params: { site: "netflix.com", account: "ana@example.com" },
    });
    expect(planVaultRequest({ what: "login", op: "add", site: "netflix.com" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      params: { site: "netflix.com" },
    });
  });

  it("opens no form for a login your Sylo is making: the dock asks the device's check", () => {
    expect(planVaultRequest({ what: "login", op: "make", site: "example.com", username: "ana@example.com" }, vault)).toEqual({ kind: "make" });
  });

  it("passes the sign-in choices the ask carries as route params", () => {
    expect(planVaultRequest({ what: "login", op: "add", site: "google.com", method: "social", provider: "Google", fills: "own" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      params: { site: "google.com", method: "social", provider: "Google", fills: "own" },
    });
    // an edit takes how it signs in, never who signs in with it
    expect(planVaultRequest({ what: "login", op: "edit", site: "netflix.com", method: "email" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      edit: "a",
      params: { site: "netflix.com", method: "email" },
    });
  });

  it("an edit that finds no one login opens Add with the site and how it signs in, and never who signs in", () => {
    const how = { method: "social", provider: "Google", fills: "own" } as const;
    expect(planVaultRequest({ what: "login", op: "edit", site: "github.com", ...how }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      params: { site: "github.com", method: "social", provider: "Google", fills: "own" },
    });
    expect(planVaultRequest({ what: "login", op: "edit", site: "hulu.com", method: "email" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      params: { site: "hulu.com", method: "email" },
    });
  });

  it("opens Add a login with every field empty when the ask names nothing", () => {
    expect(planVaultRequest({ what: "login", op: "add" }, vault)).toEqual({ kind: "open", route: "/settings/vault/add-login", params: {} });
    expect(planVaultRequest({ what: "login", op: "add", username: "ana@example.com" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      params: { account: "ana@example.com" },
    });
  });

  it("opens the one login whose site matches for an edit, and says nothing of finding it in the params", () => {
    expect(planVaultRequest({ what: "login", op: "edit", site: "netflix.com" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      edit: "a",
      params: { site: "netflix.com" },
    });
  });

  it("narrows by username when the ask names one, comparing the masks the Vault keeps", () => {
    expect(planVaultRequest({ what: "login", op: "edit", site: "github.com", username: "c@example.com" }, vault)).toMatchObject({ edit: "c" });
    expect(planVaultRequest({ what: "login", op: "edit", site: "netflix.com", username: "a@example.com" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-login",
      edit: "a",
      // the username the Vault holds stays, unless the person types another: a mask matches more than one address
      params: { site: "netflix.com" },
    });
  });

  it("falls back to Add, prefilled, when no login or several match", () => {
    const none = planVaultRequest({ what: "login", op: "edit", site: "example.org", username: "ana@example.com" }, vault);
    expect(none).toEqual({ kind: "open", route: "/settings/vault/add-login", params: { site: "example.org", account: "ana@example.com" } });
    const several = planVaultRequest({ what: "login", op: "edit", site: "github.com" }, vault);
    expect(several).toEqual({ kind: "open", route: "/settings/vault/add-login", params: { site: "github.com" } });
    expect(planVaultRequest({ what: "login", op: "edit", site: "netflix.com", username: "zed@example.com" }, vault)).not.toHaveProperty("edit");
  });

  it("opens Add a card with the nickname prefilled", () => {
    expect(planVaultRequest({ what: "card", op: "add", name: "Groceries" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-card",
      params: { nickname: "Groceries" },
    });
    expect(planVaultRequest({ what: "card", op: "add" }, vault)).toEqual({ kind: "open", route: "/settings/vault/add-card", params: {} });
  });

  it("opens the card whose nickname matches for an edit, whatever the case, else Add", () => {
    expect(planVaultRequest({ what: "card", op: "edit", name: "work visa" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-card",
      edit: "v",
      params: { nickname: "work visa" },
    });
    // two cards with that nickname, and none: never a guess
    expect(planVaultRequest({ what: "card", op: "edit", name: "Travel" }, vault)).not.toHaveProperty("edit");
    expect(planVaultRequest({ what: "card", op: "edit", name: "Rainy day" }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/add-card",
      params: { nickname: "Rainy day" },
    });
  });

  it("asks a level in the dock, with no form", () => {
    const ask: VaultAsk = { what: "autonomy", level: "conservative" };
    expect(planVaultRequest(ask, vault)).toEqual({ kind: "level", level: "conservative" });
  });
});

describe("planning a request for the person's details", () => {
  it("opens the details form with only the fields asked for", () => {
    expect(planVaultRequest({ what: "details", fields: ["name", "dob", "ktn"] }, vault)).toEqual({
      kind: "open",
      route: "/settings/vault/details",
      params: { fields: "name,dob,ktn" },
    });
  });

  it("keeps the form's order and carries no edit and no value", () => {
    const plan = planVaultRequest({ what: "details", fields: ["address", "name"] }, vault);
    expect(plan).toEqual({ kind: "open", route: "/settings/vault/details", params: { fields: "name,address" } });
    expect(plan).not.toHaveProperty("edit");
  });
});

describe("the choices a request leaves on Add a login", () => {
  it("preselects the method, a listed provider and who signs in", () => {
    expect(askedChoices({ method: "social", provider: "google", fills: "own" }, undefined, true)).toEqual({
      method: "social",
      provider: "Google",
      fills: "own",
    });
    expect(askedChoices({ method: "email", fills: "ask" }, undefined, true)).toEqual({ method: "email", fills: "ask" });
  });

  it("keeps a provider the list does not hold as Other with its name", () => {
    expect(askedChoices({ method: "social", provider: "Okta" }, undefined, true)).toEqual({ method: "social", provider: "Other", other: "Okta" });
  });

  it("ignores a provider without a social method, a method the form does not offer, and unknown words", () => {
    expect(askedChoices({ method: "email", provider: "Google" }, undefined, true)).toEqual({ method: "email" });
    expect(askedChoices({ method: "passkey" }, undefined, true)).toEqual({});
    expect(askedChoices({ method: "passkey" }, "passkey", true)).toEqual({ method: "passkey" });
    expect(askedChoices({ method: "sms", fills: "always" }, undefined, true)).toEqual({});
  });

  it("never preselects who signs in where the switch is not shown (a store build, an edit)", () => {
    expect(askedChoices({ method: "social", fills: "own" }, undefined, false)).toEqual({ method: "social" });
  });
});
