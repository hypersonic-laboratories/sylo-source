import { hqFixture } from "@sylo/cli/hq-fixture";
import { describe, expect, it } from "vitest";
import { commandLineFor } from "./cli/catalog.ts";
import { type HqEnv, hqFor, hqLinkFor, hqMisconfiguration, readHqConfig } from "./hq.ts";

const TEAM = `${"PVvQ".padEnd(42, "x")}A`;
const BENCH = `${"ru8c".padEnd(42, "y")}A`;
const TOKEN = { HQ_ACCESS_CLIENT_ID: "abc123.access", HQ_ACCESS_CLIENT_SECRET: "s3cret-value-0000" };

const envOf = (deployment: string, rest: Partial<HqEnv> = {}): HqEnv => ({ SYLO_ENV: deployment, ...rest });
const fixture = () => hqFixture({ now: () => Date.UTC(2026, 11, 2, 12) });

describe("which accounts read HQ", () => {
  it("only an account a list names, and nobody's where the lists are unset", () => {
    const listed = envOf("staging", { HQ_ACCOUNTS: TEAM, HQ_FIXTURE_ACCOUNTS: BENCH, ...TOKEN });
    expect(hqFor(listed, TEAM)).toBe("real");
    expect(hqFor(listed, BENCH)).toBe("fixture");
    expect(hqFor(listed, `${"zzzz".padEnd(42, "z")}A`)).toBeUndefined();
    expect(hqFor(listed, undefined)).toBeUndefined();
    expect(hqFor(envOf("staging", TOKEN), TEAM)).toBeUndefined();
  });

  it("reads the made-up company for an account in both lists, so a bench user never reads real data", () => {
    expect(hqFor(envOf("staging", { HQ_ACCOUNTS: `${TEAM},${BENCH}`, HQ_FIXTURE_ACCOUNTS: BENCH, ...TOKEN }), BENCH)).toBe("fixture");
  });

  it("ignores the made-up company on production, a home and an unknown deployment, and the real HQ at a home", () => {
    // Breaks if production, which also fails its health check with the list set, would still answer from the fixture.
    for (const deployment of ["production", "home", "elsewhere"]) {
      expect(hqFor(envOf(deployment, { HQ_FIXTURE_ACCOUNTS: BENCH }), BENCH), deployment).toBeUndefined();
    }
    expect(hqFor(envOf("production", { HQ_ACCOUNTS: TEAM, ...TOKEN }), TEAM)).toBe("real");
    expect(hqFor(envOf("home", { HQ_ACCOUNTS: TEAM, ...TOKEN }), TEAM)).toBeUndefined();
  });

  it("reaches the real HQ only with its token whole and an https origin", () => {
    expect(readHqConfig(envOf("staging", TOKEN))).toEqual({
      url: "https://admin.sylo.im",
      clientId: TOKEN.HQ_ACCESS_CLIENT_ID,
      clientSecret: TOKEN.HQ_ACCESS_CLIENT_SECRET,
    });
    expect(readHqConfig(envOf("staging", { ...TOKEN, HQ_URL: "https://hq.example.com" }))?.url).toBe("https://hq.example.com");
    for (const broken of [
      { HQ_URL: "http://hq.example.com" },
      { HQ_URL: "https://hq.example.com/api" },
      { HQ_ACCESS_CLIENT_SECRET: "" },
      { HQ_ACCESS_CLIENT_ID: "has space x" },
    ]) {
      expect(readHqConfig(envOf("staging", { ...TOKEN, ...broken })), JSON.stringify(broken)).toBeUndefined();
      expect(hqFor(envOf("staging", { ...TOKEN, ...broken, HQ_ACCOUNTS: TEAM }), TEAM)).toBeUndefined();
    }
  });

  it("locally takes a dev user's id, as the other account lists do", () => {
    expect(hqFor(envOf("local", { HQ_FIXTURE_ACCOUNTS: "b1a2b3-01-t1, b1a2b3-02-t1" }), "b1a2b3-02-t1")).toBe("fixture");
  });
});

describe("HQ's settings and the health check", () => {
  it("refuses the made-up company on production, set at all", () => {
    expect(hqMisconfiguration(envOf("production", { HQ_FIXTURE_ACCOUNTS: BENCH }))).toBe("hq_fixture_in_production");
    expect(hqMisconfiguration(envOf("production", { HQ_FIXTURE_ACCOUNTS: "" }))).toBe("hq_fixture_in_production");
    expect(hqMisconfiguration(envOf("staging", { HQ_FIXTURE_ACCOUNTS: BENCH }))).toBeUndefined();
  });

  // Breaks if production would send Sylo's token to an HQ_URL other than production's HQ.
  it("pins production's HQ to production's HQ origin: any other HQ_URL there fails the check and reaches nothing", () => {
    const other = envOf("production", { HQ_ACCOUNTS: TEAM, ...TOKEN, HQ_URL: "https://hq.example.com" });
    expect(hqMisconfiguration(other)).toBe("hq_url_not_production");
    expect(readHqConfig(other)).toBeUndefined();
    expect(hqFor(other, TEAM)).toBeUndefined();
    expect(hqMisconfiguration(envOf("production", { HQ_ACCOUNTS: TEAM, ...TOKEN, HQ_URL: "https://admin.sylo.im" }))).toBeUndefined();
    expect(readHqConfig(envOf("staging", { ...TOKEN, HQ_URL: "https://hq.example.com" }))?.url).toBe("https://hq.example.com");
  });

  it("refuses accounts listed with no token to reach HQ, and an entry that names no account", () => {
    expect(hqMisconfiguration(envOf("staging", { HQ_ACCOUNTS: TEAM }))).toBe("hq_unconfigured");
    expect(hqMisconfiguration(envOf("staging", { HQ_ACCOUNTS: TEAM, ...TOKEN }))).toBeUndefined();
    expect(hqMisconfiguration(envOf("staging", { HQ_ACCOUNTS: `${TEAM},someone@example.com`, ...TOKEN }))).toBe("hq_accounts_invalid");
    expect(hqMisconfiguration(envOf("staging", { HQ_FIXTURE_ACCOUNTS: `${BENCH} not/an/id` }))).toBe("hq_accounts_invalid");
    expect(hqMisconfiguration(envOf("staging"))).toBeUndefined();
  });
});

describe("the link a listed account gets", () => {
  it("is the object's own made-up company for a bench user, made once, and none for anyone else", () => {
    const made = fixture();
    let calls = 0;
    const own = () => {
      calls += 1;
      return made;
    };
    const env = envOf("staging", { HQ_FIXTURE_ACCOUNTS: BENCH });
    expect(hqLinkFor(env, BENCH, own)).toBe(made);
    expect(hqLinkFor(env, TEAM, own)).toBeUndefined();
    expect(calls).toBe(1);
  });

  it("is the real HQ's origin for a team account", () => {
    const link = hqLinkFor(envOf("production", { HQ_ACCOUNTS: TEAM, ...TOKEN }), TEAM, fixture);
    expect(link?.origin).toBe("https://admin.sylo.im");
  });
});

describe("the command line of a listed account", () => {
  it("has sylo hq, which nobody else gets", () => {
    const names = (line: ReturnType<typeof commandLineFor>) => line.catalog.namespaces.map((each) => each.name);
    expect(names(commandLineFor("staging", { hands: false, hq: true }))).toContain("hq");
    expect(names(commandLineFor("staging", { hands: false }))).not.toContain("hq");
  });
});
