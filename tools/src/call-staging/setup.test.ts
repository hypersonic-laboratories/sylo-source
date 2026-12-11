// `pnpm call:staging` against a home folder and a checkout of its own, with every command it runs and every request it makes answered by
// fakes: staging alone, never a secret on the screen or a command line, the dry run touching nothing, the setup's steps in order and the
// check reading what is in place.

import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SECRET_FILES } from "./secrets.ts";
import { type Command, type Options, optionsOf, type Ran, redact, runSetup, type SetupIo } from "./setup.ts";
import { readStagingVars } from "./vars.ts";

const WRANGLER = fileURLToPath(new URL("../../../apps/edge/wrangler.jsonc", import.meta.url));

// Values of the right shapes, each unlike the others, so any of them on the screen is caught.
// biome-ignore lint/security/noSecrets: the tests' own made-up key
const API_KEY = "KEY0123456789ABCDEFtestonly_api_key_value";
const PUBLIC_KEY = Buffer.alloc(32, 7).toString("base64");
const CLOUDFLARE_TOKEN = "cf-token-for-the-tests-only-0123456789";
const CONNECTION = "2730000000000000001";
const ASSISTANT = "assistant-0d1e2f3a";
const POOL = "US=+13122000142,+14152000101;CA=+16042000100";

let root: string;
let home: string;
let repo: string;
let dir: string;
let out: string[];
let err: string[];
let ran: Command[];
let asked: { readonly url: string; readonly init: RequestInit | undefined }[];
let answers: (command: Command) => Ran;
let deployed: Set<string>;
let next: number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "call-staging-"));
  home = join(root, "home");
  repo = join(root, "repo");
  dir = join(home, ".config", "sylo-app", "telnyx");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  mkdirSync(join(repo, "apps", "edge"), { recursive: true });
  // The file as it was before the setup first wrote the phone vars on staging, with calls still off, which these tests write again.
  writeFileSync(
    join(repo, "apps", "edge", "wrangler.jsonc"),
    readFileSync(WRANGLER, "utf8")
      .replace(/^\s*"(TELNYX_CONNECTION_ID|TELNYX_ASSISTANT_ID|CALL_EDGE_ORIGIN|CALL_NUMBERS)": .*\n/gmu, "")
      .replaceAll('"CALLS": "testers"', '"CALLS": "off"'),
  );
  writeFileSync(join(home, ".config", "sylo-app", "cloudflare.env"), `CLOUDFLARE_ACCOUNT_ID=acc0123\nCLOUDFLARE_API_TOKEN=${CLOUDFLARE_TOKEN}\n`, {
    mode: 0o600,
  });
  out = [];
  err = [];
  ran = [];
  asked = [];
  deployed = new Set();
  next = 1;
  answers = provider;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** How Telnyx's provisioning and wrangler answer, as far as the setup reads them. */
function provider(command: Command): Ran {
  const args = command.args.join(" ");
  if (args.startsWith("call:provision") && args.includes("--line")) {
    return { code: 0, stdout: `Integration Secret sylo-call-llm: found\nCALL_NUMBERS=${POOL}\n`, stderr: "" };
  }
  if (args.startsWith("call:provision") && args.includes("--verify")) {
    return { code: 0, stdout: `Checked the assistant: ${ASSISTANT}\n`, stderr: "" };
  }
  if (args.startsWith("call:provision")) {
    return { code: 0, stdout: `${args.includes("--assistant") ? "Updated" : "Made"} the assistant: ${ASSISTANT}\n`, stderr: "" };
  }
  if (args.startsWith("exec wrangler secret put")) {
    deployed.add(command.args[4] ?? "");
    // Wrangler says what it put, and a careless one could echo more: the setup must not pass it on.
    return { code: 0, stdout: `Success! Uploaded secret ${command.args[4]} ${command.stdin ?? ""}\n`, stderr: "" };
  }
  if (args.startsWith("exec wrangler secret list")) {
    return { code: 0, stdout: JSON.stringify([...deployed].map((name) => ({ name, type: "secret_text" }))), stderr: "" };
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
}

function io(): SetupIo {
  return {
    home,
    repo,
    environ: { PATH: "/usr/bin", HOME: home, TELNYX_API_KEY: "a-stray-key-in-the-shell-0000" },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    run: (command) => {
      ran.push(command);
      return Promise.resolve(answers(command));
    },
    fetch: (url, init) => {
      asked.push({ url, init });
      return Promise.resolve(new Response(url.endsWith("/health") ? "ok" : "nope", { status: url.endsWith("/health") ? 200 : 404 }));
    },
    random: (bytes) => new Uint8Array(bytes).fill(next++),
  };
}

function ownerSaved(): void {
  writeFileSync(join(dir, "api-key"), `${API_KEY}\n`, { mode: 0o600 });
  writeFileSync(join(dir, "public-key"), `${PUBLIC_KEY}\n`, { mode: 0o600 });
}

/** Every secret value on disk now, and the Cloudflare token. */
function secrets(): string[] {
  const files = readdirSync(dir).filter((name) => SECRET_FILES.some((secret) => secret.file === name));
  return [CLOUDFLARE_TOKEN, ...files.map((name) => readFileSync(join(dir, name), "utf8").trim())];
}

/** Nothing printed, and no command's arguments, hold any secret. */
function expectNoSecretShown(): void {
  const shown = [...out, ...err].join("\n");
  const commandLines = ran.map((command) => [command.program, ...command.args].join(" ")).join("\n");
  for (const secret of secrets()) {
    expect(shown).not.toContain(secret);
    expect(commandLines).not.toContain(secret);
  }
}

function options(argv: readonly string[]): Options {
  const read = optionsOf(argv);
  if ("exit" in read) {
    throw new Error(read.text);
  }
  return read;
}

/** Every file in the folder and the checkout, with its mode and content. */
function snapshot(): string {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => `${path} ${statSync(path).mode.toString(8)} ${statSync(path).isFile() ? readFileSync(path, "utf8") : ""}`)
    .join("\n");
}

describe("the environment", () => {
  it("is staging alone: any other is refused before anything is read", () => {
    for (const env of ["production", "prod", "local", "Staging", ""]) {
      const read = optionsOf(["--env", env]);
      expect(read).toMatchObject({ exit: 2 });
      expect("exit" in read && read.text).toContain("staging only");
    }
    expect(options(["--env", "staging"]).mode).toBe("setup");
    expect(options([]).mode).toBe("setup");
  });

  it("is named by every command run, and no command runs anywhere but staging's Worker", async () => {
    ownerSaved();
    await runSetup(io(), options(["--connection", CONNECTION]));
    await runSetup(io(), options(["--connection", CONNECTION]));
    const wrangler = ran.filter((command) => command.args[1] === "wrangler");
    expect(wrangler.length).toBe(SECRET_FILES.length);
    for (const command of wrangler) {
      expect(command.args.slice(-2)).toEqual(["--env", "staging"]);
      expect(command.args).not.toContain("production");
    }
    for (const command of ran.filter((each) => each.args[0] === "call:provision")) {
      expect(command.args.slice(1, 3)).toEqual(["--origin", STAGING_EDGE_ORIGIN]);
    }
  });

  it("takes no other way of changing nothing at once, and only Telnyx ids", () => {
    expect(optionsOf(["--check", "--dry-run"])).toMatchObject({ exit: 2 });
    expect(optionsOf(["--connection", "a b"])).toMatchObject({ exit: 2 });
    expect(optionsOf(["--assistant", "$(id)"])).toMatchObject({ exit: 2 });
    expect(optionsOf(["--surprise"])).toMatchObject({ exit: 2 });
  });
});

describe("the secrets", () => {
  it("are never printed or put on a command line, through a whole setup and a check", async () => {
    ownerSaved();
    expect(await runSetup(io(), options([]))).toBe(0);
    expect(await runSetup(io(), options(["--connection", CONNECTION]))).toBe(0);
    expect(await runSetup(io(), options(["--check"]))).toBe(0);
    expectNoSecretShown();
    expect(out.join("\n")).toContain("Put TELNYX_API_KEY on sylo-edge-staging");
  });

  it("are never printed when a child fails and says them back", async () => {
    ownerSaved();
    await runSetup(io(), options([]));
    answers = (command) => ({ code: 1, stdout: `echoing ${command.stdin ?? ""} ${command.env.TELNYX_API_KEY ?? ""}`, stderr: CLOUDFLARE_TOKEN });
    expect(await runSetup(io(), options(["--connection", CONNECTION]))).toBe(1);
    expect(err.join("\n")).toContain("[redacted]");
    expectNoSecretShown();
  });

  it("are never printed when a file holds something that isn't one", async () => {
    // biome-ignore lint/security/noSecrets: a made-up key saved as rich text, the mistake this catches
    writeFileSync(join(dir, "api-key"), "{\\rtf1\\ansi KEY0123456789ABCDEF}", { mode: 0o600 });
    writeFileSync(join(dir, "public-key"), "not-base64-at-all-but-long-0000", { mode: 0o600 });
    expect(await runSetup(io(), options([]))).toBe(1);
    expect(err.join("\n")).toContain("api-key holds spaces");
    expect(err.join("\n")).toContain("public-key isn't Telnyx's webhook public key");
    // biome-ignore lint/security/noSecrets: the made-up key above
    expect([...out, ...err].join("\n")).not.toContain("KEY0123456789ABCDEF");
    expect([...out, ...err].join("\n")).not.toContain("not-base64");
    expect(ran).toEqual([]);
  });

  it("go to each child alone: the Telnyx key only to provisioning, the Cloudflare token only to wrangler, values only on stdin", async () => {
    ownerSaved();
    await runSetup(io(), options([]));
    await runSetup(io(), options(["--connection", CONNECTION]));
    for (const command of ran) {
      const isWrangler = command.args[1] === "wrangler";
      expect(command.env.TELNYX_API_KEY).toBe(isWrangler ? undefined : API_KEY);
      expect(command.env.CLOUDFLARE_API_TOKEN).toBe(isWrangler ? CLOUDFLARE_TOKEN : undefined);
      expect(command.stdin === undefined).toBe(!(isWrangler && command.args[3] === "put"));
    }
    const puts = ran.filter((command) => command.args[3] === "put");
    expect(puts.map((command) => command.args[4])).toEqual(SECRET_FILES.map((secret) => secret.binding));
    expect(puts[0]?.stdin).toBe(API_KEY);
    expect(puts[1]?.stdin).toBe(PUBLIC_KEY);
  });
});

describe("the setup", () => {
  it("stops without the owner's two files, naming them and running nothing", async () => {
    expect(await runSetup(io(), options([]))).toBe(1);
    expect(err.join("\n")).toContain("Missing: api-key, public-key");
    expect(ran).toEqual([]);
  });

  it("makes our three secrets owner-only, then stops for the Integration Secret", async () => {
    ownerSaved();
    expect(await runSetup(io(), options([]))).toBe(0);
    for (const file of ["llm-secret", "call-token-key", "drain-token"]) {
      const value = readFileSync(join(dir, file), "utf8");
      expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
    }
    expect(new Set(SECRET_FILES.map((secret) => readFileSync(join(dir, secret.file), "utf8").trim())).size).toBe(SECRET_FILES.length);
    expect(out.join("\n")).toContain("Integration Secret sylo-call-llm");
    expect(ran).toEqual([]);
  });

  it("tightens a folder or file others can read", async () => {
    ownerSaved();
    chmodSync(join(dir, "api-key"), 0o644);
    chmodSync(dir, 0o755);
    await runSetup(io(), options([]));
    expect(statSync(join(dir, "api-key")).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(out.join("\n")).toContain("Made readable by you alone: the folder, api-key");
  });

  it("asks for the app's id, then provisions, verifies, puts the five secrets and writes the vars into both staging environments", async () => {
    ownerSaved();
    await runSetup(io(), options([]));
    expect(await runSetup(io(), options([]))).toBe(1);
    expect(err.join("\n")).toContain("--connection");
    expect(await runSetup(io(), options(["--connection", CONNECTION]))).toBe(0);
    expect(ran.map((command) => command.args.slice(0, 5).join(" "))).toEqual([
      `call:provision --origin ${STAGING_EDGE_ORIGIN} --line ${CONNECTION}`,
      `call:provision --origin ${STAGING_EDGE_ORIGIN}`,
      `call:provision --origin ${STAGING_EDGE_ORIGIN} --assistant ${ASSISTANT}`,
      ...SECRET_FILES.map((secret) => `exec wrangler secret put ${secret.binding}`),
    ]);
    const vars = readStagingVars(readFileSync(join(repo, "apps", "edge", "wrangler.jsonc"), "utf8"));
    const written = {
      CALLS: "off",
      TELNYX_CONNECTION_ID: CONNECTION,
      TELNYX_ASSISTANT_ID: ASSISTANT,
      CALL_EDGE_ORIGIN: STAGING_EDGE_ORIGIN,
      CALL_NUMBERS: POOL,
    };
    expect(vars).toEqual({ staging: written, "staging-keyrelease": written });
    expect(readFileSync(join(dir, "connection-id"), "utf8").trim()).toBe(CONNECTION);
    expect(readFileSync(join(dir, "assistant-id"), "utf8").trim()).toBe(ASSISTANT);
    // A second run updates the same assistant and needs no flag.
    ran = [];
    expect(await runSetup(io(), options([]))).toBe(0);
    expect(ran[1]?.args).toEqual(["call:provision", "--origin", STAGING_EDGE_ORIGIN, "--assistant", ASSISTANT]);
  });

  it("stops before any secret goes on when the Integration Secret isn't in Telnyx, or the assistant fails its check", async () => {
    ownerSaved();
    await runSetup(io(), options([]));
    answers = (command) =>
      command.args.includes("--line")
        ? { code: 1, stdout: `Integration Secret sylo-call-llm: missing\nCALL_NUMBERS=${POOL}\n`, stderr: "" }
        : provider(command);
    expect(await runSetup(io(), options(["--connection", CONNECTION]))).toBe(1);
    answers = (command) => (command.args.includes("--verify") ? { code: 1, stdout: "", stderr: "Not as it should be: retention on" } : provider(command));
    expect(await runSetup(io(), options(["--connection", CONNECTION]))).toBe(1);
    expect(ran.some((command) => command.args[3] === "put")).toBe(false);
    expect(err.join("\n")).toContain("retention on");
  });

  it("leaves wrangler.jsonc alone with --no-vars, printing the lines instead", async () => {
    ownerSaved();
    await runSetup(io(), options([]));
    const before = readFileSync(join(repo, "apps", "edge", "wrangler.jsonc"), "utf8");
    expect(await runSetup(io(), options(["--connection", CONNECTION, "--no-vars"]))).toBe(0);
    expect(readFileSync(join(repo, "apps", "edge", "wrangler.jsonc"), "utf8")).toBe(before);
    expect(out).toContain(`  "TELNYX_ASSISTANT_ID": "${ASSISTANT}",`);
  });
});

describe("the dry run", () => {
  it("changes nothing, runs nothing, asks nothing, and says the plan", async () => {
    ownerSaved();
    chmodSync(join(dir, "api-key"), 0o644);
    const before = snapshot();
    expect(await runSetup(io(), options(["--dry-run", "--connection", CONNECTION]))).toBe(0);
    expect(snapshot()).toBe(before);
    expect([ran, asked]).toEqual([[], []]);
    const plan = out.join("\n");
    expect(plan).toContain("would make api-key readable by you alone (600)");
    expect(plan).toContain("would make llm-secret: 32 random bytes");
    expect(plan).toContain("would then stop, for the owner to add llm-secret");
    expect(plan).toContain(`--line ${CONNECTION}`);
    for (const secret of SECRET_FILES) {
      expect(plan).toContain(`would put ${secret.binding} on sylo-edge-staging: pnpm exec wrangler secret put ${secret.binding} --env staging`);
    }
    expectNoSecretShown();
  });

  it("names what would stop a run, and exits 1 for it", async () => {
    expect(await runSetup(io(), options(["--dry-run"]))).toBe(1);
    expect(out.join("\n")).toContain("stops here: api-key is missing");
    expect(out.join("\n")).toContain("stops here: no Voice API app id");
  });
});

describe("the check", () => {
  it("passes once everything is in place, reading the deployed edge with calls on", async () => {
    ownerSaved();
    await runSetup(io(), options([]));
    await runSetup(io(), options(["--connection", CONNECTION]));
    const wrangler = join(repo, "apps", "edge", "wrangler.jsonc");
    writeFileSync(wrangler, readFileSync(wrangler, "utf8").replaceAll('"CALLS": "off"', '"CALLS": "on"'));
    const edge = io();
    const llm = readFileSync(join(dir, "llm-secret"), "utf8");
    const drain = readFileSync(join(dir, "drain-token"), "utf8");
    const checking: SetupIo = {
      ...edge,
      fetch: (url, init) => {
        asked.push({ url, init });
        const bearer = new Headers(init?.headers).get("authorization");
        if (url.endsWith("/health")) {
          return Promise.resolve(new Response("ok"));
        }
        if (url.endsWith("/phone/llm/v1/models") && bearer === `Bearer ${llm}`) {
          return Promise.resolve(Response.json({ data: [{ id: "sylo-call" }] }));
        }
        if (url.endsWith("/phone/live") && bearer === `Bearer ${drain}`) {
          return Promise.resolve(Response.json({ live: 0, other: 0 }));
        }
        return Promise.resolve(new Response("Unauthorized", { status: 401 }));
      },
    };
    out = [];
    expect(await runSetup(checking, options(["--check"]))).toBe(0);
    expect(out.at(-1)).toBe("Everything is in place.");
    expect(out.filter((line) => line.startsWith("NO"))).toEqual([]);
    expect(asked.map((each) => new URL(each.url).pathname)).toEqual(["/health", "/phone/llm/v1/models", "/phone/live"]);
    expectNoSecretShown();
  });

  it("names each thing that isn't in place, changing nothing", async () => {
    ownerSaved();
    chmodSync(join(dir, "public-key"), 0o640);
    const before = snapshot();
    expect(await runSetup(io(), options(["--check"]))).toBe(1);
    expect(snapshot()).toBe(before);
    const said = out.join("\n");
    expect(said).toContain("NO   public-key is in shape, but others can read it");
    expect(said).toContain("NO   llm-secret is missing");
    expect(said).toContain("NO   apps/edge/wrangler.jsonc sets TELNYX_ASSISTANT_ID");
    expect(said).toContain("NO   sylo-edge-staging has the secret CALL_TOKEN_KEY");
    expect(said).toContain('CALLS is "off" on staging: calls are off');
    expect(ran.every((command) => command.args.includes("list"))).toBe(true);
  });
});

describe("redact", () => {
  it("takes every secret out, the longest first, and leaves short words alone", () => {
    expect(redact("a SECRET-ONE and SECRET-ONE-LONGER b", ["SECRET-ONE", "SECRET-ONE-LONGER", "abc"])).toBe("a [redacted] and [redacted] b");
    expect(redact("abc", ["abc"])).toBe("abc");
  });
});
