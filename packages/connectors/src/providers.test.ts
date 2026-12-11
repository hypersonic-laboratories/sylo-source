// The provider table: every definition in it passes the spec's check, Gmail's is the spec's worked example, and an ID token gives the account.
import { readFileSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, VectorFields, type VectorValue, vectorFilePath } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { idTokenAccount, idTokenEmailAccount } from "./account.ts";
import { notionAccount } from "./allowlist/notion.ts";
import { checkProvider, clientSettingCandidates, clientSettingNames, grantedLevel, levelAllows, type ProviderDefinition } from "./definition.ts";
import { parseForm, serializeForm } from "./form.ts";
import { GMAIL, GOOGLE_CALENDAR_CONNECTOR, OUTLOOK_CONNECTOR, PROVIDERS, providerFor, providersServing } from "./providers.ts";
import { FAKE_PROVIDER } from "./testing.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("connectors", 1), repoRoot), "utf8"), "connectors", 1);

function data(definition: ProviderDefinition): unknown {
  const { account: _, ...rest } = definition;
  return JSON.parse(JSON.stringify(rest));
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

describe("the provider table", () => {
  test.for([...PROVIDERS.values(), FAKE_PROVIDER].map((definition) => [definition.id, definition] as const))("%s passes the spec's check", ([, definition]) => {
    expect(checkProvider(data(definition))).toEqual({ ok: true });
  });

  test("holds Gmail exactly as the spec's worked example gives it", () => {
    const example = file.cases.find((vector) => vector.id === "check-provider-gmail");
    expect(example).toBeDefined();
    expect(data(GMAIL)).toEqual(plain(example?.inputs.get("definition") ?? null));
  });

  test("finds providers by id and by the namespaces they serve", () => {
    expect(providerFor("gmail")).toBe(GMAIL);
    expect(providerFor("toString")).toBeUndefined();
    expect(providersServing("mail")).toEqual([GMAIL, OUTLOOK_CONNECTOR.native]);
    expect(providersServing("calendar")).toEqual([GOOGLE_CALENDAR_CONNECTOR.native, OUTLOOK_CONNECTOR.native]);
  });

  test("names each provider's client settings after its family, if it has one, and then its id", () => {
    expect(clientSettingCandidates(GMAIL)).toEqual([
      { clientId: "GOOGLE_CLIENT_ID", clientSecret: "GOOGLE_CLIENT_SECRET" },
      { clientId: "GMAIL_CLIENT_ID", clientSecret: "GMAIL_CLIENT_SECRET" },
    ]);
    expect(clientSettingCandidates({ id: "outlook" })).toEqual([{ clientId: "OUTLOOK_CLIENT_ID", clientSecret: "OUTLOOK_CLIENT_SECRET" }]);
    expect(clientSettingNames("gmail")).toEqual({ clientId: "GMAIL_CLIENT_ID", clientSecret: "GMAIL_CLIENT_SECRET" });
    expect(clientSettingNames("example-mail")).toEqual({ clientId: "EXAMPLE_MAIL_CLIENT_ID", clientSecret: "EXAMPLE_MAIL_CLIENT_SECRET" });
  });
});

describe("levels", () => {
  test("allow what the levels below allow", () => {
    expect(levelAllows("act", "read")).toBe(true);
    expect(levelAllows("draft", "draft")).toBe(true);
    expect(levelAllows("draft", "act")).toBe(false);
  });

  test("a consent that granted every scope of Gmail's draft gives draft", () => {
    expect(grantedLevel(GMAIL.scopes, "act", GMAIL.scopes.draft ?? [])).toEqual({ ok: true, level: "draft" });
  });
});

describe("an ID token's account", () => {
  const token = (claims: unknown) => `e30.${encodeBase64url(new TextEncoder().encode(JSON.stringify(claims)))}.c2ln`;

  test("is its sub and email", () => {
    expect(idTokenAccount({ id_token: token({ sub: "1081", email: "ana@example.com", email_verified: true }) })).toEqual({
      subject: "1081",
      label: "ana@example.com",
    });
  });

  test("named by the address alone is its email in lower case, as Composio names a calendar's connection", () => {
    expect(idTokenEmailAccount({ id_token: token({ sub: "1081", email: "Ana@Example.com", email_verified: true }) })).toEqual({
      subject: "ana@example.com",
      label: "Ana@Example.com",
    });
  });

  test("is none when the provider says the address isn't verified, whichever claim names the account", () => {
    const unverified = { id_token: token({ sub: "1081", email: "ana@example.com", email_verified: false }) };
    expect(idTokenAccount(unverified)).toBeUndefined();
    expect(idTokenEmailAccount(unverified)).toBeUndefined();
  });

  test.for([
    ["no ID token", {}],
    ["no email", { id_token: token({ sub: "1081" }) }],
    ["an empty subject", { id_token: token({ sub: "", email: "ana@example.com" }) }],
    ["a control character", { id_token: token({ sub: "1081", email: "ana\u0007@example.com" }) }],
    ["a payload that isn't base64url", { id_token: "e30.***.c2ln" }],
    ["a payload that isn't JSON", { id_token: `e30.${encodeBase64url(new TextEncoder().encode("{"))}.c2ln` }],
  ] as const)("is none with %s", ([, answer]) => {
    expect(idTokenAccount(answer)).toBeUndefined();
  });
});

describe("Notion's account", () => {
  const answer = { access_token: "a", workspace_id: "w-1234", user_id: "u-5678", workspace_name: "Home", bot_id: "b-9" };

  test("is the person in the workspace, which the token endpoint names in the exchange's answer alone, and the workspace's name", () => {
    expect(notionAccount(answer)).toEqual({ subject: "w-1234:u-5678", label: "Home" });
  });

  test("is labelled Notion when the workspace has no name the record can keep", () => {
    expect(notionAccount({ ...answer, workspace_name: undefined })).toEqual({ subject: "w-1234:u-5678", label: "Notion" });
    expect(notionAccount({ ...answer, workspace_name: "Ho\u0007me" })?.label).toBe("Notion");
    expect(notionAccount({ ...answer, workspace_name: "x".repeat(121) })?.label).toBe("Notion");
  });

  test.for([
    ["no workspace", { ...answer, workspace_id: undefined }],
    ["no person", { ...answer, user_id: undefined }],
    ["an empty workspace", { ...answer, workspace_id: "" }],
    ["a control character", { ...answer, user_id: "u\u0000" }],
    ["a number for an id", { ...answer, user_id: 5 }],
  ] as const)("is none with %s", ([, bad]) => {
    expect(notionAccount(bad)).toBeUndefined();
  });

  test("keeps within what a record holds: ids of at most 120 characters each", () => {
    expect(notionAccount({ ...answer, workspace_id: "w".repeat(121) })).toBeUndefined();
    expect(notionAccount({ ...answer, workspace_id: "w".repeat(120), user_id: "u".repeat(120) })?.subject.length).toBe(241);
  });
});

describe("forms", () => {
  test("serialize as URLSearchParams does", () => {
    const pairs = [
      ["scope", "openid https://example.com/a"],
      ["odd", "*-._~!'()é"],
    ] as const;
    expect(serializeForm(pairs)).toBe(new URLSearchParams(pairs.map(([name, value]) => [name, value])).toString());
  });

  test("parse as URLSearchParams does", () => {
    // biome-ignore lint/security/noSecrets: a query of percent-escapes, which only looks random.
    const query = "a=1&&b=x+y&c=%41%zz&d&e=%E2%82%AC&a=2";
    expect(parseForm(query)).toEqual([...new URLSearchParams(query)]);
  });
});
