// The secrets that are ours in the cloud, made by the image at its first start and kept on its volume, never handled by the person: the session tokens'
// key pair and the edge's service key (by the backend's own tools), the edge's HOME_TOKEN_KEY, the inside database's password, the server's identity key
// (by the crypto core, through the backend's server-key tool) and the backend's key for unlisted addresses' challenges. One env file per reader, readable
// by it alone: the backend and workerd each read their own when they start, and nothing prints a key. The server key's id is public and read by both.
import { Refusal } from "./files.ts";
import { ROOT, USERS, type User, VOLUME } from "./layout.ts";
import { type OwnDatabaseAnswer, unansweredSaid } from "./own-database.ts";
import { insideDatabaseUrl } from "./variables.ts";

export const KEY_FILES = {
  backend: `${VOLUME.keys}/backend.env`,
  edge: `${VOLUME.keys}/edge.env`,
  /** The inside database's URL with its password, which only a server with no DATABASE_URL has. */
  database: `${VOLUME.keys}/database.env`,
  /** The server's identity key's seed (`SERVER_KEY`), the edge's alone: made once and never again over a kept one. */
  server: `${VOLUME.keys}/server.env`,
  /** Its key id (`SERVER_KEY_ID`), public, which the backend and the edge both read, and by which a later start knows this volume had a key. */
  serverId: `${VOLUME.keys}/server-id.env`,
  /** The key the backend makes its challenges for addresses off the list under (`UNLISTED_CHALLENGE_KEY`), the backend's alone. */
  unlisted: `${VOLUME.keys}/unlisted.env`,
} as const;

/** The names each file holds, which the edge's configuration binds without reading a value. */
export const EDGE_SECRETS = ["SESSION_TOKEN_KEYS", "EDGE_SERVICE_KEY", "HOME_TOKEN_KEY"] as const;
export const BACKEND_SECRETS = ["SESSION_TOKEN_KEY", "SESSION_TOKEN_KEYS", "SERVICE_KEYS"] as const;
/** The server key's file and its id's, which the edge's configuration binds too; the backend reads only the id's. */
export const SERVER_SECRET = "SERVER_KEY";
export const SERVER_KEY_ID = "SERVER_KEY_ID";
export const UNLISTED_SECRET = "UNLISTED_CHALLENGE_KEY";

/** A server key's public parts, as the crypto core computes them: base64url of its identity and of its key id, and the fingerprint the start prints. */
export interface ServerKeyPublic {
  readonly identity: string;
  readonly server: string;
  readonly fingerprint: string;
}

/** What the backend's key tools print: the private half named, and the public half by name. */
export interface KeyPair {
  readonly private: string;
  readonly public: Readonly<Record<string, string>>;
}

export interface SecretsIo {
  exists(path: string): boolean;
  isEmpty(path: string): boolean;
  /** Writes a file readable by `owner` alone (or, with `mode`, as it says), whole or not at all. */
  write(path: string, text: string, owner: User, mode?: number): void;
  /** Gives a kept file its owner and its owner-only mode again. */
  secure(path: string, owner: User): void;
  /** One of the backend's key tools, run as the backend's user, its JSON read from a pipe so nothing reaches a terminal. */
  keyTool(tool: "session-key" | "service-key", name: string): Promise<KeyPair>;
  randomHex(bytes: number): string;
  read(path: string): string;
  /** The backend's server-key tool, run as the edge's user: a new key from the core, or a kept key's public parts from its seed. */
  newServerKey(): Promise<{ readonly private: string; readonly public: ServerKeyPublic }>;
  serverKeyPublic(seed: string): Promise<ServerKeyPublic>;
  /** Whether a folder of the volume holds anything at all. */
  holdsAnything(folder: string): boolean;
}

/** One line of an env file that both sh and Node's `--env-file` read: the value in single quotes, which neither expands. */
export function envLine(name: string, value: string): string {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
    throw new Error("not a variable's name");
  }
  if (/['\n\r\0]/.test(value)) {
    throw new Error(`${name} holds a quote or a line break, which its env file can't`);
  }
  return `${name}='${value}'\n`;
}

/** The names an env file sets, as `envLine` writes them. */
export function envNames(text: string): string[] {
  return text.split("\n").flatMap((line) => line.match(/^([A-Z][A-Z0-9_]*)='/)?.slice(1, 2) ?? []);
}

/**
 * Makes what the volume lacks and keeps what it has. The session pair and the service key are made together and both files rewritten if either
 * is gone, as each names keys the other's reader checks; tokens signed before then are refused, and their devices sign in again.
 */
export async function ensureKeys(io: SecretsIo): Promise<"made" | "kept"> {
  if (io.exists(KEY_FILES.backend) && io.exists(KEY_FILES.edge)) {
    keepFile(io, KEY_FILES.backend, USERS.backend);
    keepFile(io, KEY_FILES.edge, USERS.edge);
    return "kept";
  }
  const session = await io.keyTool("session-key", "session-1");
  const service = await io.keyTool("service-key", "edge-1");
  const sessionPublic = JSON.stringify(session.public);
  io.write(
    KEY_FILES.backend,
    envLine("SESSION_TOKEN_KEY", session.private) + envLine("SESSION_TOKEN_KEYS", sessionPublic) + envLine("SERVICE_KEYS", JSON.stringify(service.public)),
    USERS.backend,
  );
  io.write(
    KEY_FILES.edge,
    envLine("SESSION_TOKEN_KEYS", sessionPublic) + envLine("EDGE_SERVICE_KEY", service.private) + envLine("HOME_TOKEN_KEY", io.randomHex(32)),
    USERS.edge,
  );
  return "made";
}

/**
 * The key of the backend's challenges for addresses its list doesn't hold, made apart from the others whenever the volume lacks it: so a volume set up
 * before there was one gets it at its next start, and each other file stays as it was. Losing it only ends those challenges early.
 */
export function ensureUnlistedKey(io: Pick<SecretsIo, "exists" | "isEmpty" | "secure" | "write" | "randomHex">): "made" | "kept" {
  if (io.exists(KEY_FILES.unlisted)) {
    keepFile(io, KEY_FILES.unlisted, USERS.backend);
    return "kept";
  }
  io.write(KEY_FILES.unlisted, envLine(UNLISTED_SECRET, io.randomHex(32)), USERS.backend);
  return "made";
}

/**
 * A kept key file, given its one reader and mode again (a restored or copied volume may have changed either), and refused when empty: a file
 * cut short would start a process with no key, which its own check reports far less plainly.
 */
export function keepFile(io: Pick<SecretsIo, "isEmpty" | "secure">, path: string, owner: User): void {
  if (io.isEmpty(path)) {
    throw new Refusal(`${path} is empty: remove it, and the next start makes it again (for the session and service keys, every device then signs in again).`);
  }
  io.secure(path, owner);
}

/**
 * What a server writes on its volume only once its first start made its key, each after it: Postgres's cluster, the accounts' objects, the backend's files,
 * the front door's certificates. Any of them with the key gone is a key lost, never a first start. A person's own database (DATABASE_URL) is no folder here:
 * it is asked (`KeyDatabase`).
 */
export const RAN_HERE = [
  { folder: VOLUME.postgres, what: "its database" },
  { folder: VOLUME.objects, what: "its accounts' objects" },
  { folder: VOLUME.blobs, what: "its files" },
  { folder: VOLUME.caddy, what: "its certificates" },
] as const;

// What a person can do once the server's key is lost, said the same at every refusal about it.
const RESTORE_KEY =
  "Restore it from a backup of this volume. Starting on a new volume instead makes a new server: every app set up for this one stops and shows that the server changed, and the accounts on this one can't be opened there.";

/**
 * The database a new key would be made for: the one inside the image, which only a server writes and whose folder `RAN_HERE` reads, or the person's
 * own, which a whole new volume says nothing about and which is asked instead, connected as the backend will be.
 */
export type KeyDatabase = { readonly kind: "inside" } | { readonly kind: "own"; readonly ask: () => Promise<OwnDatabaseAnswer> };

/** A kept server key, its id named as at its first start; a new one only on a volume no server ran on, for a database no server used. */
export interface ServerKeyState {
  readonly state: "made" | "kept";
  readonly key: ServerKeyPublic;
}

const KEPT_LINE = (name: string) => new RegExp(`^${name}='([A-Za-z0-9_-]{43})'\n?$`);

/** The one value an env file this start wrote holds for `name`, or undefined for a file of any other shape. */
function keptValue(text: string, name: string): string | undefined {
  return text.match(KEPT_LINE(name))?.[1];
}

/** Stops a start that finds no key file on a volume that had a key, or that a server ran on: its key is lost, never to be made again there. */
function refuseLostKey(io: Pick<SecretsIo, "exists" | "holdsAnything">): void {
  if (io.exists(KEY_FILES.serverId)) {
    throw new Refusal(
      `This server's identity key (${KEY_FILES.server}) is gone, but a server ran on this volume: ${KEY_FILES.serverId} holds its key's id. ${RESTORE_KEY}`,
    );
  }
  const holding = RAN_HERE.filter((written) => io.holdsAnything(written.folder));
  const [ran] = holding;
  if (ran !== undefined) {
    // Only a server writes the database, the objects and the certificates; the files folder alone may be a disk mounted there with files of its own.
    if (holding.length === 1 && ran.folder === VOLUME.blobs) {
      throw new Refusal(
        `This server's identity key (${KEY_FILES.server}) is missing, and ${VOLUME.blobs} is not empty: that is where a server keeps people's files. ` +
          `If this server ever held accounts, restore ${KEY_FILES.server} and ${KEY_FILES.serverId} from a backup of this volume: ` +
          "without them its accounts can't be opened. " +
          `If this volume is new and the files in ${VOLUME.blobs} are your own (a disk mounted there that wasn't empty), move them out of it and start again.`,
      );
    }
    throw new Refusal(
      `This server's identity key (${KEY_FILES.server}) is gone, but a server ran on this volume: ${ran.folder} holds ${ran.what}. ${RESTORE_KEY}`,
    );
  }
}

/** Returns only for a database that answered it is new; a used one, or one that couldn't say, stops the start before any key is made. */
function refuseUsedDatabase(answer: OwnDatabaseAnswer): void {
  if (answer.database === "new") {
    return;
  }
  if (answer.database === "used") {
    throw new Refusal(
      `This server's identity key (${KEY_FILES.server}) is missing, and your database (DATABASE_URL) already belongs to a server: the backend's ` +
        `migrations ran there (version ${answer.version}), and every account in it belongs to that server's key. ` +
        `If this is that server, restore ${KEY_FILES.server} and ${KEY_FILES.serverId} from a backup of its volume and start again. ` +
        "If the database is meant to be new, point DATABASE_URL at an empty database. A new key here would make another server: every app set up " +
        "for the one that used this database would stop and show that the server changed, and the accounts in it couldn't be opened.",
    );
  }
  throw new Refusal(unansweredSaid(answer) ?? "Your database (DATABASE_URL) gave no answer the start can read, so it has made no key.");
}

/**
 * The server's identity key: kept at every start once made, and never made over one the volume had. Its key is the identity of every account on the
 * server, which apps pinned and whose chains name its id (crypto objects spec, rule 367): a new one would be another server to every app set up for this
 * one, and its accounts could not be opened. So a start that finds the key gone, from a volume that had one (its id is kept beside it) or that a server
 * ran on (`RAN_HERE`), or for a database of the person's own that a server's migrations ran on, stops and says so; a key file of another key than the id
 * kept, or of no key, or empty, stops it too. A key is made only once that database answered that it is new: no answer is never taken for one. The key is
 * written before its id, so a start cut short between the two leaves a key whose id the next start writes, never an id with no key.
 */
export async function ensureServerKey(io: SecretsIo, database: KeyDatabase): Promise<ServerKeyState> {
  if (io.exists(KEY_FILES.server)) {
    // Its own words, not `keepFile`'s: removing it makes no new key, as its id stays, and a new key would be another server.
    if (io.isEmpty(KEY_FILES.server)) {
      throw new Refusal(`${KEY_FILES.server} is empty: it is this server's identity key, which every app set up for it checks. ${RESTORE_KEY}`);
    }
    io.secure(KEY_FILES.server, USERS.edge);
    const seed = keptValue(io.read(KEY_FILES.server), SERVER_SECRET);
    if (seed === undefined) {
      throw new Refusal(`${KEY_FILES.server} holds no server key: it is this server's identity key, which every app set up for it checks. ${RESTORE_KEY}`);
    }
    const key = await io.serverKeyPublic(seed);
    const named = io.exists(KEY_FILES.serverId) ? keptValue(io.read(KEY_FILES.serverId), SERVER_KEY_ID) : undefined;
    if (named !== undefined && named !== key.server) {
      throw new Refusal(`${KEY_FILES.server} holds another key than the one this server was made with. ${RESTORE_KEY}`);
    }
    io.write(KEY_FILES.serverId, envLine(SERVER_KEY_ID, key.server), ROOT, 0o644);
    return { state: "kept", key };
  }
  refuseLostKey(io);
  if (database.kind === "own") {
    refuseUsedDatabase(await database.ask());
  }
  const made = await io.newServerKey();
  io.write(KEY_FILES.server, envLine(SERVER_SECRET, made.private), USERS.edge);
  io.write(KEY_FILES.serverId, envLine(SERVER_KEY_ID, made.public.server), ROOT, 0o644);
  return { state: "made", key: made.public };
}

/**
 * The inside database's file, written once its role has the password: a start that stops between the two finds no file and sets a new one,
 * where the other order could leave a file whose password the role never had.
 */
export function databaseFile(password: string): string {
  return envLine("DATABASE_URL", insideDatabaseUrl(password));
}
