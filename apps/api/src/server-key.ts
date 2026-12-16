// `pnpm --filter @sylo/api server-key new|public`: a standalone server's identity key (crypto objects spec, rule 368), as the server's image makes it at
// its first start and reads it at every later one. `new` writes one line of JSON to stdout, `{"private": "<base64url of the 32-byte seed>", "public":
// {"identity": "<base64url>", "server": "<base64url of its key id>", "fingerprint": "XXXXX-XXXXX-XXXXX-XXXXX"}}`, to be read from a pipe and never
// shown; `public` reads the seed's base64url on stdin and writes `{"public": {...}}` alone. The crypto core makes the key from its own randomness and
// computes the id and the fingerprint; this tool only moves the bytes. The backend never runs it: it holds the key's id alone, never the key.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ToolStreams } from "./session-key.ts";

/** A server key's public parts, as the core gives them, for the server to name and print. */
export interface ServerKeyPublic {
  readonly identity: string;
  readonly server: string;
  readonly fingerprint: string;
}

const SEED = /^[A-Za-z0-9_-]{43}$/;

/** An instance that checks no chain: the key is the same in every environment, and its proofs name the environment of the instance that signs. */
async function keyInstance(): Promise<SyloCrypto> {
  return SyloCrypto.instantiate(await loadModule(), { environment: "local" });
}

/** A new server key from the core's randomness: its seed, given out this once, and its public parts. */
export async function newServerKey(): Promise<{ readonly private: string; readonly public: ServerKeyPublic }> {
  const crypto = await keyInstance();
  const { secret, identity, server, fingerprint } = crypto.createServerKey();
  try {
    return { private: encodeBase64url(secret), public: { identity: encodeBase64url(identity), server: encodeBase64url(server), fingerprint } };
  } finally {
    secret.fill(0);
    crypto.dropAll();
  }
}

/** A kept key's public parts, from its seed's base64url; undefined for text that is no seed. */
export async function serverKeyPublic(seedText: string): Promise<ServerKeyPublic | undefined> {
  const seed = SEED.test(seedText) ? decodeBase64url(seedText) : undefined;
  if (seed?.length !== 32) {
    return undefined;
  }
  const crypto = await keyInstance();
  try {
    const { identity, server, fingerprint } = crypto.importServerKey(seed).public();
    return { identity: encodeBase64url(identity), server: encodeBase64url(server), fingerprint };
  } finally {
    seed.fill(0);
    crypto.dropAll();
  }
}

const USAGE = "Usage: pnpm --filter @sylo/api server-key new (a new key, to a pipe) or public (a kept key's seed on stdin)\n";

/** The tool as run: its exit code. `new` writes to no terminal, which would show the key; neither ever echoes a seed it was given. */
export async function serverKeyTool(args: readonly string[], streams: ToolStreams, input: () => Promise<string>): Promise<number> {
  if (args.length !== 1 || (args[0] !== "new" && args[0] !== "public")) {
    streams.err.write(USAGE);
    return 2;
  }
  if (args[0] === "new") {
    if (streams.out.terminal) {
      streams.err.write("server-key: the output holds the server's private key, so it goes only into a pipe or a variable, never to the screen\n");
      return 2;
    }
    streams.out.write(`${JSON.stringify(await newServerKey())}\n`);
    return 0;
  }
  const known = await serverKeyPublic((await input()).trim());
  if (known === undefined) {
    streams.err.write("server-key: what came on stdin is not a server key's seed\n");
    return 2;
  }
  streams.out.write(`${JSON.stringify({ public: known })}\n`);
  return 0;
}

if (import.meta.main) {
  const out = { terminal: process.stdout.isTTY === true, write: (text: string) => process.stdout.write(text) };
  const input = async () => {
    let text = "";
    for await (const chunk of process.stdin) {
      text += String(chunk);
    }
    return text;
  };
  process.exitCode = await serverKeyTool(process.argv.slice(2), { out, err: process.stderr }, input);
}
