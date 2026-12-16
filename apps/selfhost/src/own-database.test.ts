import { describe, expect, it } from "vitest";
import { type OwnDatabaseAnswer, readAnswer, unansweredSaid } from "./own-database.ts";
import { StartError } from "./supervisor.ts";

describe("the database check's answer", () => {
  it("is read in each of its shapes, as the backend's tool prints them", () => {
    const answers: OwnDatabaseAnswer[] = [
      { database: "new" },
      { database: "used", version: 48 },
      { database: "unreachable", code: "ECONNREFUSED" },
      { database: "unreachable", code: "none" },
      { database: "unreachable", code: "SELF_SIGNED_CERT_IN_CHAIN" },
      { database: "refused", code: "28P01" },
      { database: "misconfigured", variables: "DATABASE_TLS,DATABASE_URL", details: "DATABASE_TLS: a unix socket carries no TLS" },
    ];
    for (const answer of answers) {
      expect(readAnswer(`${JSON.stringify(answer)}\n`)).toEqual(answer);
    }
  });

  it("stops the start on anything else, so no key is decided from a line it can't read", () => {
    for (const line of [
      "",
      "not json",
      "null",
      '"new"',
      '{"database":"empty"}',
      '{"database":"new","version":3}',
      '{"database":"used"}',
      '{"database":"used","version":0}',
      '{"database":"used","version":-2}',
      '{"database":"used","version":1.5}',
      '{"database":"used","version":"7"}',
      '{"database":"unreachable"}',
      '{"database":"unreachable","code":"connect ECONNREFUSED 192.0.2.1:5432"}',
      '{"database":"refused","code":"28p01"}',
      '{"database":"misconfigured","variables":"PASSWORD","details":"x"}',
      // biome-ignore lint/security/noSecrets: an answer of the wrong shape, holding nothing secret.
      '{"database":"misconfigured","variables":"DATABASE_URL","details":"two\\nlines"}',
      `{"database":"misconfigured","variables":"DATABASE_URL","details":"${"x".repeat(501)}"}`,
    ]) {
      expect(() => readAnswer(line), line).toThrow(StartError);
    }
  });

  it("has no words for a database's state, and words for each way it couldn't be asked, naming the variable and never a value", () => {
    expect(unansweredSaid({ database: "new" })).toBeUndefined();
    expect(unansweredSaid({ database: "used", version: 3 })).toBeUndefined();
    expect(unansweredSaid({ database: "unreachable", code: "ENOTFOUND" })).toBe(
      "Your database (DATABASE_URL) didn't answer (ENOTFOUND). Before this server makes its identity key, it asks your database whether a server " +
        "already used it, as every account there belongs to that server's key; it couldn't ask, so the start stops here and has made no key. " +
        "Check that it is running and that this container reaches the address in DATABASE_URL. With DATABASE_TLS=verify, the default, it must " +
        "offer TLS with a certificate this server trusts; DATABASE_TLS=off is for a network that already encrypts. The next start asks again.",
    );
    expect(unansweredSaid({ database: "refused", code: "57P03" })).toContain("refused the connection (SQLSTATE 57P03: it is still starting).");
    expect(
      unansweredSaid({ database: "misconfigured", variables: "DATABASE_URL", details: "DATABASE_URL: must be postgres://user:password@host:port/database" }),
    ).toContain("DATABASE_URL can't be read as the backend reads them: DATABASE_URL: must be postgres://user:password@host:port/database.");
  });
});
