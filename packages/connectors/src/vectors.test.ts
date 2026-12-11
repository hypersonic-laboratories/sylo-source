// Runs the connectors spec's vectors for the framework's operations: checking a definition, the level a consent grants, the consent URL
// your Sylo sends, checking a connector's entry, and the backend new connections use. Records are decoded by @sylo/protocol and the device's check of a consent URL is the app's: each runs its own.
import { readFileSync } from "node:fs";
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type CatalogueRow, checkCatalogue } from "./catalogue.ts";
import { genericEntry } from "./catalogue-entry.ts";
import { consentUrl } from "./consent.ts";
import { checkCustomConsent } from "./custom/consent.ts";
import { customOrigin } from "./custom/origin.ts";
import { checkProvider, grantedLevel, type OfferedScopes, type PermissionLevel, type ProviderData, providerErrorCodes } from "./definition.ts";
import { type Backend, checkConnector, chooseBackend, connectorErrorCodes } from "./entry.ts";
import { allowedClasses, changePermissions, checkPermissionsAction, permissionsErrorCodes } from "./permissions.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("connectors", 1), repoRoot), "utf8"), "connectors", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "connector framework (packages/connectors)";
const OPERATIONS = [
  "check_provider",
  "granted_level",
  "consent_url",
  "check_connector",
  "choose_backend",
  "allowed_classes",
  "change_permissions",
  "check_permissions_action",
  "check_custom_origin",
  "check_custom_consent",
  "generic_entry",
  "check_catalogue",
];
const ours = file.cases.filter((vector) => OPERATIONS.includes(vector.operation));

describe(`connectors ${file.version.major}.${file.version.minor}`, () => {
  test.for(ours)("$id", async (vector) => {
    await check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });

  test("covers every code checking a definition reports", () => {
    const codes = ours.filter((vector) => vector.operation === "check_provider").flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(new Set(codes)).toEqual(new Set(providerErrorCodes));
  });

  test("covers every code the custom consent check reports", () => {
    const codes = ours.filter((vector) => vector.operation === "check_custom_consent").flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(new Set(codes)).toEqual(new Set(["wrong_endpoint", "wrong_redirect"]));
  });

  test("covers every code checking a change of permissions reports", () => {
    const codes = ours.filter((vector) => vector.operation === "change_permissions").flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(new Set(codes)).toEqual(new Set(permissionsErrorCodes));
  });

  test("covers every code checking an entry reports", () => {
    const codes = ours.filter((vector) => vector.operation === "check_connector").flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(new Set(codes)).toEqual(new Set(connectorErrorCodes));
  });
});

async function check(vector: VectorCase): Promise<void> {
  const { inputs } = vector;
  switch (vector.operation) {
    case "check_provider": {
      const checked = checkProvider(plain(inputs.get("definition")));
      expect(checked).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true });
      if (!("error" in vector)) {
        expect(vector.expected.get("accepted")).toBe(true);
      }
      return;
    }
    case "granted_level": {
      const scopes = plain(inputs.get("scopes")) as OfferedScopes;
      const granted = plain(inputs.get("granted")) as string[];
      const level = grantedLevel(scopes, inputs.text("asked") as PermissionLevel, granted);
      expect(level).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, level: vector.expected.text("level") });
      return;
    }
    case "consent_url": {
      const made = await consentUrl({
        definition: plain(inputs.get("definition")) as ProviderData,
        clientId: inputs.text("client_id"),
        callback: inputs.text("callback"),
        level: inputs.text("level") as PermissionLevel,
        state: inputs.text("state"),
        verifier: inputs.text("verifier"),
      });
      if ("error" in vector) {
        expect(made).toEqual({ ok: false, code: vector.error });
        return;
      }
      const challenge = vector.expected.names().includes("challenge") ? { challenge: vector.expected.text("challenge") } : {};
      expect(made).toEqual({ ok: true, url: vector.expected.text("url"), ...challenge });
      return;
    }
    case "check_custom_origin": {
      expect(customOrigin(inputs.text("url"), plain(inputs.get("own")) as string[]).ok).toBe(!("error" in vector));
      if ("error" in vector) {
        expect(vector.error).toBe("invalid_origin");
      }
      return;
    }
    case "check_custom_consent": {
      const checked = checkCustomConsent(inputs.text("url"), { authOrigin: inputs.text("auth_origin"), callback: inputs.text("callback") });
      expect(checked).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true });
      return;
    }
    case "check_connector":
    case "choose_backend":
      checkEntry(vector);
      return;
    case "generic_entry":
    case "check_catalogue":
      checkCatalogueVector(vector);
      return;
    case "allowed_classes":
    case "change_permissions":
    case "check_permissions_action":
      checkPermissions(vector);
      return;
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

/** A connector's entry, and the backend its new connections use (rules 45 and 47). */
function checkEntry(vector: VectorCase): void {
  const { inputs } = vector;
  if (vector.operation === "choose_backend") {
    const setting = inputs.names().includes("setting") ? inputs.text("setting") : undefined;
    expect(chooseBackend(plain(inputs.get("backends")) as Backend[], setting)).toBe("error" in vector ? undefined : vector.expected.text("backend"));
    return;
  }
  const checked = checkConnector(plain(inputs.get("entry")), plain(inputs.get("managed")) as string[]);
  expect(checked).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true });
  if (!("error" in vector)) {
    expect(vector.expected.get("accepted")).toBe(true);
  }
}

const asRow = (value: unknown): CatalogueRow => {
  const [slug = "", name = "", host = "", group = "", access = "o", version = ""] = value as string[];
  return { slug, name, host, group, access: access as CatalogueRow["access"], version };
};

/** An entry made from a catalogue row, and a recorded catalogue's checks (rules 132 and 133). */
function checkCatalogueVector(vector: VectorCase): void {
  const { inputs } = vector;
  if (vector.operation === "generic_entry") {
    const entry = genericEntry(asRow(plain(inputs.get("row"))));
    if ("error" in vector) {
      expect(entry).toBeUndefined();
      expect(vector.error).toBe("own_app_needed");
      return;
    }
    expect(entry).toEqual(plain(vector.expected.get("entry")));
    return;
  }
  const checked = checkCatalogue((plain(inputs.get("rows")) as unknown[]).map(asRow), plain(inputs.get("curated")) as string[]);
  expect(checked).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true });
}

/** A connection's permissions: the classes allowed, a change's checks and a raise's action object (rules 86, 89 and 90). */
function checkPermissions(vector: VectorCase): void {
  const { inputs } = vector;
  const levels = (name: string) => plain(inputs.get(name)) as PermissionLevel[];
  if (vector.operation === "allowed_classes") {
    const permissions = inputs.names().includes("permissions")
      ? (plain(inputs.get("permissions")) as { allow: PermissionLevel[]; version: number })
      : undefined;
    const expected = "error" in vector ? undefined : { allow: plain(vector.expected.get("allow")), version: vector.expected.get("version") };
    expect(allowedClasses(levels("offered"), inputs.text("level") as PermissionLevel, permissions)).toEqual(expected);
    return;
  }
  if (vector.operation === "change_permissions") {
    const changed = changePermissions({
      offered: levels("offered"),
      allowed: { allow: levels("allow"), version: inputs.get("version") as number },
      covered: levels("covered"),
      wanted: levels("wanted"),
      from: inputs.get("from") as number,
      signed: inputs.get("signed") === true,
    });
    if ("error" in vector) {
      expect(changed).toEqual({ ok: false, code: vector.error });
      return;
    }
    const next = vector.expected.names().includes("next") ? plain(vector.expected.get("next")) : undefined;
    expect(changed).toEqual({ ok: true, raised: plain(vector.expected.get("raised")), next });
    return;
  }
  const accepted = checkPermissionsAction(plain(inputs.get("object")) as Record<string, unknown>, {
    connector: inputs.text("connector"),
    connection: inputs.text("connection"),
    request: inputs.text("request"),
    offered: levels("offered"),
    wanted: levels("wanted"),
    from: inputs.get("from") as number,
  });
  expect(accepted).toBe(!("error" in vector));
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (value instanceof Uint8Array) {
    throw new Error("definitions hold no bytes");
  }
  return Array.isArray(value) ? value.map(plain) : value;
}
