// The phone line's secrets as files on the maintainer's Mac, in one private folder: the two the Telnyx account's owner saved from the portal
// (the API key and the webhook public key) and the three made here (the Integration Secret's value, the per-call token key and the drain
// token). Each is checked for the shape the edge takes, without a word of it reaching the screen: a problem names the file, never its content.

import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The folder, under the home directory. */
export const SECRETS_DIR = [".config", "sylo-app", "telnyx"] as const;

/** One secret: its file, the Worker secret it becomes, who makes it, and how its shape is checked. */
export interface SecretFile {
  readonly file: string;
  readonly binding: string;
  /** `owner`: saved from Telnyx's portal by the account's owner; `made`: 32 random bytes made here when missing. */
  readonly source: "owner" | "made";
  /** Why the value isn't one the edge takes, or undefined when it is. */
  readonly problem: (value: string) => string | undefined;
}

const PRINTABLE = /^[\x21-\x7e]+$/u;

function printable(min: number): (value: string) => string | undefined {
  return (value) => {
    if (!PRINTABLE.test(value)) {
      return "holds spaces, line breaks or formatting: save it as plain text with only the value";
    }
    return value.length < min || value.length > 512 ? `is ${value.length < min ? "shorter" : "longer"} than the edge takes` : undefined;
  };
}

function decodedLength(value: string, alphabet: RegExp, decode: (text: string) => Buffer): number | undefined {
  return alphabet.test(value) ? decode(value).length : undefined;
}

/** Telnyx's webhook key as its portal shows it: base64 of 32 bytes. */
function publicKeyProblem(value: string): string | undefined {
  const length = decodedLength(value, /^[A-Za-z0-9+/]+={0,2}$/u, (text) => Buffer.from(text, "base64"));
  return length === 32 ? undefined : "isn't Telnyx's webhook public key (base64 of 32 bytes): copy it again from the API keys page";
}

/** The per-call token key: base64url of at least 32 bytes. */
function tokenKeyProblem(value: string): string | undefined {
  const length = decodedLength(value, /^[A-Za-z0-9_-]+$/u, (text) => Buffer.from(text, "base64url"));
  return length !== undefined && length >= 32 ? undefined : "isn't base64url of 32 random bytes";
}

/** Every secret the edge takes for calls, in the order they go on. */
export const SECRET_FILES: readonly SecretFile[] = Object.freeze([
  { file: "api-key", binding: "TELNYX_API_KEY", source: "owner", problem: printable(16) },
  { file: "public-key", binding: "TELNYX_PUBLIC_KEY", source: "owner", problem: publicKeyProblem },
  { file: "llm-secret", binding: "TELNYX_LLM_SECRET", source: "made", problem: printable(32) },
  { file: "call-token-key", binding: "CALL_TOKEN_KEY", source: "made", problem: tokenKeyProblem },
  { file: "drain-token", binding: "CALL_DRAIN_TOKEN", source: "made", problem: printable(32) },
]);

/** Files in the folder that hold no secret, kept so a later run needs no flags: the Voice API app's id and the assistant's. */
export const NOTE_FILES = Object.freeze({ connection: "connection-id", assistant: "assistant-id" });

/** A value as a file holds it: what an editor adds around it (a trailing line break, spaces) taken off. */
export function heldValue(text: string): string {
  return text.trim();
}

/** A new secret: 32 random bytes as base64url, 43 characters, which every one made here takes. */
export function newSecret(random: (bytes: number) => Uint8Array): string {
  return Buffer.from(random(32)).toString("base64url");
}

export type FileState =
  | { readonly state: "missing" }
  | { readonly state: "bad"; readonly problem: string }
  | { readonly state: "ok"; readonly value: string; readonly loose: boolean };

/** Whether a file's mode lets anyone but its owner read it. */
function isLoose(path: string, folder: boolean): boolean {
  const mode = statSync(path).mode & 0o777;
  return folder ? mode !== 0o700 : (mode & 0o077) !== 0;
}

/** The folder of secrets: where it is, and what each file in it holds, read once. */
export class SecretFolder {
  readonly dir: string;

  constructor(home: string) {
    this.dir = join(home, ...SECRETS_DIR);
  }

  exists(): boolean {
    return existsSync(this.dir);
  }

  /** Whether the folder lets anyone but its owner in. */
  looseFolder(): boolean {
    return isLoose(this.dir, true);
  }

  read(secret: SecretFile): FileState {
    const path = join(this.dir, secret.file);
    if (!existsSync(path)) {
      return { state: "missing" };
    }
    const value = heldValue(readFileSync(path, "utf8"));
    if (value === "") {
      return { state: "missing" };
    }
    const problem = secret.problem(value);
    return problem === undefined ? { state: "ok", value, loose: isLoose(path, false) } : { state: "bad", problem };
  }

  /** Writes a secret made here: owner-only from its first byte, and never over a file that exists. */
  write(secret: SecretFile, value: string): void {
    writeFileSync(join(this.dir, secret.file), value, { mode: 0o600, flag: "wx" });
  }

  /** Takes the folder and every secret file to owner-only; answers what it changed, by file name. */
  tighten(): string[] {
    const changed: string[] = [];
    if (isLoose(this.dir, true)) {
      chmodSync(this.dir, 0o700);
      changed.push("the folder");
    }
    for (const secret of SECRET_FILES) {
      const path = join(this.dir, secret.file);
      if (existsSync(path) && isLoose(path, false)) {
        chmodSync(path, 0o600);
        changed.push(secret.file);
      }
    }
    return changed;
  }

  note(name: string): string | undefined {
    const path = join(this.dir, name);
    const value = existsSync(path) ? heldValue(readFileSync(path, "utf8")) : "";
    return value === "" ? undefined : value;
  }

  writeNote(name: string, value: string): void {
    writeFileSync(join(this.dir, name), `${value}\n`, { mode: 0o600 });
  }
}
