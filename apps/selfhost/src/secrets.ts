// The secrets that are ours in the cloud, made by the image at its first start and kept on its volume, never handled by the person: the session
// tokens' key pair and the edge's service key (by the backend's own tools), the edge's HOME_TOKEN_KEY, and the inside database's password. One
// env file per reader, readable by it alone: the backend and workerd each read their own when they start, and nothing prints a key.
import { Refusal } from "./files.ts";
import { USERS, type User, VOLUME } from "./layout.ts";
import { insideDatabaseUrl } from "./variables.ts";

export const KEY_FILES = {
  backend: `${VOLUME.keys}/backend.env`,
  edge: `${VOLUME.keys}/edge.env`,
  /** The inside database's URL with its password, which only a server with no DATABASE_URL has. */
  database: `${VOLUME.keys}/database.env`,
} as const;

/** The names each file holds, which the edge's configuration binds without reading a value. */
export const EDGE_SECRETS = ["SESSION_TOKEN_KEYS", "EDGE_SERVICE_KEY", "HOME_TOKEN_KEY"] as const;
export const BACKEND_SECRETS = ["SESSION_TOKEN_KEY", "SESSION_TOKEN_KEYS", "SERVICE_KEYS"] as const;

/** What the backend's key tools print: the private half named, and the public half by name. */
export interface KeyPair {
  readonly private: string;
  readonly public: Readonly<Record<string, string>>;
}

export interface SecretsIo {
  exists(path: string): boolean;
  isEmpty(path: string): boolean;
  /** Writes a file readable by `owner` alone, whole or not at all. */
  write(path: string, text: string, owner: User): void;
  /** Gives a kept file its owner and its owner-only mode again. */
  secure(path: string, owner: User): void;
  /** One of the backend's key tools, run as the backend's user, its JSON read from a pipe so nothing reaches a terminal. */
  keyTool(tool: "session-key" | "service-key", name: string): Promise<KeyPair>;
  randomHex(bytes: number): string;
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
 * The inside database's file, written once its role has the password: a start that stops between the two finds no file and sets a new one,
 * where the other order could leave a file whose password the role never had.
 */
export function databaseFile(password: string): string {
  return envLine("DATABASE_URL", insideDatabaseUrl(password));
}
