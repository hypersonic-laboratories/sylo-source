import { generateKeyPairSync } from "node:crypto";
import { inspect } from "node:util";
import * as deployments from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
  ConfigError,
  checkEdition,
  type EditionVariables,
  ed25519PublicKey,
  loadBlobPlace,
  loadConfig,
  loadDatabaseConfig,
  loadMigratorDatabaseConfig,
  PRODUCTION_REVIEW_DOMAIN,
  takesReviewLogin,
} from "./config.ts";
import { EDITION_NAMES, type EditionName, type EditionNaming } from "./edition.ts";
import { openEdition } from "./edition-open.ts";

const PASSWORD = "s3cret-Pass_word";

function keyPair(): { readonly seed: string; readonly publicKey: string } {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { seed: String(jwk.d), publicKey: String(jwk.x) };
}

const SESSION = keyPair();
const NEXT_SESSION = keyPair();
const EDGE = keyPair();
const DEV = keyPair();
const KEYS = {
  SESSION_TOKEN_KEY: `session-2026-10:${SESSION.seed}`,
  SESSION_TOKEN_KEYS: JSON.stringify({ "session-2026-10": SESSION.publicKey }),
  SERVICE_KEYS: JSON.stringify({ "edge-2026-10": EDGE.publicKey }),
};
const VALID = {
  SYLO_ENV: "staging",
  DATABASE_URL: `postgresql://sylo:${PASSWORD}@postgres.example.invalid:6543/railway`,
  DATABASE_TLS: "off",
  EDGE_URL: "https://edge.example.com",
  ...KEYS,
};

function configError(env: Record<string, string | undefined>, edition?: EditionVariables<object>): ConfigError {
  try {
    if (edition === undefined) {
      loadConfig(env);
    } else {
      loadConfig(env, edition);
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a ConfigError");
}

function blobPlaceError(env: Record<string, string | undefined>): ConfigError {
  try {
    loadBlobPlace(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("loadConfig", () => {
  it("reads a minimal environment, with defaults for the rest", () => {
    const { sessionTokens, serviceKeys, keyreleaseServiceKeys, reviewServiceKeys, slackServiceKeys, keyreleaseKeySet, ...rest } = loadConfig(VALID);
    expect(keyreleaseKeySet?.generations.map((entry) => entry.generation)).toEqual([1]);
    expect(rest).toEqual({
      deployment: "staging",
      environment: "staging",
      port: 8080,
      host: "::",
      clientAddressHeader: "x-real-ip",
      database: {
        host: "postgres.example.invalid",
        port: 6543,
        user: "sylo",
        password: PASSWORD,
        database: "railway",
        tls: "off",
        caCert: undefined,
        poolMax: 10,
      },
      glitchtipDsn: undefined,
      glitchtipHost: undefined,
      devSignInKeys: undefined,
      email: undefined,
      appOrigins: [],
      apnsApps: ["im.sylo.app"],
      peopleTestPairs: [],
      deletionWaitMs: 604_800_000,
      edgeOrigin: "https://edge.example.com",
    });
    expect(sessionTokens.kid).toBe("session-2026-10");
    expect(Buffer.from(ed25519PublicKey(sessionTokens.signingKey)).toString("base64url")).toBe(SESSION.publicKey);
    expect([...sessionTokens.keys.keys()]).toEqual(["session-2026-10"]);
    expect([...serviceKeys].map(([name, key]) => [name, Buffer.from(key).toString("base64url")])).toEqual([["edge-2026-10", EDGE.publicKey]]);
    expect(keyreleaseServiceKeys.size).toBe(0);
    expect(reviewServiceKeys.size).toBe(0);
    expect(slackServiceKeys.size).toBe(0);
  });

  it("checks under the deployment's own name on local, staging and production", () => {
    for (const deployment of ["local", "staging", "production"]) {
      expect(loadConfig({ ...VALID, SYLO_ENV: deployment })).toMatchObject({ deployment, environment: deployment });
    }
  });

  it("takes the port, host, pool size and a CA for verified TLS", () => {
    const config = loadConfig({
      ...VALID,
      PORT: "3000",
      HOST: "0.0.0.0",
      DATABASE_POOL_MAX: "20",
      DATABASE_TLS: "verify",
      DATABASE_CA_CERT: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
    });
    expect(config).toMatchObject({ port: 3000, host: "0.0.0.0", database: { poolMax: 20, tls: "verify" } });
    expect(config.database.caCert).toContain("BEGIN CERTIFICATE");
  });

  it("decodes percent-encoded credentials, an IPv6 host and the default port", () => {
    // biome-ignore lint/security/noSecrets: a made-up URL whose percent-escapes are the point of the test.
    const config = loadConfig({ ...VALID, DATABASE_URL: "postgres://a%40b:c%2Fd@[2001:db8::1]/my%20db" });
    expect(config.database).toMatchObject({ host: "2001:db8::1", port: 5432, user: "a@b", password: "c/d", database: "my db" });
  });

  it("reads the requester's address from x-real-ip on staging and production and from the connection elsewhere, unless CLIENT_ADDRESS_HEADER says", () => {
    const local = { ...VALID, SYLO_ENV: "local" };
    expect(loadConfig(VALID).clientAddressHeader).toBe("x-real-ip");
    expect(loadConfig({ ...VALID, SYLO_ENV: "production" }).clientAddressHeader).toBe("x-real-ip");
    expect(loadConfig(local).clientAddressHeader).toBeUndefined();
    for (const env of [VALID, local]) {
      expect(loadConfig({ ...env, CLIENT_ADDRESS_HEADER: "" }).clientAddressHeader).toBeUndefined();
      expect(loadConfig({ ...env, CLIENT_ADDRESS_HEADER: "X-Client-Address" }).clientAddressHeader).toBe("x-client-address");
    }
    for (const value of ["x real ip", "x-real-ip,x-forwarded-for", "x_real_ip", "x-real-ip:", " ", "a".repeat(65)]) {
      expect(configError({ ...VALID, CLIENT_ADDRESS_HEADER: value }).variables).toEqual(["CLIENT_ADDRESS_HEADER"]);
    }
  });

  it("takes a unix socket's folder as the host, percent-encoded as libpq writes it, and only with TLS off", () => {
    const socket = `postgres://sylo:${PASSWORD}@%2Frun%2Fsylo%2Fpostgres/sylo`;
    expect(loadConfig({ ...VALID, DATABASE_URL: socket }).database).toMatchObject({ host: "/run/sylo/postgres", port: 5432, user: "sylo", database: "sylo" });
    expect(loadConfig({ ...VALID, DATABASE_URL: socket.replace("%2Frun", "%2frun") }).database.host).toBe("/run/sylo/postgres");
    expect(configError({ ...VALID, DATABASE_URL: socket, DATABASE_TLS: "verify" }).variables).toEqual(["DATABASE_TLS", "DATABASE_URL"]);
    expect(configError({ ...VALID, DATABASE_URL: `postgres://sylo:${PASSWORD}@%2Frun%00%2Fx/sylo` }).variables).toEqual(["DATABASE_URL"]);
    // Only a host that starts with an encoded `/` is a folder: any other keeps its letters as a network name.
    expect(loadConfig({ ...VALID, DATABASE_URL: `postgres://sylo:${PASSWORD}@db.example.invalid/sylo` }).database.host).toBe("db.example.invalid");
  });

  it("takes a GlitchTip DSN, and reads an empty one as none", () => {
    expect(loadConfig({ ...VALID, GLITCHTIP_DSN: "https://key@errors.sylo.im/3" }).glitchtipDsn).toBe("https://key@errors.sylo.im/3");
    expect(loadConfig({ ...VALID, GLITCHTIP_DSN: "" }).glitchtipDsn).toBeUndefined();
  });

  it("takes GlitchTip's host, reads an empty one as none, and refuses one that isn't a host name", () => {
    expect(loadConfig({ ...VALID, GLITCHTIP_HOST: "example-1a2b.up.railway.app" }).glitchtipHost).toBe("example-1a2b.up.railway.app");
    expect(loadConfig({ ...VALID, GLITCHTIP_HOST: "" }).glitchtipHost).toBeUndefined();
    expect(loadConfig(VALID).glitchtipHost).toBeUndefined();
    for (const host of ["https://example.com", "example.com/path", "Example.com", "a b"]) {
      expect(() => loadConfig({ ...VALID, GLITCHTIP_HOST: host })).toThrow(ConfigError);
    }
  });

  it("waits 7 days before a deletion's purge, and only that in production; another environment may set from a minute to 7 days", () => {
    expect(loadConfig({ ...VALID, DELETION_WAIT_MINUTES: "5" }).deletionWaitMs).toBe(300_000);
    expect(loadConfig({ ...VALID, DELETION_WAIT_MINUTES: "10080" }).deletionWaitMs).toBe(604_800_000);
    for (const minutes of ["0", "10081", "-5", "5.5", "five", ""]) {
      expect(configError({ ...VALID, DELETION_WAIT_MINUTES: minutes }).variables).toEqual(["DELETION_WAIT_MINUTES"]);
    }
    const production = { ...VALID, SYLO_ENV: "production" };
    expect(loadConfig(production).deletionWaitMs).toBe(604_800_000);
    expect(loadConfig({ ...production, DELETION_WAIT_MINUTES: "10080" }).deletionWaitMs).toBe(604_800_000);
    expect(configError({ ...production, DELETION_WAIT_MINUTES: "5" }).variables).toEqual(["DELETION_WAIT_MINUTES"]);
  });

  it("takes the edge's origin for its purge route, and refuses one with a path or over plain http", () => {
    expect(loadConfig(VALID).edgeOrigin).toBe("https://edge.example.com");
    expect(loadConfig({ ...VALID, EDGE_URL: "http://127.0.0.1:8787" }).edgeOrigin).toBe("http://127.0.0.1:8787");
    for (const url of ["http://edge.example.com", "https://edge.example.com/", "https://edge.example.com/v1", "edge.example.com"]) {
      expect(configError({ ...VALID, EDGE_URL: url }).variables).toEqual(["EDGE_URL"]);
    }
  });

  it("needs the edge's origin on staging and production, where a purge must wipe the edge's objects, and not locally", () => {
    for (const deployment of ["staging", "production"]) {
      for (const unset of [undefined, ""]) {
        const error = configError({ ...VALID, SYLO_ENV: deployment, EDGE_URL: unset });
        expect(error.code).toBe("config.invalid");
        expect(error.variables).toEqual(["EDGE_URL"]);
      }
    }
    const local = { ...VALID, SYLO_ENV: "local" };
    expect(loadConfig({ ...local, EDGE_URL: undefined }).edgeOrigin).toBeUndefined();
    expect(loadConfig({ ...local, EDGE_URL: "" }).edgeOrigin).toBeUndefined();
    expect(loadConfig({ ...local, EDGE_URL: "http://127.0.0.1:8787" }).edgeOrigin).toBe("http://127.0.0.1:8787");
  });

  it("takes a Firebase project id, reads an empty one as none, and refuses one that isn't a project id", () => {
    expect(loadConfig(VALID).firebaseProjectId).toBeUndefined();
    expect(loadConfig({ ...VALID, FIREBASE_PROJECT_ID: "" }).firebaseProjectId).toBeUndefined();
    expect(loadConfig({ ...VALID, FIREBASE_PROJECT_ID: "sylo-staging-1a2b" }).firebaseProjectId).toBe("sylo-staging-1a2b");
    for (const id of ["Sylo-staging", "1sylo-staging", "sylo-staging-", "sylo", "a".repeat(31), "sylo staging"]) {
      expect(configError({ ...VALID, FIREBASE_PROJECT_ID: id }).variables).toEqual(["FIREBASE_PROJECT_ID"]);
    }
  });

  it("is frozen, so nothing changes it after start", () => {
    const config = loadConfig(VALID);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.database)).toBe(true);
  });

  it("fails on missing variables, naming each one", () => {
    const error = configError({});
    expect(error.code).toBe("config.invalid");
    expect(error.variables).toEqual(["DATABASE_TLS", "DATABASE_URL", "SERVICE_KEYS", "SESSION_TOKEN_KEY", "SESSION_TOKEN_KEYS", "SYLO_ENV"]);
  });

  it.each([
    ["SYLO_ENV", { SYLO_ENV: "prod" }],
    ["SYLO_ENV", { SYLO_ENV: "preview" }],
    ["PORT", { PORT: "0" }],
    ["PORT", { PORT: "70000" }],
    ["PORT", { PORT: "80a" }],
    ["DATABASE_POOL_MAX", { DATABASE_POOL_MAX: "0" }],
    ["DATABASE_TLS", { DATABASE_TLS: "require" }],
    ["DATABASE_CA_CERT", { DATABASE_TLS: "verify", DATABASE_CA_CERT: "not a certificate" }],
    ["DATABASE_URL", { DATABASE_URL: "mysql://u:p@example.invalid/db" }],
    ["DATABASE_URL", { DATABASE_URL: "postgres://u:p@example.invalid" }],
    ["DATABASE_URL", { DATABASE_URL: `postgres://u:${PASSWORD}@example.invalid/db?sslmode=require` }],
    ["DATABASE_URL", { DATABASE_URL: `postgres://u:${PASSWORD}%zz@example.invalid/db` }],
  ])("refuses a bad %s", (variable, overrides) => {
    expect(configError({ ...VALID, ...overrides }).variables).toEqual([variable]);
  });

  it.each([
    ["SESSION_TOKEN_KEY", { SESSION_TOKEN_KEY: SESSION.seed }],
    ["SESSION_TOKEN_KEY", { SESSION_TOKEN_KEY: `session 2026:${SESSION.seed}` }],
    ["SESSION_TOKEN_KEY", { SESSION_TOKEN_KEY: `session-2026-10:${SESSION.seed}A` }],
    ["SESSION_TOKEN_KEYS", { SESSION_TOKEN_KEYS: "{}" }],
    ["SESSION_TOKEN_KEYS", { SESSION_TOKEN_KEYS: JSON.stringify({ a: SESSION.publicKey, b: NEXT_SESSION.publicKey, c: EDGE.publicKey }) }],
    ["SERVICE_KEYS", { SERVICE_KEYS: "{}" }],
    ["SERVICE_KEYS", { SERVICE_KEYS: JSON.stringify(Object.fromEntries(["a", "b", "c", "d", "e"].map((name) => [name, EDGE.publicKey]))) }],
    ["SERVICE_KEYS", { SERVICE_KEYS: JSON.stringify({ "edge 1": EDGE.publicKey }) }],
    ["SERVICE_KEYS", { SERVICE_KEYS: JSON.stringify({ edge: `${EDGE.publicKey}AA` }) }],
    ["SERVICE_KEYS", { SERVICE_KEYS: "not json" }],
    ["DEV_SIGN_IN_KEYS", { DEV_SIGN_IN_KEYS: JSON.stringify({ "dev me": DEV.publicKey }) }],
    ["EMAIL_FROM", { CLOUDFLARE_EMAIL_TOKEN: "cf_test_token", CLOUDFLARE_ACCOUNT_ID: "ffffffffffffffffffffffffffffffff", EMAIL_FROM: "sign-in@example.com" }],
    ["CLOUDFLARE_ACCOUNT_ID", { CLOUDFLARE_EMAIL_TOKEN: "cf_test_token", CLOUDFLARE_ACCOUNT_ID: "not-an-account" }],
  ])("refuses a bad %s", (variable, overrides) => {
    expect(configError({ ...VALID, ...overrides }).variables).toEqual([variable]);
  });

  it("takes two session keys while one replaces the other, and refuses a signing key they don't list", () => {
    const both = JSON.stringify({ "session-2026-10": SESSION.publicKey, "session-2026-11": NEXT_SESSION.publicKey });
    expect([...loadConfig({ ...VALID, SESSION_TOKEN_KEYS: both }).sessionTokens.keys.keys()]).toEqual(["session-2026-10", "session-2026-11"]);
    const switched = { ...VALID, SESSION_TOKEN_KEYS: both, SESSION_TOKEN_KEY: `session-2026-11:${NEXT_SESSION.seed}` };
    expect(loadConfig(switched).sessionTokens.kid).toBe("session-2026-11");
    const unlisted = configError({ ...VALID, SESSION_TOKEN_KEY: `session-2026-10:${NEXT_SESSION.seed}` });
    expect(unlisted.variables).toEqual(["SESSION_TOKEN_KEY", "SESSION_TOKEN_KEYS"]);
    expect(configError({ ...VALID, SESSION_TOKEN_KEY: `other:${SESSION.seed}` }).variables).toEqual(["SESSION_TOKEN_KEY", "SESSION_TOKEN_KEYS"]);
  });

  it("takes one to four service keys, and dev sign-in keys outside production only", () => {
    const four = Object.fromEntries(["a", "b", "c", "d"].map((name) => [name, EDGE.publicKey]));
    expect(loadConfig({ ...VALID, SERVICE_KEYS: JSON.stringify(four) }).serviceKeys.size).toBe(4);
    expect(configError({ ...VALID, SERVICE_KEYS: undefined }).variables).toEqual(["SERVICE_KEYS"]);
    const dev = { DEV_SIGN_IN_KEYS: JSON.stringify({ "dev-me": DEV.publicKey }), PUBLIC_ORIGIN: "https://api.example.com" };
    expect([...(loadConfig({ ...VALID, ...dev }).devSignInKeys?.keys() ?? [])]).toEqual(["dev-me"]);
    expect(configError({ ...VALID, ...dev, SYLO_ENV: "production" }).variables).toEqual(["DEV_SIGN_IN_KEYS"]);
  });

  it("takes up to four key-release service keys, named apart from the edge's", () => {
    const four = Object.fromEntries(["kr-a", "kr-b", "kr-c", "kr-d"].map((name) => [name, DEV.publicKey]));
    expect([...loadConfig({ ...VALID, KEYRELEASE_SERVICE_KEYS: JSON.stringify(four) }).keyreleaseServiceKeys.keys()]).toEqual(Object.keys(four));
    expect(loadConfig({ ...VALID, KEYRELEASE_SERVICE_KEYS: "{}" }).keyreleaseServiceKeys.size).toBe(0);
    const five = { ...four, "kr-e": DEV.publicKey };
    expect(configError({ ...VALID, KEYRELEASE_SERVICE_KEYS: JSON.stringify(five) }).variables).toEqual(["KEYRELEASE_SERVICE_KEYS"]);
    const shared = JSON.stringify({ "edge-2026-10": DEV.publicKey });
    expect(configError({ ...VALID, KEYRELEASE_SERVICE_KEYS: shared }).variables).toEqual(["KEYRELEASE_SERVICE_KEYS", "SERVICE_KEYS"]);
    const edgeKey = JSON.stringify({ "kr-a": EDGE.publicKey });
    expect(configError({ ...VALID, KEYRELEASE_SERVICE_KEYS: edgeKey }).variables).toEqual(["KEYRELEASE_SERVICE_KEYS", "SERVICE_KEYS"]);
  });

  it("takes up to four review page keys, named apart from the edge's and the key-release Worker's, in every deployment (rule 180)", () => {
    const keys = JSON.stringify({ review: DEV.publicKey });
    const page = "https://review.example.com";
    for (const SyloEnv of ["staging", "production"]) {
      const config = loadConfig({ ...VALID, SYLO_ENV: SyloEnv, REVIEW_SERVICE_KEYS: keys, REVIEW_PAGE_URL: page });
      expect([...config.reviewServiceKeys.keys()]).toEqual(["review"]);
    }
    const five = JSON.stringify(Object.fromEntries(["r-a", "r-b", "r-c", "r-d", "r-e"].map((name) => [name, DEV.publicKey])));
    expect(configError({ ...VALID, REVIEW_SERVICE_KEYS: five, REVIEW_PAGE_URL: page }).variables).toEqual(["REVIEW_SERVICE_KEYS"]);
    const edgeName = JSON.stringify({ "edge-2026-10": DEV.publicKey });
    expect(configError({ ...VALID, REVIEW_SERVICE_KEYS: edgeName, REVIEW_PAGE_URL: page }).variables).toEqual(["REVIEW_SERVICE_KEYS", "SERVICE_KEYS"]);
    const keyrelease = { KEYRELEASE_SERVICE_KEYS: JSON.stringify({ "kr-a": DEV.publicKey }), REVIEW_SERVICE_KEYS: JSON.stringify({ "kr-a": DEV.publicKey }) };
    expect(configError({ ...VALID, ...keyrelease, REVIEW_PAGE_URL: page }).variables).toEqual(["REVIEW_SERVICE_KEYS", "SERVICE_KEYS"]);
  });

  it("takes up to four Slack gateway keys, each with one caller: no name or public key the edge's, the key-release Worker's or the review page's list holds (rule 216)", () => {
    const own = JSON.stringify({ slack: DEV.publicKey });
    expect([...loadConfig({ ...VALID, SLACK_SERVICE_KEYS: own }).slackServiceKeys.keys()]).toEqual(["slack"]);
    const five = JSON.stringify(Object.fromEntries(["s-a", "s-b", "s-c", "s-d", "s-e"].map((name) => [name, DEV.publicKey])));
    expect(configError({ ...VALID, SLACK_SERVICE_KEYS: five }).variables).toEqual(["SLACK_SERVICE_KEYS"]);
    // A name another list uses.
    expect(configError({ ...VALID, SLACK_SERVICE_KEYS: JSON.stringify({ "edge-2026-10": DEV.publicKey }) }).variables).toEqual([
      "SLACK_SERVICE_KEYS",
      "SERVICE_KEYS",
    ]);
    const review = { REVIEW_SERVICE_KEYS: JSON.stringify({ review: DEV.publicKey }), REVIEW_PAGE_URL: "https://review.example.com" };
    expect(configError({ ...VALID, ...review, SLACK_SERVICE_KEYS: JSON.stringify({ review: keyPair().publicKey }) }).variables).toEqual([
      "SLACK_SERVICE_KEYS",
      "SERVICE_KEYS",
    ]);
    // A public key another list holds under another name: the edge's, the review page's and the key-release Worker's can never make a Slack request.
    expect(configError({ ...VALID, SLACK_SERVICE_KEYS: JSON.stringify({ slack: EDGE.publicKey }) }).variables).toEqual(["SLACK_SERVICE_KEYS", "SERVICE_KEYS"]);
    expect(configError({ ...VALID, ...review, SLACK_SERVICE_KEYS: JSON.stringify({ slack: DEV.publicKey }) }).variables).toEqual([
      "SLACK_SERVICE_KEYS",
      "REVIEW_SERVICE_KEYS",
    ]);
    const keyrelease = { KEYRELEASE_SERVICE_KEYS: JSON.stringify({ "kr-a": DEV.publicKey }) };
    expect(configError({ ...VALID, ...keyrelease, SLACK_SERVICE_KEYS: JSON.stringify({ slack: DEV.publicKey }) }).variables).toEqual([
      "SLACK_SERVICE_KEYS",
      "KEYRELEASE_SERVICE_KEYS",
    ]);
  });

  it("takes the review page's queue exactly where the deployment holds review keys, as an https origin (rule 116)", () => {
    const keys = { REVIEW_SERVICE_KEYS: JSON.stringify({ review: DEV.publicKey }) };
    expect(loadConfig({ ...VALID, ...keys, REVIEW_PAGE_URL: "https://review.example.com" }).reviewPage).toBe("https://review.example.com/");
    expect(loadConfig({ ...VALID, SYLO_ENV: "local", ...keys, REVIEW_PAGE_URL: "http://localhost:8788" }).reviewPage).toBe("http://localhost:8788/");
    expect(loadConfig(VALID).reviewPage).toBeUndefined();
    expect(loadConfig({ ...VALID, REVIEW_SERVICE_KEYS: "{}", REVIEW_PAGE_URL: "" }).reviewPage).toBeUndefined();
    // Review keys without the queue, and the queue without review keys: a notice would lack the link, or link to a page the backend doesn't serve.
    expect(configError({ ...VALID, ...keys }).variables).toEqual(["REVIEW_PAGE_URL"]);
    expect(configError({ ...VALID, ...keys, REVIEW_PAGE_URL: "" }).variables).toEqual(["REVIEW_PAGE_URL"]);
    expect(configError({ ...VALID, REVIEW_PAGE_URL: "https://review.example.com" }).variables).toEqual(["REVIEW_PAGE_URL"]);
    for (const value of ["http://review.example.com", "https://review.example.com/", "https://review.example.com/queue", "review.example.com"]) {
      expect(configError({ ...VALID, ...keys, REVIEW_PAGE_URL: value }).variables, value).toEqual(["REVIEW_PAGE_URL"]);
    }
    // http to this machine is a local backend's alone: a deployed one never links staff to a loopback address.
    for (const SyloEnv of ["staging", "production"]) {
      for (const value of ["http://localhost:8788", "http://127.0.0.1:8788"]) {
        const env = { ...VALID, SYLO_ENV: SyloEnv, ...keys, REVIEW_PAGE_URL: value };
        expect(configError(env).variables, `${SyloEnv} ${value}`).toEqual(["REVIEW_PAGE_URL"]);
      }
    }
  });

  it("refuses a review page key that the edge's or the key-release Worker's list holds under another name, so neither can call the review routes", () => {
    const edgeKey = configError({ ...VALID, REVIEW_SERVICE_KEYS: JSON.stringify({ review: EDGE.publicKey }) });
    expect(edgeKey.variables).toEqual(["REVIEW_SERVICE_KEYS", "SERVICE_KEYS"]);
    const keyrelease = { KEYRELEASE_SERVICE_KEYS: JSON.stringify({ "kr-a": DEV.publicKey }), REVIEW_SERVICE_KEYS: JSON.stringify({ review: DEV.publicKey }) };
    expect(configError({ ...VALID, ...keyrelease }).variables).toEqual(["REVIEW_SERVICE_KEYS", "KEYRELEASE_SERVICE_KEYS"]);
    const second = JSON.stringify({ review: keyPair().publicKey, "review-next": DEV.publicKey });
    expect(configError({ ...VALID, ...keyrelease, REVIEW_SERVICE_KEYS: second }).variables).toEqual(["REVIEW_SERVICE_KEYS", "KEYRELEASE_SERVICE_KEYS"]);
    const own = { ...keyrelease, REVIEW_SERVICE_KEYS: JSON.stringify({ review: keyPair().publicKey }) };
    expect([...loadConfig({ ...VALID, ...own, REVIEW_PAGE_URL: "https://review.example.com" }).reviewServiceKeys.keys()]).toEqual(["review"]);
  });

  it("takes a multiplayer terms version that is a day written YYYY-MM-DD, and none when unset or empty", () => {
    expect(loadConfig({ ...VALID, MULTIPLAYER_TERMS_VERSION: "2026-11-01" }).multiplayerTerms).toBe("2026-11-01");
    expect(loadConfig({ ...VALID, MULTIPLAYER_TERMS_VERSION: "" }).multiplayerTerms).toBeUndefined();
    expect(loadConfig(VALID).multiplayerTerms).toBeUndefined();
    for (const value of ["2026-02-30", "2026-11", "November"]) {
      expect(configError({ ...VALID, MULTIPLAYER_TERMS_VERSION: value }).variables).toEqual(["MULTIPLAYER_TERMS_VERSION"]);
    }
  });

  it("takes at most 64 test pairs of account ids outside production, and none in any other form (rule 207)", () => {
    const id = (fill: number) => Buffer.alloc(32, fill).toString("base64url");
    const pairs = loadConfig({ ...VALID, PEOPLE_TEST_PAIRS: `${id(1)}:${id(2)},${id(3)}:${id(1)}` }).peopleTestPairs;
    expect(pairs.map((pair) => pair.map((account) => account[0]))).toEqual([
      [1, 2],
      [3, 1],
    ]);
    expect(loadConfig(VALID).peopleTestPairs).toEqual([]);
    expect(loadConfig({ ...VALID, PEOPLE_TEST_PAIRS: "" }).peopleTestPairs).toEqual([]);
    const full = Array.from({ length: 64 }, (_, at) => `${id(at + 1)}:${id(at + 101)}`);
    expect(loadConfig({ ...VALID, PEOPLE_TEST_PAIRS: full.join(",") }).peopleTestPairs).toHaveLength(64);
    const refused = [
      [...full, `${id(200)}:${id(201)}`].join(","),
      `${id(1)}:${id(1)}`,
      `${id(1)}:${id(2)},${id(2)}:${id(1)}`,
      `${id(1)}`,
      `${id(1)}:${id(2)}:${id(3)}`,
      `${id(1)}:${id(2)},`,
      `${id(1).slice(0, 42)}:${id(2)}`,
      `${id(1)} : ${id(2)}`,
    ];
    for (const value of refused) {
      expect(configError({ ...VALID, PEOPLE_TEST_PAIRS: value }).variables, value).toEqual(["PEOPLE_TEST_PAIRS"]);
    }
    // Production starts with none, whatever they are; unset or empty there is no pair.
    const production = { ...VALID, SYLO_ENV: "production" };
    expect(configError({ ...production, PEOPLE_TEST_PAIRS: `${id(1)}:${id(2)}` }).variables).toEqual(["PEOPLE_TEST_PAIRS"]);
    expect(configError({ ...production, PEOPLE_TEST_PAIRS: `${id(1)}:${id(2)}` }).message).not.toContain(id(1));
  });

  it("takes a key set from KEYRELEASE_KEY_SET locally only, and none that breaks the key release spec's rule 4", () => {
    const set = (env: string) => JSON.stringify({ env, generations: [{ generation: 1, sign: DEV.publicKey, recipient: EDGE.publicKey, kem: 32 }] });
    const local = { ...VALID, SYLO_ENV: "local" };
    expect(loadConfig({ ...local, KEYRELEASE_KEY_SET: set("local") }).keyreleaseKeySet?.generations).toHaveLength(1);
    expect(loadConfig({ ...local, KEYRELEASE_KEY_SET: "" }).keyreleaseKeySet).toBeUndefined();
    expect(configError({ ...local, KEYRELEASE_KEY_SET: set("staging") }).variables).toEqual(["KEYRELEASE_KEY_SET"]);
    expect(configError({ ...local, KEYRELEASE_KEY_SET: "{" }).variables).toEqual(["KEYRELEASE_KEY_SET"]);
    expect(configError({ ...VALID, KEYRELEASE_KEY_SET: set("staging") }).variables).toEqual(["KEYRELEASE_KEY_SET"]);
    expect(loadConfig(VALID).keyreleaseKeySet?.env).toBe("staging");
  });

  it("knows its own origin, from PUBLIC_ORIGIN or Railway's generated address, and needs one for dev sign-in", () => {
    expect(loadConfig(VALID).origin).toBeUndefined();
    expect(loadConfig({ ...VALID, RAILWAY_PUBLIC_DOMAIN: "example-1a2b.up.railway.app" }).origin).toBe("https://example-1a2b.up.railway.app");
    const both = { PUBLIC_ORIGIN: "https://api.example.com", RAILWAY_PUBLIC_DOMAIN: "example-1a2b.up.railway.app" };
    expect(loadConfig({ ...VALID, ...both }).origin).toBe("https://api.example.com");
    expect(loadConfig({ ...VALID, PUBLIC_ORIGIN: "http://127.0.0.1:8080" }).origin).toBe("http://127.0.0.1:8080");
    for (const origin of ["http://api.example.com", "https://api.example.com/", "https://api.example.com/v1", "https://u@api.example.com", "api.example.com"]) {
      expect(configError({ ...VALID, PUBLIC_ORIGIN: origin }).variables).toEqual(["PUBLIC_ORIGIN"]);
    }
    expect(configError({ ...VALID, DEV_SIGN_IN_KEYS: JSON.stringify({ "dev-me": DEV.publicKey }) }).variables).toEqual(["PUBLIC_ORIGIN"]);
  });

  it("takes the web app's origins, comma-separated, patterns outside production only, and never a bare star", () => {
    expect(loadConfig(VALID).appOrigins).toEqual([]);
    expect(loadConfig({ ...VALID, APP_ORIGINS: "" }).appOrigins).toEqual([]);
    const origins = "http://localhost:8081, https://app.example.com,https://*.app.example.com";
    expect(loadConfig({ ...VALID, APP_ORIGINS: origins }).appOrigins).toEqual([
      "http://localhost:8081",
      "https://app.example.com",
      "https://*.app.example.com",
    ]);
    const refused = [
      "*",
      "https://*",
      "https://*.com",
      "https://*.*.example.com",
      "https://pr-*.app.example.com",
      "http://*.app.example.com",
      "http://app.example.com",
      "https://app.example.com/",
      "https://app.example.com/app",
      "https://APP.example.com",
      "https://app.example.com:443",
      "app.example.com",
      "null",
      Array.from({ length: 33 }, (_, index) => `https://app-${index}.example.com`).join(","),
    ];
    for (const value of refused) {
      expect(configError({ ...VALID, APP_ORIGINS: value }).variables).toEqual(["APP_ORIGINS"]);
    }
    const production = { ...VALID, SYLO_ENV: "production" };
    expect(loadConfig({ ...production, APP_ORIGINS: "https://app.example.com" }).appOrigins).toEqual(["https://app.example.com"]);
    expect(configError({ ...production, APP_ORIGINS: "https://app.example.com,http://localhost:8081" }).variables).toEqual(["APP_ORIGINS"]);
    expect(configError({ ...production, APP_ORIGINS: "https://*.app.example.com" }).variables).toEqual(["APP_ORIGINS"]);
  });

  it("takes the desktop app's window, tauri://localhost and https://tauri.localhost, production too, and no other tauri or app scheme", () => {
    const desktop = "tauri://localhost,https://tauri.localhost";
    expect(loadConfig({ ...VALID, APP_ORIGINS: `https://app.example.com,${desktop}` }).appOrigins).toEqual([
      "https://app.example.com",
      "tauri://localhost",
      "https://tauri.localhost",
    ]);
    expect(loadConfig({ ...VALID, SYLO_ENV: "production", APP_ORIGINS: desktop }).appOrigins).toEqual(["tauri://localhost", "https://tauri.localhost"]);
    const refused = [
      "tauri://elsewhere",
      "tauri://localhost:1",
      "tauri://localhost/",
      "tauri://Localhost",
      "TAURI://localhost",
      "tauri://*",
      "tauri://*.localhost",
      "tauri://",
      "http://tauri.localhost",
      "capacitor://localhost",
      "file://",
      "app://localhost",
    ];
    for (const value of refused) {
      expect(configError({ ...VALID, APP_ORIGINS: value }).variables, value).toEqual(["APP_ORIGINS"]);
    }
  });

  it("refuses a public key of small order, or written as no canonical key is, whatever the variable", () => {
    const identity = Buffer.from([1, ...new Array(31).fill(0)]).toString("base64url");
    const nonCanonical = Buffer.from([0xee, ...new Array(30).fill(0xff), 0x7f]).toString("base64url");
    // biome-ignore lint/security/noSecrets: a public point of order 8 on the curve, with its sign bit set; no secret.
    const orderEight = Buffer.from("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa", "hex").toString("base64url");
    for (const bad of [identity, nonCanonical, orderEight]) {
      expect(configError({ ...VALID, SESSION_TOKEN_KEYS: JSON.stringify({ "session-2026-10": SESSION.publicKey, other: bad }) }).variables).toEqual([
        "SESSION_TOKEN_KEYS",
      ]);
      expect(configError({ ...VALID, SERVICE_KEYS: JSON.stringify({ edge: bad }) }).variables).toEqual(["SERVICE_KEYS"]);
    }
  });

  it("takes Cloudflare's sending token with its account and the address codes come from, and reads an empty token as none", () => {
    const email = {
      CLOUDFLARE_EMAIL_TOKEN: "cf_test_token",
      CLOUDFLARE_ACCOUNT_ID: "ffffffffffffffffffffffffffffffff",
      EMAIL_FROM: "Sylo <sign-in@example.com>",
    };
    expect(loadConfig({ ...VALID, ...email }).email).toEqual({
      token: "cf_test_token",
      accountId: "ffffffffffffffffffffffffffffffff",
      from: "Sylo <sign-in@example.com>",
    });
    expect(loadConfig({ ...VALID, ...email, CLOUDFLARE_EMAIL_TOKEN: "" }).email).toBeUndefined();
    expect(configError({ ...VALID, ...email, CLOUDFLARE_ACCOUNT_ID: undefined }).variables).toEqual(["CLOUDFLARE_ACCOUNT_ID"]);
    expect(configError({ ...VALID, ...email, EMAIL_FROM: undefined }).variables).toEqual(["EMAIL_FROM"]);
  });

  it("takes the team's addresses reports' notices go to, only with the sender to send them through, and reads an empty value as none", () => {
    const email = { CLOUDFLARE_EMAIL_TOKEN: "cf_test_token", CLOUDFLARE_ACCOUNT_ID: "ffffffffffffffffffffffffffffffff", EMAIL_FROM: "Sylo <a@example.com>" };
    expect(loadConfig({ ...VALID, ...email, FEEDBACK_EMAIL_TO: "reports@example.com" }).feedbackEmailTo).toEqual(["reports@example.com"]);
    expect(loadConfig({ ...VALID, ...email }).feedbackEmailTo).toBeUndefined();
    expect(loadConfig({ ...VALID, FEEDBACK_EMAIL_TO: "" }).feedbackEmailTo).toBeUndefined();
    expect(configError({ ...VALID, FEEDBACK_EMAIL_TO: "reports@example.com" }).variables).toEqual(["FEEDBACK_EMAIL_TO"]);
    expect(configError({ ...VALID, ...email, FEEDBACK_EMAIL_TO: "Team <reports@example.com>" }).variables).toEqual(["FEEDBACK_EMAIL_TO"]);
  });

  it("takes up to 10 different addresses for reports' notices, comma-separated with spaces trimmed, and refuses an empty or bad one", () => {
    const email = { CLOUDFLARE_EMAIL_TOKEN: "cf_test_token", CLOUDFLARE_ACCOUNT_ID: "ffffffffffffffffffffffffffffffff", EMAIL_FROM: "Sylo <a@example.com>" };
    const team = loadConfig({ ...VALID, ...email, FEEDBACK_EMAIL_TO: "ana@example.com, ben@example.com ,cy@mail.example.com" });
    expect(team.feedbackEmailTo).toEqual(["ana@example.com", "ben@example.com", "cy@mail.example.com"]);
    expect(Object.isFrozen(team.feedbackEmailTo)).toBe(true);
    const ten = Array.from({ length: 10 }, (_, index) => `team-${index}@example.com`);
    expect(loadConfig({ ...VALID, ...email, FEEDBACK_EMAIL_TO: ten.join(",") }).feedbackEmailTo).toEqual(ten);
    const refused = [
      [...ten, "team-10@example.com"].join(","),
      "ana@example.com,",
      ",ana@example.com",
      "ana@example.com,,ben@example.com",
      "ana@example.com, ",
      " ",
      "ana@example.com;ben@example.com",
      "ana@example.com ben@example.com",
      "ana@example.com,Ben <ben@example.com>",
      "ana@example.com,ben",
      "ana@example.com,ana@example.com",
    ];
    for (const value of refused) {
      const error = configError({ ...VALID, ...email, FEEDBACK_EMAIL_TO: value });
      expect(error.variables, value).toEqual(["FEEDBACK_EMAIL_TO"]);
      expect(error.message).not.toContain("ana@example.com");
    }
  });

  it("takes the blob bucket, an R2 bucket in the EU jurisdiction, path-style unless told otherwise, all five variables or none", () => {
    const r2 = {
      BLOB_ENDPOINT: "https://ffffffffffffffffffffffffffffffff.eu.r2.cloudflarestorage.com",
      BLOB_BUCKET: "sylo-staging-blobs",
      BLOB_REGION: "auto",
      BLOB_ACCESS_KEY_ID: "test-access-key-id",
      BLOB_SECRET_ACCESS_KEY: "test-secret-access-key",
    };
    expect(loadConfig({ ...VALID, ...r2 }).blobs).toEqual({
      endpoint: r2.BLOB_ENDPOINT,
      bucket: "sylo-staging-blobs",
      region: "auto",
      accessKeyId: "test-access-key-id",
      secretAccessKey: "test-secret-access-key",
      style: "path",
    });
    expect(loadConfig({ ...VALID, ...r2, BLOB_URL_STYLE: "virtual" }).blobs?.style).toBe("virtual");
    expect(loadConfig(VALID).blobs).toBeUndefined();
    const missing = configError({ ...VALID, ...r2, BLOB_SECRET_ACCESS_KEY: "", BLOB_REGION: undefined });
    expect(missing.variables).toEqual(["BLOB_REGION", "BLOB_SECRET_ACCESS_KEY"]);
    expect(missing.message).not.toContain("test-access-key-id");
    expect(configError({ ...VALID, ...r2, BLOB_ENDPOINT: `${r2.BLOB_ENDPOINT}/sylo-staging-blobs` }).variables).toEqual(["BLOB_ENDPOINT"]);
  });

  it("takes a blob folder on a local run alone, never beside a bucket variable, and refuses one on staging and production, naming no path", () => {
    const folder = "/srv/sylo/blobs";
    const local = { ...VALID, SYLO_ENV: "local" };
    expect(loadConfig({ ...local, BLOB_DIR: folder })).toMatchObject({ blobDir: folder, blobs: undefined });
    expect(loadConfig({ ...local, BLOB_DIR: "" }).blobDir).toBeUndefined();
    expect(loadConfig(local).blobDir).toBeUndefined();
    expect(configError({ ...local, BLOB_DIR: "blobs" }).variables).toEqual(["BLOB_DIR"]);

    const bucket = {
      BLOB_ENDPOINT: "https://ffffffffffffffffffffffffffffffff.eu.r2.cloudflarestorage.com",
      BLOB_BUCKET: "sylo-staging-blobs",
      BLOB_REGION: "auto",
      BLOB_ACCESS_KEY_ID: "test-access-key-id",
      BLOB_SECRET_ACCESS_KEY: "test-secret-access-key",
    };
    // Any one of the bucket's variables beside the folder is the wrong store, not a bucket missing its others.
    for (const [name, value] of Object.entries(bucket)) {
      const error = configError({ ...local, BLOB_DIR: folder, [name]: value });
      expect(error.variables, name).toEqual(["BLOB_DIR", name]);
      expect(error.message).not.toContain(folder);
    }
    expect(configError({ ...local, ...bucket, BLOB_DIR: folder }).variables).toEqual(["BLOB_DIR", ...Object.keys(bucket)]);
    expect(loadConfig({ ...local, ...bucket, BLOB_DIR: "" }).blobs?.bucket).toBe("sylo-staging-blobs");

    // A folder on Railway is lost at the next deploy.
    for (const deployment of ["staging", "production"]) {
      const error = configError({ ...VALID, SYLO_ENV: deployment, BLOB_DIR: folder });
      expect(error.variables, deployment).toEqual(["BLOB_DIR"]);
      expect(error.message).toContain(deployment);
      expect(error.message).not.toContain(folder);
      expect(loadConfig({ ...VALID, SYLO_ENV: deployment, BLOB_DIR: "" }).blobDir).toBeUndefined();
    }
  });

  it("reads where blobs are kept alone, for the blob check, by the same rules as a start: the bucket, a folder, or neither", () => {
    const folder = "/srv/sylo/blobs";
    const bucket = {
      BLOB_ENDPOINT: "https://ffffffffffffffffffffffffffffffff.eu.r2.cloudflarestorage.com",
      BLOB_BUCKET: "sylo-staging-blobs",
      BLOB_REGION: "auto",
      BLOB_ACCESS_KEY_ID: "test-access-key-id",
      BLOB_SECRET_ACCESS_KEY: "test-secret-access-key",
    };
    expect(loadBlobPlace({})).toBeUndefined();
    expect(loadBlobPlace(bucket)).toMatchObject({ bucket: { bucket: "sylo-staging-blobs", style: "path" } });
    expect(loadBlobPlace({ SYLO_ENV: "local", BLOB_DIR: folder })).toEqual({ folder });
    // Which deployments take a folder is the deployment's to say, so a folder without one is refused, naming what is missing.
    expect(blobPlaceError({ BLOB_DIR: folder }).variables).toEqual(["SYLO_ENV"]);
    expect(blobPlaceError({ SYLO_ENV: "production", BLOB_DIR: folder }).variables).toEqual(["BLOB_DIR"]);
    expect(blobPlaceError({ SYLO_ENV: "local", BLOB_DIR: folder, BLOB_REGION: "auto" }).variables).toEqual(["BLOB_DIR", "BLOB_REGION"]);
    expect(blobPlaceError({ SYLO_ENV: "local", BLOB_DIR: "blobs" }).variables).toEqual(["BLOB_DIR"]);
  });

  it("sends to its own app alone in production: a second app is a failed start, and today's variables start", () => {
    const production = { ...VALID, SYLO_ENV: "production" };
    expect(loadConfig(production).apnsApps).toEqual(["im.sylo.app"]);
    expect(loadConfig({ ...production, APNS_TOPICS: "" }).apnsApps).toEqual(["im.sylo.app"]);
    // Naming the default again lists no second app.
    expect(loadConfig({ ...production, APNS_TOPICS: "im.sylo.app" }).apnsApps).toEqual(["im.sylo.app"]);
    for (const listed of ["im.sylo.app.staging", "im.sylo.app,im.sylo.app.staging", "im.sylo.app.staging,im.sylo.app.dev"]) {
      const refused = configError({ ...production, APNS_TOPICS: listed });
      expect([listed, refused.variables], listed).toEqual([listed, ["APNS_TOPICS"]]);
      expect(refused.message).toContain("production sends to APNS_TOPIC's app alone");
    }
    expect(loadConfig({ ...VALID, APNS_TOPICS: "im.sylo.app.staging" }).apnsApps).toEqual(["im.sylo.app", "im.sylo.app.staging"]);
  });

  it("takes the APNs key with its id and our team's, all three or none, the app's bundle id as the topic unless given, and only a P-256 key", () => {
    const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const apns = { APNS_KEY: pem, APNS_KEY_ID: "ABC123DEFG", APNS_TEAM_ID: "TEAM456789" };
    expect(loadConfig({ ...VALID, ...apns }).apns).toMatchObject({ keyId: "ABC123DEFG", teamId: "TEAM456789", topic: "im.sylo.app" });
    expect(loadConfig({ ...VALID, ...apns, APNS_TOPIC: "im.sylo.staging" }).apns?.topic).toBe("im.sylo.staging");
    // The apps a device may name for its token: the topic's alone unless more are listed, with or without the key.
    expect([loadConfig(VALID).apnsApps, loadConfig({ ...VALID, ...apns }).apns?.apps]).toEqual([["im.sylo.app"], ["im.sylo.app"]]);
    const listed = { APNS_TOPICS: " im.sylo.app.staging, im.sylo.app ,im.sylo.app.dev" };
    expect(loadConfig({ ...VALID, ...listed }).apnsApps).toEqual(["im.sylo.app", "im.sylo.app.staging", "im.sylo.app.dev"]);
    expect(loadConfig({ ...VALID, ...apns, ...listed }).apns?.apps).toEqual(["im.sylo.app", "im.sylo.app.staging", "im.sylo.app.dev"]);
    expect(loadConfig({ ...VALID, APNS_TOPICS: "" }).apnsApps).toEqual(["im.sylo.app"]);
    for (const bad of ["sylo", "im.sylo.app.staging,im.sylo.app.staging", "im.sylo.app.staging;im.sylo.app.dev", Array(9).fill("a.b").join(",")]) {
      expect(configError({ ...VALID, APNS_TOPICS: bad }).variables, bad).toEqual(["APNS_TOPICS"]);
    }
    // A dashboard field that took the key's text on one line.
    expect(loadConfig({ ...VALID, ...apns, APNS_KEY: pem.replaceAll("\n", " ") }).apns?.keyId).toBe("ABC123DEFG");
    expect(loadConfig(VALID).apns).toBeUndefined();
    expect(loadConfig({ ...VALID, APNS_KEY: "", APNS_KEY_ID: "", APNS_TEAM_ID: "" }).apns).toBeUndefined();
    expect(configError({ ...VALID, ...apns, APNS_TEAM_ID: "" }).variables).toEqual(["APNS_TEAM_ID"]);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const refused = configError({ ...VALID, ...apns, APNS_KEY: rsa });
    expect(refused.variables).toEqual(["APNS_KEY"]);
    expect(refused.message).not.toContain(rsa.split("\n")[1]);
    expect(configError({ ...VALID, ...apns, APNS_KEY_ID: "abc123defg" }).variables).toEqual(["APNS_KEY_ID"]);
  });

  it("takes FCM's service account as Google's JSON key file, whole, and refuses anything else without quoting it", () => {
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const account = {
      type: "service_account",
      project_id: "sylo-550a4",
      // biome-ignore lint/security/noSecrets: a made-up key id, the test's own.
      private_key_id: "0123456789abcdef0123456789abcdef01234567",
      private_key: privateKey,
      client_email: "fcm-sender@sylo-550a4.iam.gserviceaccount.com",
      // biome-ignore lint/security/noSecrets: a made-up client id, the test's own.
      client_id: "123456789012345678901",
      token_uri: "https://oauth2.googleapis.com/token",
    };
    expect(loadConfig({ ...VALID, FCM_SERVICE_ACCOUNT: JSON.stringify(account) }).fcm).toMatchObject({
      projectId: "sylo-550a4",
      clientEmail: account.client_email,
      keyId: account.private_key_id,
    });
    expect(loadConfig({ ...VALID, FCM_SERVICE_ACCOUNT: "" }).fcm).toBeUndefined();
    for (const broken of [
      { ...account, type: "authorized_user" },
      { ...account, private_key: "not a key" },
      { ...account, project_id: "Sylo" },
    ]) {
      const error = configError({ ...VALID, FCM_SERVICE_ACCOUNT: JSON.stringify(broken) });
      expect(error.variables).toEqual(["FCM_SERVICE_ACCOUNT"]);
      expect(error.message).not.toContain(privateKey.split("\n")[1]);
    }
    expect(configError({ ...VALID, FCM_SERVICE_ACCOUNT: "{" }).variables).toEqual(["FCM_SERVICE_ACCOUNT"]);
  });

  it("never puts a private key in the error", () => {
    const error = configError({ ...VALID, SESSION_TOKEN_KEY: `session-2026-10:${NEXT_SESSION.seed}`, CLOUDFLARE_EMAIL_TOKEN: "cf_secret_token" });
    expect(JSON.stringify([error.message, error.variables])).not.toContain(NEXT_SESSION.seed);
    expect(error.message).not.toContain("cf_secret_token");
  });

  it("never puts a value in the error, so a log of it can't leak the database password", () => {
    const error = configError({ ...VALID, DATABASE_URL: `postgres://u:${PASSWORD}@example.invalid/db?sslmode=disable`, PORT: PASSWORD });
    expect(error.message).not.toContain(PASSWORD);
    expect(JSON.stringify(error)).not.toContain(PASSWORD);
  });
});

describe("REVIEW_LOGIN", () => {
  const Review = "reviewer-0a1b2c3d@example.com:424242";

  it("is the reviewer's address and code, on staging", () => {
    expect(loadConfig({ ...VALID, REVIEW_LOGIN: Review }).reviewLogin).toEqual({ email: "reviewer-0a1b2c3d@example.com", code: "424242" });
    expect(loadConfig(VALID).reviewLogin).toBeUndefined();
  });

  // Whatever else production needs to start is not this variable's business: each refusal below is told apart by the variable it names.
  const production = (value: string) => ({ ...VALID, SYLO_ENV: "production", REVIEW_LOGIN: value });
  const AtProduction = `review-fixture@${PRODUCTION_REVIEW_DOMAIN}`;

  it("is refused in every environment but staging and production, naming the variable and never its value", () => {
    const error = configError({ ...VALID, SYLO_ENV: "local", REVIEW_LOGIN: Review });
    expect(error.variables).toEqual(["REVIEW_LOGIN"]);
    expect(error.message).toBe("REVIEW_LOGIN: only staging and production take a review sign-in");
    // The same for an address production would take: where it runs decides, before the address is looked at.
    expect(configError({ ...VALID, SYLO_ENV: "local", REVIEW_LOGIN: `${AtProduction}:424242` }).message).toBe(error.message);
  });

  it("is the reviewer's address and code on production, for an address at production's own domain", () => {
    expect(loadConfig(production(`${AtProduction}:424242`)).reviewLogin).toEqual({ email: AtProduction, code: "424242" });
    expect(loadConfig({ ...VALID, SYLO_ENV: "production" }).reviewLogin).toBeUndefined();
  });

  it("is refused on production for an address on any other domain, a subdomain or a lookalike among them, never saying the value", () => {
    for (const address of [
      "reviewer-0a1b2c3d@example.com",
      `review-fixture@mail.${PRODUCTION_REVIEW_DOMAIN}`,
      `review-fixture@not${PRODUCTION_REVIEW_DOMAIN}`,
      `review-fixture@${PRODUCTION_REVIEW_DOMAIN}.example.com`,
      `review-fixture@staging.${PRODUCTION_REVIEW_DOMAIN}`,
    ]) {
      const error = configError(production(`${address}:424242`));
      expect(error.variables).toEqual(["REVIEW_LOGIN"]);
      expect(error.message).toBe(`REVIEW_LOGIN: production takes a review address only at ${PRODUCTION_REVIEW_DOMAIN}`);
      expect(JSON.stringify([error.message, error.variables])).not.toContain("424242");
      expect(JSON.stringify([error.message, error.variables])).not.toContain(address.slice(0, address.indexOf("@")));
    }
  });

  it("still takes any address the form takes on staging, as it always has", () => {
    for (const address of ["reviewer-0a1b2c3d@example.com", "a.b+c@sub.example.com", AtProduction]) {
      expect(loadConfig({ ...VALID, REVIEW_LOGIN: `${address}:424242` }).reviewLogin?.email).toBe(address);
    }
  });

  it("takes production's domain from the deployment table: the one every production host is under", () => {
    expect(PRODUCTION_REVIEW_DOMAIN).toMatch(/^[a-z0-9-]+\.[a-z]+$/);
    const hosts = Object.entries(deployments).filter(([name]) => name.startsWith("PRODUCTION_"));
    expect(hosts.length).toBeGreaterThan(0);
    for (const [name, value] of hosts) {
      const host = value.includes("://") ? new URL(value).hostname : value;
      expect(host.endsWith(`.${PRODUCTION_REVIEW_DOMAIN}`), name).toBe(true);
    }
  });

  it("is one rule for the start and for each request: staging any address, production its own domain alone, nowhere else", () => {
    expect(takesReviewLogin("staging", "reviewer-0a1b2c3d@example.com")).toBe(true);
    expect(takesReviewLogin("production", AtProduction)).toBe(true);
    expect(takesReviewLogin("production", "reviewer-0a1b2c3d@example.com")).toBe(false);
    expect(takesReviewLogin("production", `x@${PRODUCTION_REVIEW_DOMAIN}@example.com`)).toBe(false);
    expect(takesReviewLogin("local", AtProduction)).toBe(false);
    expect(takesReviewLogin("local", "reviewer-0a1b2c3d@example.com")).toBe(false);
  });

  it("is refused for an address the sign-in form would refuse, which could never be matched", () => {
    for (const value of [
      "a@b:424242",
      "a..b@c.d:424242",
      ".a@b.c:424242",
      "a.@b.c:424242",
      "a b@c.d:424242",
      `${"a".repeat(65)}@b.cd:424242`,
      "é@b.cd:424242",
    ]) {
      const error = configError({ ...VALID, REVIEW_LOGIN: value });
      expect(error.variables).toEqual(["REVIEW_LOGIN"]);
      expect(error.message).not.toContain("424242");
    }
    // What the form takes in lower case is taken.
    expect(loadConfig({ ...VALID, REVIEW_LOGIN: "a.b+c@sub.example.com:000000" }).reviewLogin).toEqual({ email: "a.b+c@sub.example.com", code: "000000" });
  });

  it("is refused unless it is an address in lower case and a six-digit code, naming the variable and never its value", () => {
    for (const value of ["424242", "reviewer@example.com:12345", "Reviewer@example.com:424242", `${Review}:1`, "no-at:424242", "reviewer@example.com:42424a"]) {
      const error = configError({ ...VALID, REVIEW_LOGIN: value });
      expect(error.variables).toEqual(["REVIEW_LOGIN"]);
      expect(error.message).not.toContain("424242");
    }
  });
});

describe("SYLO_EDITION", () => {
  const Namings: readonly EditionNaming[] = ["required", "optional"];

  function editionRefusal(
    named: EditionName | undefined,
    wired: EditionName,
    naming: EditionNaming = "optional",
  ): Pick<ConfigError, "code" | "variables" | "message"> {
    try {
      checkEdition({ namedEdition: named }, { name: wired, naming });
    } catch (error) {
      if (error instanceof ConfigError) {
        return { code: error.code, variables: error.variables, message: error.message };
      }
      throw error;
    }
    throw new Error("expected a ConfigError");
  }

  it("is an edition's exact name, and none where it is unset", () => {
    expect(loadConfig(VALID).namedEdition).toBeUndefined();
    expect(loadConfig({ ...VALID, SYLO_EDITION: "commercial" }).namedEdition).toBe("commercial");
    expect(loadConfig({ ...VALID, SYLO_EDITION: "open" }).namedEdition).toBe("open");
  });

  it("is refused where it is no edition's name, an empty one included, beside every other bad variable", () => {
    for (const value of ["", "Commercial", "open ", "free"]) {
      expect(configError({ ...VALID, SYLO_EDITION: value }).variables).toEqual(["SYLO_EDITION"]);
    }
    expect(configError({ ...VALID, SYLO_EDITION: "", PORT: "x" }).variables).toEqual(["PORT", "SYLO_EDITION"]);
  });

  it("lets an entry start where it names that entry's edition, whether or not the edition must be named, for either edition", () => {
    for (const name of EDITION_NAMES) {
      for (const naming of Namings) {
        expect(() => checkEdition({ namedEdition: name }, { name, naming })).not.toThrow();
      }
    }
  });

  it("lets an entry start where it is unset only for an edition that need not be named", () => {
    for (const name of EDITION_NAMES) {
      expect(() => checkEdition({ namedEdition: undefined }, { name, naming: "optional" })).not.toThrow();
      expect(() => checkEdition({}, { name, naming: "optional" })).not.toThrow();
    }
  });

  it("refuses an entry's start where it is unset and the edition must be named, naming the variable and the edition", () => {
    for (const name of EDITION_NAMES) {
      expect(editionRefusal(undefined, name, "required")).toEqual({
        code: "config.invalid",
        variables: ["SYLO_EDITION"],
        message: `SYLO_EDITION: unset, and this entry starts the ${name} edition, which a deployment must name`,
      });
    }
    expect(() => checkEdition({}, { name: "commercial", naming: "required" })).toThrow(ConfigError);
  });

  it("refuses an entry's start where it names the other edition, either way round and whether or not it must be named, naming both", () => {
    for (const naming of Namings) {
      expect(editionRefusal("open", "commercial", naming)).toEqual({
        code: "config.invalid",
        variables: ["SYLO_EDITION"],
        message: "SYLO_EDITION: names the open edition, and this entry starts the commercial one",
      });
      expect(editionRefusal("commercial", "open", naming)).toEqual({
        code: "config.invalid",
        variables: ["SYLO_EDITION"],
        message: "SYLO_EDITION: names the commercial edition, and this entry starts the open one",
      });
    }
  });
});

describe("another edition's variables", () => {
  const Refusal = "a variable of another edition, which this one refuses to start beside: start that edition's entry, or unset it";
  const Edition: EditionVariables<object> = { fields: {}, trailingFields: {}, foreign: ["OTHER_TOKEN", "OTHER_DATASET"], read: () => ({}) };

  it("refuse a start where one is set, naming it and saying what to do, never its value", () => {
    for (const name of Edition.foreign) {
      const error = configError({ ...VALID, [name]: "not-a-value-to-repeat" }, Edition);
      expect([error.code, error.variables, error.message]).toEqual(["config.invalid", [name], `${name}: ${Refusal}`]);
      expect(JSON.stringify([error.message, error.variables])).not.toContain("not-a-value-to-repeat");
    }
  });

  it("are named in the one refusal beside every other bad variable, after the core's", () => {
    const error = configError({ ...VALID, OTHER_TOKEN: "t", OTHER_DATASET: "d", PORT: "x" }, Edition);
    expect(error.variables).toEqual(["OTHER_DATASET", "OTHER_TOKEN", "PORT"]);
    expect(error.message).toMatch(new RegExp(`^PORT: .+; OTHER_TOKEN: ${Refusal}; OTHER_DATASET: ${Refusal}$`));
  });

  it("start where each is empty, as unset, and where none is set", () => {
    const keys = Object.keys(loadConfig(VALID)).sort();
    expect(Object.keys(loadConfig({ ...VALID, OTHER_TOKEN: "", OTHER_DATASET: "" }, Edition)).sort()).toEqual(keys);
    expect(Object.keys(loadConfig(VALID, Edition)).sort()).toEqual(keys);
  });

  it("are unknown, so ignored, to an edition that names none of them, and to the core alone", () => {
    expect(loadConfig({ ...VALID, OTHER_TOKEN: "t" }).deployment).toBe("staging");
    expect(loadConfig({ ...VALID, OTHER_TOKEN: "t" }, { ...Edition, foreign: [] }).deployment).toBe("staging");
  });

  it("can't name a variable the same pass reads, the core's or the edition's own, whose check it would replace", () => {
    expect(() => loadConfig(VALID, { ...Edition, foreign: ["PORT"] })).toThrow("PORT: read by this edition, so no other edition's");
    const own = { ...Edition, trailingFields: { OTHER_TOKEN: z.string().optional() } };
    expect(() => loadConfig(VALID, own)).toThrow("OTHER_TOKEN: read by this edition, so no other edition's");
  });
});

describe("a standalone server", () => {
  const id = (seed: number) => Buffer.alloc(32, seed).toString("base64url");
  const UnlistedKey = "5a".repeat(32);
  const Standalone = {
    ...VALID,
    SYLO_ENV: "standalone",
    EDGE_URL: "http://127.0.0.1:8787",
    ALLOWED_EMAILS: "ana@example.com",
    SERVER_KEY_ID: id(7),
    UNLISTED_CHALLENGE_KEY: UnlistedKey,
  };
  const keySet = JSON.stringify({ env: "local", generations: [{ generation: 1, sign: DEV.publicKey, recipient: EDGE.publicKey, kem: 32 }] });

  it("checks under production, which store builds sign as, unless STANDALONE_ENVIRONMENT names staging", () => {
    expect(loadConfig(Standalone)).toMatchObject({ deployment: "standalone", environment: "production" });
    expect(loadConfig({ ...Standalone, STANDALONE_ENVIRONMENT: "production" })).toMatchObject({ deployment: "standalone", environment: "production" });
    expect(loadConfig({ ...Standalone, STANDALONE_ENVIRONMENT: "staging" })).toMatchObject({ deployment: "standalone", environment: "staging" });
  });

  it("refuses any other environment, an empty one and local's among them, naming the variable", () => {
    for (const value of ["local", "", "Production", "dev", "preview", " production"]) {
      expect(configError({ ...Standalone, STANDALONE_ENVIRONMENT: value }).variables, value).toEqual(["STANDALONE_ENVIRONMENT"]);
    }
  });

  it("is the only deployment that takes STANDALONE_ENVIRONMENT, even naming its own environment", () => {
    for (const deployment of ["local", "staging", "production"]) {
      const error = configError({ ...VALID, SYLO_ENV: deployment, STANDALONE_ENVIRONMENT: deployment === "staging" ? "staging" : "production" });
      expect(error.variables, deployment).toEqual(["STANDALONE_ENVIRONMENT"]);
    }
  });

  it("carries no key set, whichever environment it checks under, and refuses one given it", () => {
    expect(loadConfig(Standalone).keyreleaseKeySet).toBeUndefined();
    expect(loadConfig({ ...Standalone, STANDALONE_ENVIRONMENT: "staging" }).keyreleaseKeySet).toBeUndefined();
    expect(loadConfig({ ...Standalone, KEYRELEASE_KEY_SET: "" }).keyreleaseKeySet).toBeUndefined();
    expect(configError({ ...Standalone, KEYRELEASE_KEY_SET: keySet }).variables).toEqual(["KEYRELEASE_KEY_SET"]);
  });

  it("takes production's strictness: no dev sign-in, test pairs, short deletion wait, wildcard origin or second APNs app", () => {
    const refused: [string, Record<string, string>][] = [
      ["DEV_SIGN_IN_KEYS", { DEV_SIGN_IN_KEYS: JSON.stringify({ "dev-a": DEV.publicKey }), PUBLIC_ORIGIN: "https://api.example.com" }],
      ["PEOPLE_TEST_PAIRS", { PEOPLE_TEST_PAIRS: `${id(1)}:${id(2)}` }],
      ["DELETION_WAIT_MINUTES", { DELETION_WAIT_MINUTES: "5" }],
      ["APP_ORIGINS", { APP_ORIGINS: "https://*.app.example.com" }],
      ["APNS_TOPICS", { APNS_TOPICS: "im.example.other" }],
    ];
    for (const [variable, env] of refused) {
      const error = configError({ ...Standalone, ...env });
      expect(error.variables, variable).toEqual([variable]);
      expect(error.message, variable).toContain("standalone");
      expect(error.message, variable).not.toContain(id(1));
    }
    expect(loadConfig({ ...Standalone, DELETION_WAIT_MINUTES: "10080", APP_ORIGINS: "https://app.example.com,tauri://localhost" })).toMatchObject({
      deletionWaitMs: 604_800_000,
      appOrigins: ["https://app.example.com", "tauri://localhost"],
    });
  });

  it("sends us nothing: a GlitchTip DSN is refused, and an empty one read as none", () => {
    expect(configError({ ...Standalone, GLITCHTIP_DSN: "https://key@errors.example.com/3" }).variables).toEqual(["GLITCHTIP_DSN"]);
    expect(configError({ ...Standalone, GLITCHTIP_DSN: "https://key@errors.example.com/3", GLITCHTIP_HOST: "errors.example.com" }).variables).toEqual([
      "GLITCHTIP_DSN",
    ]);
    expect(loadConfig({ ...Standalone, GLITCHTIP_DSN: "" }).glitchtipDsn).toBeUndefined();
  });

  it("needs the addresses that may sign in, matched as sign-in normalizes them, and never says one", () => {
    expect([...(loadConfig(Standalone).standalone?.allowedEmails ?? [])]).toEqual(["ana@example.com"]);
    const listed = loadConfig({ ...Standalone, ALLOWED_EMAILS: " Ana@Example.com, ben@example.com,,ana@example.com " }).standalone;
    expect([...(listed?.allowedEmails ?? [])]).toEqual(["ana@example.com", "ben@example.com"]);
    const sixtyFour = Array.from({ length: 64 }, (_, at) => `person${at}@example.com`);
    expect(loadConfig({ ...Standalone, ALLOWED_EMAILS: sixtyFour.join(",") }).standalone?.allowedEmails.size).toBe(64);
    for (const value of [undefined, "", " , "]) {
      expect(configError({ ...Standalone, ALLOWED_EMAILS: value }).variables, String(value)).toEqual(["ALLOWED_EMAILS"]);
    }
    for (const value of ["ana", "ana@example", "Ana <ana@example.com>", "ana@example.com;ben@example.com", [...sixtyFour, "one@example.com"].join(",")]) {
      const error = configError({ ...Standalone, ALLOWED_EMAILS: value });
      expect(error.variables, value).toEqual(["ALLOWED_EMAILS"]);
      expect(error.message, value).not.toContain("ana");
      expect(error.message, value).not.toContain("person");
    }
  });

  it("needs its identity key's id, base64url of 32 bytes, and keeps it for the crypto core; a malformed one refused, naming the variable alone", () => {
    expect(loadConfig(Standalone).standalone?.server).toEqual(new Uint8Array(32).fill(7));
    for (const value of [
      undefined,
      "",
      id(7).slice(1),
      `${id(7)}A`,
      `${id(7).slice(0, 42)}+`,
      Buffer.alloc(31, 7).toString("base64url"),
      id(7).toUpperCase(),
    ]) {
      const error = configError({ ...Standalone, SERVER_KEY_ID: value });
      expect(error.variables, String(value)).toEqual(["SERVER_KEY_ID"]);
      expect(error.message, String(value)).not.toContain(id(7));
    }
  });

  it("is the only deployment with an identity key's id: Sylo's own refuse one, as their core would then refuse every account of theirs", () => {
    for (const deployment of ["local", "staging", "production"]) {
      expect(configError({ ...VALID, SYLO_ENV: deployment, SERVER_KEY_ID: id(7) }).variables, deployment).toEqual(["SERVER_KEY_ID"]);
      expect(loadConfig({ ...VALID, SYLO_ENV: deployment, SERVER_KEY_ID: "" }).standalone, deployment).toBeUndefined();
    }
  });

  it("needs the key its unlisted addresses' challenges are made under, 32 bytes in lowercase hex, held where no print of the config shows it", () => {
    const key = loadConfig(Standalone).standalone?.unlistedKey;
    expect([key?.type, key?.symmetricKeySize, key?.export().toString("hex")]).toEqual(["secret", 32, UnlistedKey]);
    expect(`${JSON.stringify(loadConfig(Standalone))}${inspect(loadConfig(Standalone), { depth: 8 })}`).not.toContain(UnlistedKey);
    for (const value of [undefined, "", UnlistedKey.slice(1), `${UnlistedKey}a`, UnlistedKey.toUpperCase(), `${"5a".repeat(31)}5g`, ` ${UnlistedKey}`]) {
      const error = configError({ ...Standalone, UNLISTED_CHALLENGE_KEY: value });
      expect(error.variables, String(value)).toEqual(["UNLISTED_CHALLENGE_KEY"]);
      expect(error.message, String(value)).not.toMatch(/5a5a|5A5A/);
    }
  });

  it("is the only deployment with an unlisted addresses' key, as no other has a list", () => {
    for (const deployment of ["local", "staging", "production"]) {
      expect(configError({ ...VALID, SYLO_ENV: deployment, UNLISTED_CHALLENGE_KEY: UnlistedKey }).variables, deployment).toEqual(["UNLISTED_CHALLENGE_KEY"]);
      expect(loadConfig({ ...VALID, SYLO_ENV: deployment, UNLISTED_CHALLENGE_KEY: "" }).standalone, deployment).toBeUndefined();
    }
  });

  it("is the only deployment with a list of who may sign in, and the only one with standalone settings at all", () => {
    for (const deployment of ["local", "staging", "production"]) {
      expect(configError({ ...VALID, SYLO_ENV: deployment, ALLOWED_EMAILS: "ana@example.com" }).variables, deployment).toEqual(["ALLOWED_EMAILS"]);
      expect(loadConfig({ ...VALID, SYLO_ENV: deployment, ALLOWED_EMAILS: "" }).standalone, deployment).toBeUndefined();
    }
  });

  it("runs the open edition alone: a Stripe, a counts or an Apple purchase variable each refuses the start, naming it", () => {
    const edition = openEdition().variables;
    for (const variable of ["STRIPE_SECRET_KEY", "COUNTS_ANALYTICS_TOKEN", "APPLE_IAP_KEY_ID"]) {
      const error = configError({ ...Standalone, [variable]: "set" }, edition);
      expect(error.variables, variable).toEqual([variable]);
    }
    expect(loadConfig(Standalone, edition)).toMatchObject({ deployment: "standalone" });
  });

  it("keeps blobs in a folder on its own disk, never beside a bucket variable", () => {
    const folder = "/srv/sylo/blobs";
    expect(loadConfig({ ...Standalone, BLOB_DIR: folder })).toMatchObject({ blobDir: folder, blobs: undefined });
    expect(configError({ ...Standalone, BLOB_DIR: folder, BLOB_REGION: "auto" }).variables).toEqual(["BLOB_DIR", "BLOB_REGION"]);
    expect(loadBlobPlace({ SYLO_ENV: "standalone", BLOB_DIR: folder })).toEqual({ folder });
  });

  it("counts a requester by the connection unless CLIENT_ADDRESS_HEADER names the header its front door writes", () => {
    expect(loadConfig(Standalone).clientAddressHeader).toBeUndefined();
    expect(loadConfig({ ...Standalone, CLIENT_ADDRESS_HEADER: "" }).clientAddressHeader).toBeUndefined();
    expect(loadConfig({ ...Standalone, CLIENT_ADDRESS_HEADER: "X-Real-IP" }).clientAddressHeader).toBe("x-real-ip");
  });

  it("takes no review sign-in and needs the edge's origin, as production does", () => {
    expect(configError({ ...Standalone, REVIEW_LOGIN: "review@example.com:123456" }).variables).toEqual(["REVIEW_LOGIN"]);
    expect(configError({ ...Standalone, EDGE_URL: "" }).variables).toEqual(["EDGE_URL"]);
    expect(takesReviewLogin("standalone", "review@example.com")).toBe(false);
  });
});

describe("the database alone", () => {
  function databaseError(env: Record<string, string | undefined>): ConfigError {
    try {
      loadDatabaseConfig(env);
    } catch (error) {
      if (error instanceof ConfigError) {
        return error;
      }
      throw error;
    }
    throw new Error("expected a ConfigError");
  }

  it("is read as a start reads it, with none of the backend's other variables needed", () => {
    const socket = `postgres://sylo:${PASSWORD}@%2Frun%2Fsylo%2Fpostgres/sylo`;
    const ca = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";
    for (const env of [
      VALID,
      { ...VALID, DATABASE_TLS: "verify", DATABASE_CA_CERT: ca, DATABASE_POOL_MAX: "20" },
      { ...VALID, DATABASE_URL: socket },
      // biome-ignore lint/security/noSecrets: a made-up URL whose percent-escapes are the point of the test.
      { ...VALID, DATABASE_URL: "postgres://a%40b:c%2Fd@[2001:db8::1]/my%20db" },
    ]) {
      expect(loadDatabaseConfig(env)).toEqual(loadConfig(env).database);
    }
    // A standalone server's image asks before its identity key, and so before SERVER_KEY_ID, exists.
    expect(loadDatabaseConfig({ DATABASE_URL: VALID.DATABASE_URL, DATABASE_TLS: "verify" })).toMatchObject({ host: "postgres.example.invalid", tls: "verify" });
    expect(Object.isFrozen(loadDatabaseConfig(VALID))).toBe(true);
  });

  it("is the migrator's own login for a migration where DATABASE_MIGRATOR_URL names one, and the backend's where it is unset or empty", () => {
    const migrator = `postgres://owner:${PASSWORD}@db.example.invalid/railway`;
    expect(loadMigratorDatabaseConfig(VALID)).toEqual(loadDatabaseConfig(VALID));
    expect(loadMigratorDatabaseConfig({ ...VALID, DATABASE_MIGRATOR_URL: "" })).toEqual(loadDatabaseConfig(VALID));
    const env = { ...VALID, DATABASE_MIGRATOR_URL: migrator };
    expect(loadMigratorDatabaseConfig(env)).toEqual(loadDatabaseConfig({ ...VALID, DATABASE_URL: migrator }));
    expect(loadConfig(env).database.user).toBe("sylo");
    try {
      loadMigratorDatabaseConfig({ ...VALID, DATABASE_MIGRATOR_URL: `https://u:${PASSWORD}@example.invalid/db` });
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ variables: ["DATABASE_MIGRATOR_URL"] });
      expect(String(error)).not.toContain(PASSWORD);
    }
  });

  it("refuses what a start refuses, naming the variables and never a value", () => {
    const socket = `postgres://sylo:${PASSWORD}@%2Frun%2Fsylo%2Fpostgres/sylo`;
    for (const [variables, overrides] of [
      [["DATABASE_TLS", "DATABASE_URL"], { DATABASE_URL: socket, DATABASE_TLS: "verify" }],
      [["DATABASE_TLS"], { DATABASE_TLS: "require" }],
      [["DATABASE_URL"], { DATABASE_URL: `postgres://u:${PASSWORD}@example.invalid/db?sslmode=require` }],
      [["DATABASE_URL"], { DATABASE_URL: undefined }],
    ] as const) {
      const env = { ...VALID, ...overrides };
      expect(databaseError(env).variables).toEqual(variables);
      expect(configError(env).variables).toEqual(variables);
      expect(databaseError(env).message).not.toContain(PASSWORD);
    }
  });
});
