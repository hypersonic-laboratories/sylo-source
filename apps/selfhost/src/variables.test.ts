import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deployment as STANDALONE } from "./deployment.ts";
import { deployment as TRIAL } from "./trial-deployment.ts";
import {
  backendEnvironment,
  banner,
  DAY_CALLS_PER_USD,
  DEFAULT_DAY_LIMIT_USD,
  type Deployment,
  edgeEnvironment,
  insideDatabaseUrl,
  isPublicAddress,
  publicOrigin,
  readAddress,
  readSettings,
  type Settings,
  serverOrigin,
  signInCode,
} from "./variables.ts";

// A made-up key in the shape of one, with nothing a secret scanner takes for a real one.
const KEY = `sk-or-v1-${"0".repeat(32)}`;
const PUBLIC = { SYLO_ADDRESS: "203.0.113.7", OPENROUTER_API_KEY: KEY, SYLO_ALLOWED_EMAILS: "person@example.com" };

function settingsOf(env: Record<string, string>, deployment: Deployment = STANDALONE): Settings {
  const read = readSettings(env, deployment);
  if (!read.ok) {
    throw new Error(read.problems.join("; "));
  }
  return read.settings;
}

function problemsOf(env: Record<string, string>, deployment: Deployment = STANDALONE): readonly string[] {
  const read = readSettings(env, deployment);
  if (read.ok) {
    throw new Error("expected problems");
  }
  return read.problems;
}

describe("the person's variables", () => {
  it("start a server from the three it needs, with the day limit, the inside database and Let's Encrypt by default", () => {
    const settings = settingsOf(PUBLIC);
    expect(settings).toMatchObject({
      address: { kind: "ipv4", host: "203.0.113.7" },
      allowedEmails: "person@example.com",
      allowedCount: 1,
      dayLimit: undefined,
      database: { kind: "inside" },
      mail: undefined,
      certificates: { kind: "acme", directory: "https://acme-v02.api.letsencrypt.org/directory", trustedRoot: undefined },
      renewInterval: "10m",
      publicPort: undefined,
      runsAs: { name: "standalone", backendUrl: "https://203.0.113.7", outbound: ["public"], edgeVariables: {}, backendVariables: {} },
    });
    expect(DEFAULT_DAY_LIMIT_USD).toBe("20");
  });

  it("say every missing one at once, in words that name the variable", () => {
    const problems = problemsOf({});
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(/SYLO_ADDRESS is missing/);
    expect(problems.join("\n")).toMatch(/OPENROUTER_API_KEY is missing/);
    expect(problems.join("\n")).toMatch(/SYLO_ALLOWED_EMAILS is missing/);
    expect(problemsOf({ ...PUBLIC, SYLO_ADDRESS: "" })).toEqual([expect.stringMatching(/^SYLO_ADDRESS is missing/)]);
  });

  it("never repeat a value back, as several are secrets", () => {
    const secret = "sk-or-v1-a b";
    // biome-ignore lint/security/noSecrets: a made-up password, there to be looked for in the output.
    const url = "mysql://user:hunter2-secret@db.example.com/sylo";
    const problems = problemsOf({ ...PUBLIC, OPENROUTER_API_KEY: secret, DATABASE_URL: url, SYLO_ALLOWED_EMAILS: "not-an-address" }).join("\n");
    expect(problems).toMatch(/OPENROUTER_API_KEY must be the key alone/);
    expect(problems).toMatch(/DATABASE_URL must be postgres:/);
    expect(problems).toMatch(/SYLO_ALLOWED_EMAILS entry 1 is not an email address/);
    for (const value of [secret, "hunter2", "not-an-address"]) {
      expect(problems).not.toContain(value);
    }
  });

  it("take an address of either family, or a name, alone", () => {
    expect(readAddress(" 203.0.113.7 ")).toEqual({ kind: "ipv4", host: "203.0.113.7" });
    expect(readAddress("[2001:db8::7]")).toEqual({ kind: "ipv6", host: "2001:db8::7" });
    expect(readAddress("2001:db8::7")).toEqual({ kind: "ipv6", host: "2001:db8::7" });
    expect(readAddress("Sylo.Example.com.")).toEqual({ kind: "name", host: "sylo.example.com" });
    expect(readAddress("https://sylo.example.com")).toMatch(/no https:\/\//);
    expect(readAddress("sylo.example.com/app")).toMatch(/no path/);
    expect(readAddress("203.0.113.7:8443")).toMatch(/no port/);
    expect(readAddress("sylo.example.com:443")).toMatch(/no port/);
    for (const bad of ["localhost", "sylo_example.com", "256.1.1.1", "-a.example.com", "a..example.com"]) {
      expect(readAddress(bad)).toBeTypeOf("string");
    }
  });

  it("refuse an address the internet can't reach while Let's Encrypt is the authority, and take it for a trial's own authority", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.10", "100.64.0.1", "169.254.1.1", "198.18.0.1", "::1", "fd00::1", "fe80::1"]) {
      expect(problemsOf({ ...PUBLIC, SYLO_ADDRESS: address })).toEqual([expect.stringMatching(/not a public address/)]);
      expect(settingsOf({ ...PUBLIC, SYLO_ADDRESS: address, SYLO_TEST_TLS: "internal" }).certificates).toEqual({ kind: "internal" });
    }
    expect(isPublicAddress({ kind: "name", host: "sylo.example.com" })).toBe(true);
    expect(isPublicAddress({ kind: "ipv6", host: "2001:db8::7" })).toBe(true);
    const pebble = {
      ...PUBLIC,
      SYLO_ADDRESS: "192.0.2.10",
      SYLO_TEST_ACME_DIRECTORY: "https://pebble.example:14000/dir",
      SYLO_TEST_ACME_ROOT: "/test/root.pem",
    };
    expect(settingsOf(pebble).certificates).toEqual({ kind: "acme", directory: "https://pebble.example:14000/dir", trustedRoot: "/test/root.pem" });
  });

  it("take the allowed addresses comma-separated, trimmed, and refuse a list with none", () => {
    expect(settingsOf({ ...PUBLIC, SYLO_ALLOWED_EMAILS: " a@example.com, ,B.Person@Example.com " })).toMatchObject({
      allowedEmails: "a@example.com,B.Person@Example.com",
      allowedCount: 2,
    });
    expect(problemsOf({ ...PUBLIC, SYLO_ALLOWED_EMAILS: " , " })).toEqual([expect.stringMatching(/names no address/)]);
    expect(problemsOf({ ...PUBLIC, SYLO_ALLOWED_EMAILS: "a@example.com,b@localhost" })).toEqual([expect.stringMatching(/entry 2 is not/)]);
    const many = Array.from({ length: 65 }, (_, at) => `p${at}@example.com`).join(",");
    expect(problemsOf({ ...PUBLIC, SYLO_ALLOWED_EMAILS: many })).toEqual([expect.stringMatching(/names 65 addresses, and a server takes at most 64/)]);
  });

  it("hand the day limit to the edge as written, whose own reading decides it, and say in the banner what the edge will hold", () => {
    for (const value of ["5", "12.50", "off", "OFF", "0", "abc"]) {
      expect(edgeEnvironment(settingsOf({ ...PUBLIC, SYLO_DAY_LIMIT_USD: ` ${value} ` }))).toMatchObject({ SPEND_DAY_USD: value });
    }
    expect(edgeEnvironment(settingsOf(PUBLIC))).not.toHaveProperty("SPEND_DAY_USD");
    const said = (value?: string) => banner(settingsOf(value === undefined ? PUBLIC : { ...PUBLIC, SYLO_DAY_LIMIT_USD: value })).join("\n");
    expect(said()).toContain(`${DEFAULT_DAY_LIMIT_USD} dollars per account (the default); also 1,000 paid calls per dollar (20,000), whichever comes first`);
    expect(said("12.50")).toContain("12.50 dollars per account; also 1,000 paid calls per dollar (12,500), whichever comes first");
    // A small day can run out of calls first: 0.01 allows ten paid calls, whatever they cost.
    expect(said("0.01")).toContain("0.01 dollars per account; also 1,000 paid calls per dollar (10), whichever comes first");
    expect(said("0.29")).toContain("(290)");
    expect(said("0.0123")).toContain("(12)");
    expect(said("off")).toContain("day limit    off: no ceiling\n");
    // An unreadable value runs at the default with a warning at the edge; the banner never repeats it.
    expect(said("lots")).toContain("20 dollars per account (SYLO_DAY_LIMIT_USD could not be read); also 1,000 paid calls per dollar (20,000)");
    expect(said("lots")).not.toContain("lots");
    expect(said("OFF")).toContain("could not be read");
  });

  it("read a day limit as the edge reads it, so the banner never says one the edge holds could not be read, nor the reverse", () => {
    const edge = readFileSync(new URL("../../edge/src/services/spend-day.ts", import.meta.url), "utf8");
    expect(edge).toContain(`export const SPEND_DAY_CALLS_PER_USD = ${DAY_CALLS_PER_USD};`);
    expect(edge).toContain(`export const DEFAULT_SPEND_DAY_USD = ${DEFAULT_DAY_LIMIT_USD};`);
    const pattern = edge.match(/^const DOLLARS = \/(.+)\/(\w*);$/m);
    expect(pattern).not.toBeNull();
    // The edge's whole rule, which the loop below applies as written: the pattern, a finite number, above nothing.
    expect(edge).toContain("const readable = DOLLARS.test(value) && Number.isFinite(usd) && usd > 0;");
    const dollars = new RegExp(pattern?.[1] ?? "", pattern?.[2]);
    const huge = `1${"0".repeat(400)}`;
    for (const value of ["5", "12.50", "0.001", "007", "1234567", "0", "0.0", "-1", "1e3", "5.", ".5", "1,5", "lots", "Infinity", huge]) {
      const edgeReads = dollars.test(value) && Number.isFinite(Number(value)) && Number(value) > 0;
      const line = banner(settingsOf({ ...PUBLIC, SYLO_DAY_LIMIT_USD: value })).join("\n");
      expect(line.includes("could not be read"), value).toBe(!edgeReads);
      expect(line.includes(`day limit    ${value} dollars`), value).toBe(edgeReads);
    }
    expect(banner(settingsOf({ ...PUBLIC, SYLO_DAY_LIMIT_USD: "0.0001" })).join("\n")).toContain(
      "0.0001 dollars per account; also 1,000 paid calls per dollar (1)",
    );
    // A number too large for a double reads as Infinity: the edge runs at its default and warns, and so does the banner.
    expect(banner(settingsOf({ ...PUBLIC, SYLO_DAY_LIMIT_USD: huge })).join("\n")).toContain(
      "20 dollars per account (SYLO_DAY_LIMIT_USD could not be read); also 1,000 paid calls per dollar (20,000)",
    );
  });

  it("use the person's own database when named, with TLS verified unless they say off, and refuse DATABASE_TLS alone", () => {
    const url = "postgres://sylo:pw@db.example.com:5432/sylo";
    expect(settingsOf({ ...PUBLIC, DATABASE_URL: url }).database).toEqual({ kind: "own", url, tls: "verify" });
    expect(settingsOf({ ...PUBLIC, DATABASE_URL: url, DATABASE_TLS: "off" }).database).toEqual({ kind: "own", url, tls: "off" });
    expect(problemsOf({ ...PUBLIC, DATABASE_URL: url, DATABASE_TLS: "require" })).toEqual([expect.stringMatching(/^DATABASE_TLS is verify/)]);
    expect(problemsOf({ ...PUBLIC, DATABASE_TLS: "off" })).toEqual([expect.stringMatching(/only for a database of your own/)]);
    expect(problemsOf({ ...PUBLIC, DATABASE_URL: "postgres://db.example.com" })).toEqual([expect.stringMatching(/^DATABASE_URL/)]);
  });

  it("take the mail sender's three together or not at all", () => {
    const mail = { CLOUDFLARE_EMAIL_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "account", EMAIL_FROM: "sylo@example.com" };
    expect(settingsOf({ ...PUBLIC, ...mail }).mail).toEqual({ token: "token", account: "account", from: "sylo@example.com" });
    expect(problemsOf({ ...PUBLIC, CLOUDFLARE_EMAIL_TOKEN: "token" })).toEqual([
      "CLOUDFLARE_EMAIL_TOKEN, CLOUDFLARE_ACCOUNT_ID, EMAIL_FROM come together or not at all: CLOUDFLARE_ACCOUNT_ID, EMAIL_FROM missing",
    ]);
  });

  it("refuse a SYLO_ name it doesn't read, so a typo doesn't pass for a setting, and ignore the container's other variables", () => {
    expect(problemsOf({ ...PUBLIC, SYLO_ALLOWED_EMAIL: "a@example.com" })).toEqual([expect.stringMatching(/^SYLO_ALLOWED_EMAIL is not a variable/)]);
    expect(problemsOf({ ...PUBLIC, SYLO_ENV: "production" })).toEqual([expect.stringMatching(/^SYLO_ENV is not a variable/)]);
    expect(readSettings({ ...PUBLIC, PATH: "/usr/bin", HOSTNAME: "abc", NODE_VERSION: "26.10.0", MODEL_ID: "x" }).ok).toBe(true);
  });

  it("check the trials' overrides", () => {
    expect(settingsOf({ ...PUBLIC, SYLO_TEST_PUBLIC_PORT: "18443" }).publicPort).toBe(18443);
    expect(settingsOf({ ...PUBLIC, SYLO_TEST_PUBLIC_PORT: "443" }).publicPort).toBeUndefined();
    expect(settingsOf({ ...PUBLIC, SYLO_TEST_RENEW_INTERVAL: "30s" }).renewInterval).toBe("30s");
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_PUBLIC_PORT: "70000" })).toHaveLength(1);
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_RENEW_INTERVAL: "0s" })).toHaveLength(1);
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_TLS: "self" })).toHaveLength(1);
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_TLS: "internal", SYLO_TEST_ACME_DIRECTORY: "https://pebble.example/dir" })).toHaveLength(1);
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_ACME_DIRECTORY: "http://pebble.example/dir" })).toHaveLength(1);
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_ACME_ROOT: "/root.pem" })).toHaveLength(1);
  });
});

describe("the mapping", () => {
  const settings = settingsOf({ ...PUBLIC, SYLO_DAY_LIMIT_USD: "7" });

  it("gives the edge its deployment, its way to the backend, the model key, the day's ceiling and what its proofs state, and nothing else", () => {
    expect(edgeEnvironment(settings)).toEqual({
      SYLO_ENV: "standalone",
      BACKEND_URL: "https://203.0.113.7",
      OPENROUTER_API_KEY: KEY,
      SPEND_DAY_USD: "7",
      SERVER_ORIGIN: "https://203.0.113.7",
      SIGN_IN_CODE: "printed",
    });
  });

  it("says a code is emailed exactly where the backend is given a mail sender, and printed where it is given none, from the one setting", () => {
    const mailed = settingsOf({ ...PUBLIC, CLOUDFLARE_EMAIL_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a", EMAIL_FROM: "sylo@example.com" });
    for (const each of [settings, mailed]) {
      const sender = "CLOUDFLARE_EMAIL_TOKEN" in backendEnvironment(each);
      expect(edgeEnvironment(each).SIGN_IN_CODE).toBe(sender ? "email" : "printed");
      expect(signInCode(each)).toBe(sender ? "email" : "printed");
    }
    expect(edgeEnvironment(mailed).SIGN_IN_CODE).toBe("email");
  });

  it("names in the proofs the origin the core's normalisation writes: an IPv6 address as the URL standard serializes one, and a trial's port", () => {
    expect(serverOrigin({ address: { kind: "ipv6", host: "2001:db8:0:0:0:0:0:1" }, publicPort: undefined })).toBe("https://[2001:db8::1]");
    expect(serverOrigin({ address: { kind: "ipv6", host: "2001:db8::1" }, publicPort: 18443 })).toBe("https://[2001:db8::1]:18443");
    expect(serverOrigin({ address: { kind: "ipv4", host: "192.0.2.7" }, publicPort: undefined })).toBe("https://192.0.2.7");
    expect(serverOrigin({ address: { kind: "name", host: "sylo.example.com" }, publicPort: undefined })).toBe("https://sylo.example.com");
  });

  it("gives the backend its deployment, loopback, the public origin, the allowlist, blobs on the volume and the front door's header", () => {
    expect(backendEnvironment(settings)).toEqual({
      SYLO_ENV: "standalone",
      HOST: "127.0.0.1",
      PORT: "8080",
      PUBLIC_ORIGIN: "https://203.0.113.7",
      EDGE_URL: "http://127.0.0.1:8787",
      APP_ORIGINS: "tauri://localhost,https://tauri.localhost",
      ALLOWED_EMAILS: "person@example.com",
      BLOB_DIR: "/data/blobs",
      CLIENT_ADDRESS_HEADER: "x-real-ip",
      DATABASE_TLS: "off",
    });
  });

  it("passes the person's database and the mail sender through as they are", () => {
    const own = settingsOf({
      ...PUBLIC,
      DATABASE_URL: "postgres://u:p@db.example.com/sylo",
      CLOUDFLARE_EMAIL_TOKEN: "t",
      CLOUDFLARE_ACCOUNT_ID: "a",
      EMAIL_FROM: "sylo@example.com",
    });
    expect(backendEnvironment(own)).toMatchObject({
      DATABASE_URL: "postgres://u:p@db.example.com/sylo",
      DATABASE_TLS: "verify",
      CLOUDFLARE_EMAIL_TOKEN: "t",
      CLOUDFLARE_ACCOUNT_ID: "a",
      EMAIL_FROM: "sylo@example.com",
    });
  });

  it("never passes a variable of ours that a server must not send to: the error tracker, the box, calls, counts", () => {
    const names = [...Object.keys(edgeEnvironment(settings)), ...Object.keys(backendEnvironment(settings))];
    for (const name of names) {
      expect(name).not.toMatch(/GLITCHTIP|KEYRELEASE|TELNYX|CALL|COUNTS|SLACK|HQ|DEBUG|COMPOSIO/);
    }
  });

  it("writes the origin with brackets for IPv6 and the trial's port", () => {
    expect(publicOrigin({ address: { kind: "ipv6", host: "2001:db8::1" }, publicPort: undefined })).toBe("https://[2001:db8::1]");
    expect(publicOrigin({ address: { kind: "ipv4", host: "127.0.0.1" }, publicPort: 18443 })).toBe("https://127.0.0.1:18443");
  });

  it("reaches the inside database by its socket's folder, with a hex password only", () => {
    expect(insideDatabaseUrl("ab".repeat(32))).toBe(`postgres://sylo:${"ab".repeat(32)}@%2Frun%2Fsylo%2Fpostgres/sylo`);
    expect(() => insideDatabaseUrl("p@ss")).toThrow();
  });

  it("prints what is known about the server, and no secret", () => {
    const lines = banner(settings).join("\n");
    expect(lines).toContain("https://203.0.113.7");
    expect(lines).not.toContain("fingerprint");
    expect(lines).toContain("standalone, signing as production");
    expect(lines).toContain("7 dollars per account");
    expect(lines).not.toContain(KEY);
    expect(lines).not.toContain("person@example.com");
  });
});

describe("the server's fingerprint", () => {
  it("is printed beside the address, on a line of its own that says what it is for and that it is no secret", () => {
    const lines = banner(settingsOf({ ...PUBLIC, SYLO_ADDRESS: "192.0.2.7" }), { fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8EN" });
    const at = lines.findIndex((line) => line.includes("https://192.0.2.7"));
    expect(lines[at + 1]).toBe("  fingerprint  K7MPQ-9WX4J-3HDRT-ZB8EN  (your app shows the same when you set this server up; it is not a secret)");
  });

  it("is followed by the image's release, the one its proofs and its backend name, on a line of its own", () => {
    const lines = banner(settingsOf({ ...PUBLIC, SYLO_ADDRESS: "192.0.2.7" }), { fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8EN", release: "2026.12.1" });
    const at = lines.findIndex((line) => line.startsWith("  fingerprint"));
    expect(lines[at + 1]).toBe("  release      2026.12.1");
    expect(banner(settingsOf(PUBLIC)).join("\n")).not.toContain("release");
  });
});

describe("the deployment", () => {
  it("is standalone: the edge reaches the backend by its binding at the server's own https origin, out to public addresses only, with no dev sign-in", () => {
    const settings = settingsOf(PUBLIC);
    expect(settings.runsAs).toMatchObject({ name: "standalone", backendUrl: "https://203.0.113.7", outbound: ["public"], identity: true, allowlist: true });
    expect(edgeEnvironment(settings)).toEqual({
      SYLO_ENV: "standalone",
      BACKEND_URL: "https://203.0.113.7",
      OPENROUTER_API_KEY: KEY,
      SERVER_ORIGIN: "https://203.0.113.7",
      SIGN_IN_CODE: "printed",
    });
    expect(backendEnvironment(settings)).toMatchObject({ SYLO_ENV: "standalone", ALLOWED_EMAILS: "person@example.com" });
    expect(backendEnvironment(settings)).not.toHaveProperty("DEV_SIGN_IN_KEYS");
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_DEV_SIGN_IN_KEYS: '{"dev-a":"key"}' })).toEqual([
      expect.stringMatching(/^SYLO_TEST_DEV_SIGN_IN_KEYS is not a variable/),
    ]);
    expect(banner(settings).join("\n")).toContain("printed in this container's output");
  });

  it("passes a test's signing environment to both sides, said in the banner as for testing, and refuses another value", () => {
    const settings = settingsOf({ ...PUBLIC, STANDALONE_ENVIRONMENT: "staging" });
    expect(edgeEnvironment(settings)).toMatchObject({ STANDALONE_ENVIRONMENT: "staging" });
    expect(backendEnvironment(settings)).toMatchObject({ STANDALONE_ENVIRONMENT: "staging" });
    expect(banner(settings).join("\n")).toContain("signing as staging (for testing only)");
    expect(problemsOf({ ...PUBLIC, STANDALONE_ENVIRONMENT: "local" })).toEqual([expect.stringMatching(/^STANDALONE_ENVIRONMENT is production/)]);
  });

  it("is local in the model trials' own build alone, which signs dev users in and fetches the backend on loopback", () => {
    const settings = settingsOf({ ...PUBLIC, SYLO_TEST_DEV_SIGN_IN_KEYS: '{"dev-a":"key"}' }, TRIAL);
    expect(settings.runsAs).toMatchObject({
      name: "local",
      backendUrl: "http://127.0.0.1:8080",
      outbound: ["public", "127.0.0.1/32"],
      identity: false,
      allowlist: false,
    });
    expect(edgeEnvironment(settings)).toMatchObject({ SYLO_ENV: "local", BACKEND_URL: "http://127.0.0.1:8080" });
    expect(edgeEnvironment(settings)).not.toHaveProperty("SERVER_ORIGIN");
    expect(backendEnvironment(settings)).toMatchObject({ SYLO_ENV: "local", DEV_SIGN_IN_KEYS: '{"dev-a":"key"}' });
    expect(backendEnvironment(settings)).not.toHaveProperty("ALLOWED_EMAILS");
    expect(problemsOf({ ...PUBLIC, SYLO_TEST_DEV_SIGN_IN_KEYS: "dev-a" }, TRIAL)).toHaveLength(1);
    expect(problemsOf({ ...PUBLIC, STANDALONE_ENVIRONMENT: "staging" }, TRIAL)).toEqual([expect.stringMatching(/only for a standalone server/)]);
  });
});

describe("the models a person may name", () => {
  const Carried = { MODEL_ID: "vendor/carried-turns", BACKGROUND_MODEL_ID: "vendor/carried-background" };

  it("keep the image's carried models when unset: the edge's environment names none", () => {
    const settings = settingsOf(PUBLIC);
    expect(settings.models).toEqual({});
    expect(edgeEnvironment(settings)).not.toHaveProperty("MODEL_ID");
    expect(edgeEnvironment(settings)).not.toHaveProperty("BACKGROUND_MODEL_ID");
    expect(banner(settings, { carried: Carried }).join("\n")).toContain(
      "turns vendor/carried-turns (the image's), background vendor/carried-background (the image's)",
    );
  });

  it("pass each one set to the edge as its own variable, and SYLO_MODEL alone leaves the background model the image's", () => {
    const turns = settingsOf({ ...PUBLIC, SYLO_MODEL: " anthropic/claude-haiku-5.5 " });
    expect(edgeEnvironment(turns)).toMatchObject({ MODEL_ID: "anthropic/claude-haiku-5.5" });
    expect(edgeEnvironment(turns)).not.toHaveProperty("BACKGROUND_MODEL_ID");
    expect(banner(turns, { carried: Carried }).join("\n")).toContain(
      "turns anthropic/claude-haiku-5.5 (yours), background vendor/carried-background (the image's)",
    );
    const both = settingsOf({ ...PUBLIC, SYLO_MODEL: "openai/gpt-oss-120b", SYLO_BACKGROUND_MODEL: "vendor/model:free" });
    expect(edgeEnvironment(both)).toMatchObject({ MODEL_ID: "openai/gpt-oss-120b", BACKGROUND_MODEL_ID: "vendor/model:free" });
  });

  it("check a model's id as a shape alone and stop the start on a malformed one, naming the setting", () => {
    for (const bad of [
      "claude",
      "vendor/a+b",
      "vendor/ model",
      "vendor/model\u0007",
      "https://openrouter.ai/vendor/model",
      `vendor/${"m".repeat(200)}`,
      "/model",
    ]) {
      expect(problemsOf({ ...PUBLIC, SYLO_MODEL: bad })).toEqual([expect.stringMatching(/^SYLO_MODEL is an OpenRouter model's id/)]);
    }
    expect(problemsOf({ ...PUBLIC, SYLO_BACKGROUND_MODEL: "two words" })).toEqual([expect.stringMatching(/^SYLO_BACKGROUND_MODEL/)]);
    // Any id of the shape is taken: which models exist, and which serve under zero retention, is the provider's answer to each call.
    expect(settingsOf({ ...PUBLIC, SYLO_MODEL: "some-vendor/a-model-nobody-lists" }).models).toEqual({ MODEL_ID: "some-vendor/a-model-nobody-lists" });
  });
});
