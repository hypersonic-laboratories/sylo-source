// The edge's logs stay content-free by construction: one place writes to the console, no event names a field after a credential,
// and Workers Logs keep no invocation lines, which would hold each request's address and headers. The canary test of the paths a session token
// takes is apps/edge/src/log-no-token.test.ts; this reads the source and the config.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../apps/edge/src/", import.meta.url));
const CONFIG = fileURLToPath(new URL("../../apps/edge/wrangler.jsonc", import.meta.url));
const TAIL = fileURLToPath(new URL("../chat/src/edge-tail.ts", import.meta.url));

/** The edge's own source a deployment runs: no test, canary or test helper (a helper imports vitest or the test pool). */
function deployedSources(): { readonly file: string; readonly text: string }[] {
  return (readdirSync(SRC, { recursive: true, encoding: "utf8" }) as string[])
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts") && !/\.(test|canary|fixture)\.ts$/.test(file))
    .map((file) => ({ file, text: readFileSync(`${SRC}${file}`, "utf8") }))
    .filter(({ text }) => !/from "(vitest|cloudflare:test)"/.test(text));
}

/** A field name that would hold a credential, as a log field's name (`tokens`, a model call's count, is not one). */
const CREDENTIAL_NAME = /^(token|bearer|authorization|auth|secret|password|passphrase|cookie|api_?key|session_?token|proof|protocols?|offer|headers?)$/i;

/** The name a call is made by: `log`, `logEvent`, `this.#log`, `host.log`; none for any other callee. */
function calleeName(call: ts.CallExpression): string {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) {
    return callee.text;
  }
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
}

/** A logger's call as its event's name and its fields' literal: `log("x", { a, b: 1 })`; none for any other call. */
function loggedEvent(call: ts.CallExpression): { readonly event: string; readonly fields: ts.ObjectLiteralExpression } | undefined {
  const [event, fields] = call.arguments;
  const logger = /^(#?log|logEvent|log[A-Z]\w*)$/.test(calleeName(call));
  return logger && event !== undefined && ts.isStringLiteral(event) && fields !== undefined && ts.isObjectLiteralExpression(fields)
    ? { event: event.text, fields }
    : undefined;
}

/** The field names of each event a call to a logger writes with an object literal. */
function loggedFieldNames(text: string): { readonly event: string; readonly name: string }[] {
  const found: { event: string; name: string }[] = [];
  const source = ts.createSourceFile("edge.ts", text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    const logged = ts.isCallExpression(node) ? loggedEvent(node) : undefined;
    for (const property of logged?.fields.properties ?? []) {
      if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
        found.push({ event: logged?.event ?? "", name: property.name.getText(source).replace(/^["']|["']$/g, "") });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("the edge's logs", () => {
  it("are written to the console in one place, log.ts", () => {
    const writers = deployedSources()
      .filter(({ text }) => /\bconsole\.(log|info|warn|error|debug|trace|dir|table)\s*\(/.test(text))
      .map(({ file }) => file);
    expect(writers).toEqual(["log.ts"]);
  });

  it("name no field after a credential, in any event the source writes", () => {
    const sources = deployedSources();
    const named = sources.flatMap(({ file, text }) => loggedFieldNames(text).map((each) => ({ file, ...each })));
    // The scan reads the many sites there are: it found them.
    expect(named.length).toBeGreaterThan(500);
    expect(named.filter(({ name }) => CREDENTIAL_NAME.test(name))).toEqual([]);
  });

  it("are redacted by `pnpm edge:tail` with the edge's own credential shapes", () => {
    // The list as written, from its declaration to its close.
    const shapesIn = (text: string): string => {
      const start = text.indexOf("const CREDENTIAL_SHAPES");
      return start < 0 ? "" : text.slice(start, text.indexOf("]);", start));
    };
    const edge = shapesIn(readFileSync(`${SRC}log.ts`, "utf8"));
    expect(edge).toContain("sylo\\.bearer");
    // A chat socket's pass or proof, as the desktop window offers it (the chats spec, rule 37).
    expect(edge).toContain("sylo\\.(?:pass|proof)\\.");
    expect(shapesIn(readFileSync(TAIL, "utf8"))).toBe(edge);
  });

  it("keep no invocation lines in Workers Logs, and send the Worker's events nowhere else", () => {
    const parsed = ts.parseConfigFileTextToJson(CONFIG, readFileSync(CONFIG, "utf8"));
    if (parsed.error !== undefined) {
      throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
    }
    type Level = { readonly observability?: unknown; readonly tail_consumers?: unknown; readonly logpush?: unknown };
    const config = parsed.config as Level & { readonly env?: Readonly<Record<string, Level>> };
    expect(config.observability).toEqual({ enabled: true, logs: { invocation_logs: false } });
    // An environment inherits the top level's; one that set its own would replace it, and a tail consumer or Logpush gets every request's headers.
    for (const level of [config, ...Object.values(config.env ?? {})]) {
      expect(level.tail_consumers).toBeUndefined();
      expect(level.logpush).toBeUndefined();
    }
    for (const environment of Object.values(config.env ?? {})) {
      expect(environment.observability).toBeUndefined();
    }
  });
});
