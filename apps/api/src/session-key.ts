// `pnpm --filter @sylo/api session-key <name>`: a new Ed25519 key pair for the backend's session tokens, named. It writes one line of JSON to
// stdout, `{"private": "<name>:<base64url of the 32-byte private key>", "public": {"<name>": "<base64url>"}}`, to be read into a variable and
// never shown: the private half goes into the sealed Railway variable SESSION_TOKEN_KEY, the public half into the lists of SESSION_TOKEN_KEYS.
// Session tokens aren't Sylo protocol crypto, so Node's own crypto makes this key. The edge's service key is a Sylo protocol key: only the
// crypto core makes it, never this tool.
import { generateKeyPairSync } from "node:crypto";

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

export function newKeyPair(name: string): { readonly private: string; readonly public: Readonly<Record<string, string>> } {
  if (!NAME.test(name)) {
    throw new RangeError("a key's name is 1 to 64 letters, digits, - and _");
  }
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { private: `${name}:${String(jwk.d)}`, public: { [name]: String(jwk.x) } };
}

/** Where the tool writes: its output, which may be a terminal, and its messages. */
export interface ToolStreams {
  /** `terminal`: whether the output is a terminal, which would show the private key. */
  readonly out: { readonly terminal: boolean; write(text: string): unknown };
  readonly err: { write(text: string): unknown };
}

/** The tool as run: its exit code. Nothing goes to a terminal, which would show the private key; the runbook reads it into a variable. */
export function sessionKeyTool(args: readonly string[], streams: ToolStreams): number {
  const name = args[0] ?? "";
  if (args.length !== 1 || !NAME.test(name)) {
    streams.err.write("Usage: pnpm --filter @sylo/api session-key <name>, the name 1 to 64 letters, digits, - and _\n");
    return 2;
  }
  if (streams.out.terminal) {
    streams.err.write("session-key: the output holds a private key, so it goes only into a pipe or a variable, never to the screen\n");
    return 2;
  }
  streams.out.write(`${JSON.stringify(newKeyPair(name))}\n`);
  return 0;
}

if (import.meta.main) {
  const out = { terminal: process.stdout.isTTY === true, write: (text: string) => process.stdout.write(text) };
  process.exitCode = sessionKeyTool(process.argv.slice(2), { out, err: process.stderr });
}
