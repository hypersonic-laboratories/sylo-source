// The Postgres inside the image, used when no DATABASE_URL is set: one cluster per major version under the volume's postgres folder, so a future
// image can upgrade by making the next major's folder beside this one. Until an image carries that upgrade, a cluster of another major is refused
// at start with the steps to take, never opened or changed. It listens on no port, only on a unix socket.
import { IMAGE, RUNTIME, VOLUME } from "./layout.ts";

/** The major version the image installs (the Dockerfile's postgresql package). */
export const POSTGRES_MAJOR = 17;

/** The database and role the backend uses. */
export const DATABASE = "sylo";

export type ClusterState =
  | { readonly kind: "fresh" }
  | { readonly kind: "ours"; readonly folder: string }
  /** Only clusters of other majors: refused. */
  | { readonly kind: "other"; readonly majors: readonly number[] };

/** One entry of the postgres folder: its name and, for a cluster, the major its PG_VERSION file names. */
export interface FolderEntry {
  readonly name: string;
  readonly pgVersion: string | undefined;
}

export function clusterFolder(major: number = POSTGRES_MAJOR): string {
  return `${VOLUME.postgres}/${major}`;
}

/** What the postgres folder holds: nothing yet, our major's cluster, or only others. A half-made cluster (`<major>.init`) counts as nothing. */
export function clusterState(entries: readonly FolderEntry[], major: number = POSTGRES_MAJOR): ClusterState {
  const majors = entries.flatMap((entry) => {
    const version = Number(entry.pgVersion?.trim());
    return /^\d+$/.test(entry.name) && Number.isInteger(version) && version > 0 ? [version] : [];
  });
  if (majors.includes(major)) {
    return { kind: "ours", folder: clusterFolder(major) };
  }
  return majors.length === 0 ? { kind: "fresh" } : { kind: "other", majors: [...new Set(majors)].sort((a, b) => a - b) };
}

/** What a start says when the volume holds another major's data, and stops: plain steps, nothing changed. */
export function otherMajorRefusal(majors: readonly number[], major: number = POSTGRES_MAJOR): string {
  const theirs = majors.join(" and ");
  const older = majors.every((each) => each < major);
  return [
    `The database on this volume is from PostgreSQL ${theirs}, and this image runs PostgreSQL ${major}. Nothing was changed.`,
    older
      ? "To move it: start the image you ran before, dump the database (pg_dumpall), start this image on a new volume, and restore the dump into it."
      : "This image is older than the data: run the image you ran before, or a newer one.",
  ].join("\n");
}

/** The arguments to `initdb` for a new cluster: the superuser is the OS user `postgres`, by peer, and nothing else may connect yet. */
export function initdbArgs(folder: string): string[] {
  return [
    "--pgdata",
    folder,
    "--username=postgres",
    "--auth=peer",
    "--encoding=UTF8",
    // The builtin provider sorts by code point and needs no system locale, so an image's glibc update can never change an index's order.
    "--locale-provider=builtin",
    "--builtin-locale=C.UTF-8",
    "--locale=C.UTF-8",
    "--data-checksums",
  ];
}

/** Who may connect, and how: the superuser by peer, the backend's role to its database by password; nothing over TCP, which isn't listened on. */
export const HBA = `# Written by the image at each start (apps/selfhost/src/postgres.ts).
local   all       postgres  peer
local   ${DATABASE}      ${DATABASE}      scram-sha-256
`;

/** The server's settings, given on its command line so an image's update changes them: no TCP port, the socket in the runtime folder. */
export function serverArgs(folder: string): string[] {
  return [
    "-D",
    folder,
    "-c",
    "listen_addresses=",
    "-c",
    `unix_socket_directories=${RUNTIME.postgresSocket}`,
    "-c",
    "unix_socket_permissions=0777",
    "-c",
    "logging_collector=off",
    "-c",
    "log_destination=stderr",
    "-c",
    "timezone=UTC",
  ];
}

/**
 * Single-user mode's arguments, for the statements a first start runs before the server listens. It exits 0 after a failed statement unless
 * `exit_on_error` ends the session there, so a role that wasn't made can't pass for one that was; and it logs no statement's text with its error,
 * as a role's statement carries its password.
 */
export function singleUserArgs(folder: string): string[] {
  return [
    "--single",
    "-D",
    folder,
    "-c",
    "listen_addresses=",
    "-c",
    "exit_on_error=on",
    "-c",
    "log_min_error_statement=panic",
    "-c",
    "log_min_messages=warning",
    "postgres",
  ];
}

/** A hex password, the only form written into a statement here, so no quoting can be got wrong. */
function hexPassword(password: string): string {
  if (!/^[0-9a-f]{32,128}$/.test(password)) {
    throw new Error("the role's password is hex");
  }
  return password;
}

/**
 * The statements that make the backend's role and its database, one a line as single-user mode reads them. The role may make roles, as the
 * migrations make the read-only ones the counts' dashboards would use; it is no superuser.
 */
export function makeRoleStatements(password: string): string {
  return `CREATE ROLE ${DATABASE} LOGIN CREATEROLE PASSWORD '${hexPassword(password)}';\nCREATE DATABASE ${DATABASE} OWNER ${DATABASE};\n`;
}

/** The statement that gives the role a new password, when the file holding its old one is gone. */
export function newPasswordStatement(password: string): string {
  return `ALTER ROLE ${DATABASE} PASSWORD '${hexPassword(password)}';\n`;
}

export function postgresBinary(name: "postgres" | "initdb" | "pg_isready"): string {
  return `${IMAGE.postgresBin(POSTGRES_MAJOR)}/${name}`;
}

/**
 * `pg_isready`'s arguments: it answers 0 only once the server on the socket accepts connections, after any crash recovery. postmaster.pid can't say
 * so: a server killed while ready leaves its file saying "ready", and in a fresh container the next postmaster even has the same process id. It
 * asks as the superuser, run as the OS user postgres, so peer authentication takes it and the server logs no refused connection at each ask.
 */
export function readyArgs(): string[] {
  return ["--host", RUNTIME.postgresSocket, "--username=postgres", "--dbname=postgres", "--quiet"];
}
