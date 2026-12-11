// The team's reader of debug traces (`pnpm debug:trace`): what it prints never carries a terminal escape a person or a model wrote.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { describe, expect, it, vi } from "vitest";
import { edgeAddress, eventLine, keygenText, keyPath, main, plain, renderTrace, traceEnvironment } from "./debug-trace.ts";
import { UsageError } from "./options.ts";

// biome-ignore lint/security/noSecrets: escape sequences the reader must drop.
const ESCAPES = "\u001b]0;pwned\u0007\u001b[2J\u001b[31mred\u009b0m‮evil\u0000";

describe("the debug trace reader's output", () => {
  it("drops every control character but a line break and a tab, and the marks that reorder text", () => {
    expect(plain("a\tb\nc")).toBe("a\tb\nc");
    const cleaned = plain(ESCAPES);
    const printable = (char: string): boolean => {
      const code = char.charCodeAt(0);
      return char === "\t" || char === "\n" || (code >= 0x20 && !(code >= 0x7f && code <= 0x9f) && code !== 0x202e);
    };
    expect([...cleaned].every(printable)).toBe(true);
    expect(cleaned).toContain("red");
  });

  it("prints a trace of words that hold an escape without one", () => {
    const trace = {
      kind: "turn",
      id: "t1",
      endedAt: Date.UTC(2026, 9, 20, 12),
      outcome: "done",
      durationMs: 1000,
      steps: 1,
      usage: { input: 1, output: 1, costUsd: 0 },
      commands: [],
      errors: [{ action: "note add", error: "TypeError" }],
      messages: [{ role: "user", at: 1, content: [{ text: ESCAPES }] }],
    };
    const printed = plain(renderTrace(trace, true));
    expect(printed).toContain("red");
    expect(printed).toContain("error in note add: TypeError");
    expect(printed).not.toContain("\u001b");
    expect(plain(eventLine({ at: 1, actor: "person", action: "vault.add", site: ESCAPES }))).not.toContain("\u001b");
  });

  it("prints each step as counted or free, with the line typed and the words a failure gave back", () => {
    const printed = plain(
      renderTrace(
        {
          kind: "turn",
          id: "t2",
          endedAt: Date.UTC(2026, 9, 20, 12),
          outcome: "step_cap",
          durationMs: 1000,
          steps: 3,
          usage: { input: 1, output: 1, costUsd: 0 },
          commands: [],
          errors: [],
          stepLog: [
            { step: 1, stopReason: "toolUse", calls: [{ id: "a", line: "sylo note add --help" }] },
            {
              step: 2,
              stopReason: "toolUse",
              calls: [{ id: "b", line: "sylo note add --kind x", failed: true, seen: `unknown flag --kind${ESCAPES}` }],
            },
          ],
          messages: [],
        },
        true,
      ),
    );
    expect(printed).toContain("step 1 · toolUse");
    expect(printed).toContain("step 2 · toolUse");
    expect(printed).toContain("$ sylo note add --kind x");
    expect(printed).toContain("✗ unknown flag --kind");
    expect(printed).not.toContain("\u001b");
  });
});

describe("the edge the trace reader reads from", () => {
  it("is the environment's own unless --url names one", () => {
    expect(edgeAddress("local", undefined)).toBe("http://127.0.0.1:8787");
    expect(edgeAddress("staging", undefined)).toBe(STAGING_EDGE_ORIGIN);
    expect(edgeAddress("local", "http://127.0.0.1:20310")).toBe("http://127.0.0.1:20310");
    expect(edgeAddress("local", "http://127.0.0.1:20310/")).toBe("http://127.0.0.1:20310");
  });

  it("refuses an address that isn't an edge's own http or https origin", () => {
    for (const given of ["ws://127.0.0.1:20310", "127.0.0.1:20310", "http://127.0.0.1:20310/debug", "https://example.com/?x=1", "file:///tmp/x"]) {
      expect(() => edgeAddress("local", given)).toThrow(UsageError);
    }
  });
});

// Production keeps traces for its internal accounts who agreed (client protocol, rule 650), with a trace key of its own.
describe("the trace tool's environments", () => {
  // Breaks if production isn't an environment of its own, or shares staging's key file or edge.
  it("resolve production to its own key file and its own edge", () => {
    const env = traceEnvironment("production");
    expect(env).toBe("production");
    expect(keyPath(env, undefined)).toBe(join(homedir(), ".sylo", "debug-trace-production.key"));
    expect(edgeAddress(env, undefined)).toBe("https://edge.sylo.im");
  });

  // Breaks if adding production moves staging's default, key file or edge.
  it("resolve staging as before, and when --env is left out", () => {
    expect(traceEnvironment(undefined)).toBe("staging");
    expect(keyPath(traceEnvironment("staging"), undefined)).toBe(join(homedir(), ".sylo", "debug-trace-staging.key"));
    expect(edgeAddress(traceEnvironment("staging"), undefined)).toBe("https://edge.staging.sylo.im");
  });

  // Breaks if production's keygen tells the owner to write the read hash, or the account list, in the config, where the repo test refuses them.
  it("print, for production, the read hash and the account list as Worker secrets and the public half alone as a var", () => {
    const text = keygenText(traceEnvironment("production"), "/keys/p.key", "PUBLIC-HALF", "THE-HASH");
    expect(text).toContain('env.production "vars":\n  "DEBUG_TEAM_RECIPIENT": "PUBLIC-HALF"');
    expect(text).toContain("wrangler secret put DEBUG_READ_HASH --env production");
    expect(text).toContain("wrangler secret put DEBUG_ACCOUNTS --env production");
    expect(text).toContain("THE-HASH");
    expect(text).not.toContain('"DEBUG_READ_HASH": "THE-HASH"');
  });

  // Breaks if production's printout runs the var into the secret lines, so the owner sets the recipient as a secret too, where no repo check sees
  // it; or if it leaves out where the private key must be kept.
  it("print, for production, the var apart from the secrets, that the recipient is never a secret, and to keep the key file off this machine", () => {
    const text = keygenText(traceEnvironment("production"), "/keys/p.key", "PUBLIC-HALF", "THE-HASH");
    const [vars, secrets] = text.split("wrangler secret put DEBUG_READ_HASH");
    expect(vars).toContain('"DEBUG_TEAM_RECIPIENT": "PUBLIC-HALF"');
    expect(vars).toMatch(/"DEBUG_TEAM_RECIPIENT": "PUBLIC-HALF"\n(?:.*\n)*\n/);
    expect(vars).toMatch(/DEBUG_TEAM_RECIPIENT[^\n]*(?:\n[^\n]*)*never a Worker secret/);
    expect(secrets).toContain("wrangler secret put DEBUG_ACCOUNTS --env production");
    expect(text).toMatch(/password manager/);
    expect(text).toMatch(/runs no coding agent/);
  });

  // Breaks if the other environments' printout changes.
  it("print for staging and locally what they printed before", () => {
    expect(keygenText("staging", "/keys/s.key", "PUBLIC-HALF", "THE-HASH")).toBe(
      'Wrote the team trace key to /keys/s.key.\nIn apps/edge/wrangler.jsonc, env.staging "vars":\n  "DEBUG_TEAM_RECIPIENT": "PUBLIC-HALF",\n  "DEBUG_READ_HASH": "THE-HASH"\n',
    );
    expect(keygenText("local", "/keys/l.key", "PUBLIC-HALF", "THE-HASH")).toBe(
      'Wrote the team trace key to /keys/l.key.\nIn apps/edge/wrangler.jsonc, the top-level "vars":\n  "DEBUG_TEAM_RECIPIENT": "PUBLIC-HALF",\n  "DEBUG_READ_HASH": "THE-HASH"\n',
    );
  });

  // Breaks if keygen for production writes over a key file that is there: every trace sealed to the old key would be lost with it.
  it("refuse to write over production's key file", async () => {
    const folder = mkdtempSync(join(tmpdir(), "trace-key-"));
    const file = join(folder, "debug-trace-production.key");
    writeFileSync(file, "old key\nold token\n");
    const said: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    try {
      expect(await main(["keygen", "--env", "production", "--key", file])).toBe(2);
      expect(said.join("")).toContain(`${file} exists`);
      expect(readFileSync(file, "utf8")).toBe("old key\nold token\n");
    } finally {
      spy.mockRestore();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
