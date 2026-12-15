import { describe, expect, it } from "vitest";
import {
  clusterState,
  HBA,
  initdbArgs,
  makeRoleStatements,
  newPasswordStatement,
  otherMajorRefusal,
  POSTGRES_MAJOR,
  readyArgs,
  serverArgs,
  singleUserArgs,
} from "./postgres.ts";

const HEX = "0a".repeat(32);

describe("the inside Postgres", () => {
  it("makes a cluster on an empty folder, opens its own major's, and refuses one of another major alone", () => {
    expect(clusterState([])).toEqual({ kind: "fresh" });
    expect(clusterState([{ name: "17.init", pgVersion: "17\n" }])).toEqual({ kind: "fresh" });
    expect(clusterState([{ name: "17", pgVersion: "17\n" }])).toEqual({ kind: "ours", folder: "/data/postgres/17" });
    expect(
      clusterState([
        { name: "16", pgVersion: "16\n" },
        { name: "17", pgVersion: "17\n" },
      ]),
    ).toEqual({ kind: "ours", folder: "/data/postgres/17" });
    expect(clusterState([{ name: "16", pgVersion: "16\n" }])).toEqual({ kind: "other", majors: [16] });
    expect(clusterState([{ name: "18", pgVersion: "18" }])).toEqual({ kind: "other", majors: [18] });
    expect(clusterState([{ name: "notes", pgVersion: undefined }])).toEqual({ kind: "fresh" });
    expect(POSTGRES_MAJOR).toBe(17);
  });

  it("refuses another major's data in plain words with the steps to take, changing nothing", () => {
    const older = otherMajorRefusal([16]);
    expect(older).toContain("PostgreSQL 16");
    expect(older).toContain(`runs PostgreSQL ${POSTGRES_MAJOR}`);
    expect(older).toContain("Nothing was changed");
    expect(older).toContain("pg_dumpall");
    expect(otherMajorRefusal([18])).toContain("older than the data");
  });

  it("makes its cluster with checksums and a locale no system update can change, its superuser by peer alone", () => {
    const args = initdbArgs("/data/postgres/17.init");
    expect(args).toContain("--username=postgres");
    expect(args).toContain("--auth=peer");
    expect(args).toContain("--locale-provider=builtin");
    expect(args).toContain("--data-checksums");
  });

  it("listens on no port, only on its socket, and lets the backend's role in by password", () => {
    const args = serverArgs("/data/postgres/17");
    expect(args).toContain("listen_addresses=");
    expect(args).toContain("unix_socket_directories=/run/sylo/postgres");
    expect(singleUserArgs("/data/postgres/17")).toContain("listen_addresses=");
    // Single-user mode exits 0 after a failed statement otherwise, and logs the statement with its error: a role's carries its password.
    expect(singleUserArgs("/data/postgres/17")).toContain("exit_on_error=on");
    expect(singleUserArgs("/data/postgres/17")).toContain("log_min_error_statement=panic");
    expect(HBA).toMatch(/^local\s+all\s+postgres\s+peer$/m);
    expect(HBA).toMatch(/^local\s+sylo\s+sylo\s+scram-sha-256$/m);
    expect(HBA).not.toMatch(/^host/m);
  });

  it("makes the backend's role with no superuser, one statement a line, from a hex password alone", () => {
    const statements = makeRoleStatements(HEX);
    expect(statements.trimEnd().split("\n")).toEqual([`CREATE ROLE sylo LOGIN CREATEROLE PASSWORD '${HEX}';`, "CREATE DATABASE sylo OWNER sylo;"]);
    expect(statements).not.toMatch(/SUPERUSER/);
    expect(newPasswordStatement(HEX)).toBe(`ALTER ROLE sylo PASSWORD '${HEX}';\n`);
    expect(() => makeRoleStatements("x'; DROP ROLE postgres; --")).toThrow();
  });

  it("asks the server on its socket whether it accepts connections, which it says only after its recovery", () => {
    expect(readyArgs()).toEqual(["--host", "/run/sylo/postgres", "--username=postgres", "--dbname=postgres", "--quiet"]);
  });
});
