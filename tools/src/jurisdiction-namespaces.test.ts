// biome-ignore-all lint/security/noSecrets: the tests match lines of the Workers' source, which only look random to the check.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripJsonc } from "./deploy/changes.ts";

// A Durable Object's jurisdiction is chosen when its id is made, for good, by whoever holds the namespace. The production deploy judges two
// functions (`production.ts jurisdiction`), which says where objects are made only while every use of the two bindings goes through the two
// functions that ask them. This holds that: the Worker's code names each binding where it is declared and in its one function, nowhere else.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** Every line of the Worker's own code under `folder` that names `binding`, as `file: line`. Test files and the tests' helpers are not its code. */
function naming(folder: string, binding: string, files = sources(folder)): string[] {
  // The name with a hyphen after it is a reference in a comment, not the binding.
  const named = new RegExp(`(?<![A-Za-z0-9_$])${binding}(?![A-Za-z0-9_$-])`);
  return files.flatMap(([file, text]) =>
    text
      .split("\n")
      .filter((line) => named.test(line))
      .map((line) => `${file}: ${line.trim()}`),
  );
}

/** The code a Worker is built from: every script under `folder` but the test files and the modules only the test runner can load. */
function sources(folder: string): (readonly [string, string])[] {
  return readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replaceAll("\\", "/"))
    .filter((file) => /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(file) && !/\.(test|d)\.[a-z]+$/.test(file))
    .sort()
    .map((file) => [file, read(`${folder}/${file}`)] as const)
    .filter(([, text]) => !/from "(cloudflare:test|vitest)"/.test(text));
}

/** The Durable Object bindings of a Worker's production section, as `NAME: Class`. */
function productionBindings(config: string): string[] {
  const parsed = JSON.parse(stripJsonc(read(config))) as { env: { production: { durable_objects: { bindings: { name: string; class_name: string }[] } } } };
  return parsed.env.production.durable_objects.bindings.map((binding) => `${binding.name}: ${binding.class_name}`);
}

describe("the namespaces whose objects are made in a jurisdiction", () => {
  // Staging may make a bench account's Sylo in the US (`US_SYLOS`, docs/specs/browser-box/changes/staging-us-bench-sylos.md); every other deployment
  // gets syloJurisdiction's answer unchanged, which is what the production deploy judges, and an id's string is read in no other jurisdiction.
  it("are named by the edge only where SYLO is declared and in syloIn, which syloNamespace and syloFromString alone ask, each from syloJurisdiction off staging", () => {
    expect(naming("apps/edge/src", "SYLO")).toEqual([
      "sylo-env.ts: readonly SYLO: DurableObjectNamespace<Sylo>;",
      "sylo.ts: return jurisdiction === undefined ? env.SYLO : env.SYLO.jurisdiction(jurisdiction);",
    ]);
    expect(read("apps/edge/src/sylo.ts")).toContain(
      [
        "export function syloNamespace(env: SyloEnv, name: string): DurableObjectNamespace<Sylo> {",
        "  return syloIn(env, syloJurisdictionFor(readDeployment(env.SYLO_ENV), name, env.US_SYLOS));",
        "}",
      ].join("\n"),
    );
    expect(naming("apps/edge/src", "syloIn")).toEqual([
      "sylo.ts: return syloIn(env, syloJurisdictionFor(readDeployment(env.SYLO_ENV), name, env.US_SYLOS));",
      "sylo.ts: function syloIn(env: SyloEnv, jurisdiction: Jurisdiction | undefined): DurableObjectNamespace<Sylo> {",
      "sylo.ts: const namespace = syloIn(env, jurisdiction);",
    ]);
    expect(read("apps/edge/src/sylo.ts")).toContain(
      [
        "export function syloFromString(env: SyloEnv, text: string): { readonly namespace: DurableObjectNamespace<Sylo>; readonly id: DurableObjectId } | undefined {",
        "  const deployment = readDeployment(env.SYLO_ENV);",
        "  const own = syloJurisdiction(deployment);",
        '  const tried: (Jurisdiction | undefined)[] = deployment === "staging" && env.US_SYLOS !== undefined && own !== "us" ? [own, "us"] : [own];',
        "  for (const jurisdiction of tried) {",
        "    const namespace = syloIn(env, jurisdiction);",
        "    try {",
        "      return { namespace, id: namespace.idFromString(text) };",
        "    } catch {",
        "      // (not an id of this jurisdiction: the next is tried)",
        "    }",
        "  }",
        "  return undefined;",
        "}",
      ].join("\n"),
    );
    expect(read("apps/edge/src/env.ts")).toContain(
      [
        "export function syloJurisdictionFor(deployment: Deployment | undefined, name: string, usSylos: string | undefined): Jurisdiction | undefined {",
        "  const own = syloJurisdiction(deployment);",
        '  if (deployment !== "staging" || usSylos === undefined) {',
        "    return own;",
        "  }",
      ].join("\n"),
    );
  });

  it("are named by the key-release Worker only where PERSON is declared and in personNamespace, which asks personJurisdiction", () => {
    expect(naming("apps/keyrelease/src", "PERSON")).toEqual([
      "env.ts: readonly PERSON: DurableObjectNamespace<PersonObject>;",
      "env.ts: return jurisdiction === undefined ? env.PERSON : env.PERSON.jurisdiction(jurisdiction);",
    ]);
    expect(read("apps/keyrelease/src/env.ts")).toContain(
      [
        "export function personNamespace(env: KeyReleaseEnv): DurableObjectNamespace<PersonObject> {",
        "  const jurisdiction = personJurisdiction(readDeployment(env.SYLO_ENV));",
        "  return jurisdiction === undefined ? env.PERSON : env.PERSON.jurisdiction(jurisdiction);",
        "}",
      ].join("\n"),
    );
  });

  it("are named by the edge for a chat's object only where CHAT is declared and where a place's chats are chosen, and chatStub asks syloJurisdiction", () => {
    expect(naming("apps/edge/src", "CHAT")).toEqual([
      "chat/chat-stub.ts: readonly CHAT?: DurableObjectNamespace<Chat>;",
      "services/choose.ts: return offersChats(readDeployment(env.SYLO_ENV)) ? env.CHAT : undefined;",
    ]);
    expect(read("apps/edge/src/chat/chat-stub.ts")).toContain(
      [
        "  const jurisdiction = syloJurisdiction(readDeployment(deployment));",
        "  const chats = jurisdiction === undefined ? namespace : namespace.jurisdiction(jurisdiction);",
        "  return chats.get(chats.idFromName(chat));",
      ].join("\n"),
    );
  });

  // A class bound under a second name would be a second way to its objects. A call's own object is the one made in no jurisdiction, on
  // purpose (apps/edge/src/phone/call-stub.ts): it holds nothing that opens the person's data.
  it("are production's only bindings of those classes: the edge's SYLO, the calls' own object and the chats', and the key-release Worker's PERSON", () => {
    expect(productionBindings("apps/edge/wrangler.jsonc")).toEqual(["SYLO: Sylo", "PHONE_CALL: PhoneCall", "CHAT: Chat"]);
    expect(productionBindings("apps/keyrelease/wrangler.jsonc")).toEqual(["PERSON: PersonObject"]);
  });

  it("finds a use anywhere else, however it is written, and reads the Worker's code alone", () => {
    const found = (text: string): number => naming("", "SYLO", [["x.ts", text]]).length;
    for (const use of [
      "const id = env.SYLO.idFromName(name);",
      "env.SYLO.jurisdiction('eu')",
      'env["SYLO"].newUniqueId()',
      "const { SYLO } = env;",
      "const { SYLO: namespace } = env;",
      "stubOf(this.env.SYLO, name)",
    ]) {
      expect(found(use), use).toBe(1);
    }
    for (const other of ["env.SYLO_ENV", "env.SYLO_CALLS", `// see ${"SYLO"}-slice`, "const MY_SYLO = 1;", "syloNamespace(env)"]) {
      expect(found(other), other).toBe(0);
    }
    const files = sources("apps/edge/src").map(([file]) => file);
    expect(files).toContain("sylo.ts");
    expect(files).toContain("phone/call-stub.ts");
    expect(files.filter((file) => /\.test\.ts$/.test(file))).toEqual([]);
    // The tests' helpers hand a Sylo another namespace as its own; only the test runner can load them, so the Worker is never built from one.
    expect(files).not.toContain("call-testing.ts");
    expect(files).not.toContain("box/test-signin.ts");
  });
});
