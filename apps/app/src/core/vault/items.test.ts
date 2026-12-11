// The values the app builds for the crypto core's vault calls, held to the crypto objects spec's vectors: an item's members as `seal_vault`
// takes them, a fill's contents as `seal_fill` takes them, and the members rules 122 and 124 refuse never built at all. The origins a person
// types, and the never-fill match, by rule 124 and rule 122's `host`.
import type { TapeMap, TapeValue } from "@sylo/crypto";
import { parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import part2 from "../../../../../docs/specs/crypto-objects/v1.part2.vectors.json" with { type: "json" };
import part3 from "../../../../../docs/specs/crypto-objects/v1.part3.vectors.json" with { type: "json" };
import vectors from "../../../../../docs/specs/crypto-objects/v1.vectors.json" with { type: "json" };
import { covers, fillContents, hostOf, itemOf, loginContents, neverFillContents, originFrom } from "./items.ts";
import type { VaultItem } from "./keys.ts";

const file = parseVectorFile(
  [vectors, part2, part3].map((part) => JSON.stringify(part)),
  "crypto-objects",
  1,
);

function plain(value: VectorValue): TapeValue {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : (value as TapeValue);
}

function vector(id: string): VectorCase {
  const found = file.cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`no case ${id}`);
  }
  return found;
}

/** What a case that must succeed gives as `name`. */
function expectedMap(id: string, name: string): TapeMap {
  const found = vector(id);
  if ("error" in found) {
    throw new Error(`${id} refuses`);
  }
  return plain(found.expected.get(name)) as TapeMap;
}

function inputMap(id: string, name: string): TapeMap {
  return plain(vector(id).inputs.get(name)) as TapeMap;
}

/** A vault item's own members, as a device hands them to the core: the item but what the core adds itself (rule 122). */
function contentsOf(item: TapeMap): TapeMap {
  const added = new Set(["v", "type", "schema", "account", "item", "version", "at"]);
  return Object.fromEntries(Object.entries(item).filter(([name]) => !added.has(name)));
}

describe("an item's members, as seal_vault takes them", () => {
  test("a login with only what it needs, its origins sorted", () => {
    const item = inputMap("seal-vault-login-least", "item");
    const origins = [...(item.origins as string[])].reverse();
    expect(loginContents({ origins, password: String(item.password) })).toEqual(contentsOf(item));
  });

  test("a login with no password holds a username, and says how it signs in", () => {
    const item = inputMap("seal-vault-login-least", "item");
    const origins = item.origins as string[];
    expect(loginContents({ origins, username: "ana@example.com" })).toEqual({ kind: "login", origins, username: "ana@example.com" });
    expect(loginContents({ origins, username: "ana@example.com", method: "social", provider: "Google" })).toEqual({
      kind: "login",
      origins,
      username: "ana@example.com",
      method: "social",
      provider: "Google",
    });
    expect(loginContents({ origins, password: "x1", method: "passkey" })).toEqual({ kind: "login", origins, password: "x1", method: "passkey" });
  });

  test("a login with neither a username nor a password, an unknown method, or a provider off the social method is never built", () => {
    const origins = (inputMap("seal-vault-login-least", "item").origins as string[]).slice();
    expect(loginContents({ origins })).toBeUndefined();
    expect(loginContents({ origins, method: "email" })).toBeUndefined();
    expect(loginContents({ origins, username: "ana", method: "sms" as never })).toBeUndefined();
    expect(loginContents({ origins, username: "ana", provider: "Google" })).toBeUndefined();
    expect(loginContents({ origins, username: "ana", method: "email", provider: "Google" })).toBeUndefined();
    expect(loginContents({ origins, username: "ana", method: "social", provider: "x".repeat(41) })).toBeUndefined();
    expect(loginContents({ origins, username: "ana", method: "social", provider: "x".repeat(40) })).toBeDefined();
  });

  test.for(["seal-vault-login-no-password", "seal-vault-login-social", "seal-vault-login-social-other", "seal-vault-login-email", "seal-vault-login-passkey"])(
    "%s, as the spec's vector has it",
    (id) => {
      const item = inputMap(id, "item");
      const text = (name: string) => (typeof item[name] === "string" ? { [name]: item[name] as string } : {});
      expect(
        loginContents({
          origins: item.origins as string[],
          ...text("username"),
          ...text("password"),
          ...(typeof item.method === "string" ? { method: item.method as never } : {}),
          ...text("provider"),
        }),
      ).toEqual(contentsOf(item));
    },
  );

  test("a login with a username, a title and a note", () => {
    const item = inputMap("seal-vault-login-least", "item");
    const note = ["Line one.", "Line two."].join(String.fromCharCode(10));
    const fields = { origins: item.origins as string[], username: "ana@example.com", password: String(item.password), title: "Example", note };
    expect(loginContents(fields)).toEqual({ ...contentsOf(item), ...fields });
  });

  test("a site never filled", () => {
    const item = inputMap("seal-vault-never-fill", "item");
    expect(neverFillContents(String(item.host))).toEqual(contentsOf(item));
    expect(neverFillContents("bank")).toBeUndefined();
  });

  // Each case whose item breaks a member rule 122 or 124 sets for a login: the app builds no such value, so the core never sees one.
  test.for([
    "seal-vault-no-username-or-password",
    "seal-vault-method-sms",
    "seal-vault-method-password",
    "seal-vault-method-empty",
    "seal-vault-provider-no-method",
    "seal-vault-provider-password",
    "seal-vault-provider-empty",
    "seal-vault-provider-41",
    "seal-vault-origins-none",
    "seal-vault-origins-17",
    "seal-vault-origin-trailing-dot",
    "seal-vault-origin-ipv4",
    "seal-vault-origin-upper",
    "seal-vault-origin-443",
    "seal-vault-origin-leading-zero",
    "seal-vault-origin-http",
    "seal-vault-origin-path",
    "seal-vault-origin-label-64",
    "seal-vault-origin-one-label",
    "seal-vault-username-empty",
    "seal-vault-username-1025",
    "seal-vault-username-control",
    "seal-vault-password-1025",
    "seal-vault-password-line-feed",
    "seal-vault-title-201",
    "seal-vault-note-10001",
    "seal-vault-note-tab",
  ])("%s is never built", (id) => {
    const refused = vector(id);
    expect("error" in refused && refused.error).toBe("invalid_object");
    const item = inputMap(id, "item");
    const origins = Array.isArray(item.origins) ? (item.origins as string[]) : [];
    const text = (name: string) => (typeof item[name] === "string" ? { [name]: item[name] as string } : {});
    const fields = { origins, ...text("password"), ...text("username"), ...text("title"), ...text("note"), ...text("method"), ...text("provider") };
    expect(loginContents(fields as Parameters<typeof loginContents>[0])).toBeUndefined();
  });

  test("an item the core opened, read back with every member it holds", () => {
    const opened = expectedMap("open-vault-login", "item");
    const login: VaultItem = {
      kind: "login",
      item: String(opened.item),
      version: Number(opened.version),
      at: Number(opened.at),
      origins: opened.origins as string[],
      password: String(opened.password),
      username: String(opened.username),
      method: null,
      provider: null,
      title: null,
      note: null,
    };
    expect(itemOf(login)).toEqual({
      kind: "login",
      id: opened.item,
      version: 1,
      at: opened.at,
      origins: opened.origins,
      username: opened.username,
      password: opened.password,
    });
    const site = expectedMap("open-vault-never-fill", "item");
    expect(itemOf({ kind: "never-fill", item: String(site.item), version: 3, at: Number(site.at), host: String(site.host) })).toEqual({
      kind: "never-fill",
      id: site.item,
      version: 3,
      at: site.at,
      host: "bank.example",
    });
  });
});

describe("a fill's contents, as seal_fill takes them", () => {
  test.for(["seal-fill-saved", "seal-fill-typed", "seal-fill-no-username", "seal-fill-no-password", "seal-fill-code"])("%s", (id) => {
    const contents = inputMap(id, "contents");
    const [origin = ""] = contents.origins as string[];
    const place = { origin, top: String(contents.top), exp: Number(contents.exp) };
    const built =
      contents.kind === "code"
        ? fillContents({ kind: "code", ...place, code: String(contents.code) })
        : fillContents({
            kind: "login",
            ...place,
            ...(typeof contents.username === "string" ? { username: contents.username } : {}),
            ...(typeof contents.password === "string" ? { password: contents.password } : {}),
            ...(typeof contents.item === "string" ? { item: contents.item } : {}),
          });
    expect(built).toEqual(contents);
  });
});

describe("a site as the person types it", () => {
  test.for([
    ["netflix.com", "https://netflix.com"],
    ["  Netflix.COM ", "https://netflix.com"],
    // biome-ignore lint/security/noSecrets: a made-up address with a path, a query and a fragment, which the origin leaves out.
    ["https://www.netflix.com/login?next=1#x", "https://www.netflix.com"],
    ["www.example.com.", "https://www.example.com"],
    ["example.com:443", "https://example.com"],
    ["example.com:8443/path", "https://example.com:8443"],
    ["xn--bcher-kva.example", "https://xn--bcher-kva.example"],
    // an http address is the same host's https origin, as an import takes it: its port 80 (or 443) left out, another kept
    ["http://netflix.com", "https://netflix.com"],
    ["HTTP://Forum.Example.com:80/login", "https://forum.example.com"],
    ["http://example.com:443", "https://example.com"],
    ["http://example.com:8080", "https://example.com:8080"],
    ["https://example.com:80", "https://example.com:80"],
  ])("%s is %s", ([typed, origin]) => {
    expect(originFrom(typed ?? "")).toBe(origin);
  });

  test.for([
    "netflix",
    "",
    "http://",
    "http://ana@example.com",
    "http://192.0.2.1",
    "ftp://example.com",
    "ana@example.com",
    "192.0.2.1",
    "example.com:0",
    "example.com:065",
    "bücher.example",
    "-a.example",
  ])("%j is no site", (typed) => {
    expect(originFrom(typed)).toBeUndefined();
  });

  test("a never-fill host covers itself and its subdomains, and no other host", () => {
    expect(hostOf("https://login.example.com:8443")).toBe("login.example.com");
    expect(covers("bank.example", "bank.example")).toBe(true);
    expect(covers("bank.example", "login.bank.example")).toBe(true);
    expect(covers("bank.example", "notbank.example")).toBe(false);
    expect(covers("bank.example", "bank.example.com")).toBe(false);
  });
});
