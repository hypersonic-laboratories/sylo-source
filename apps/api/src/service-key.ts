// `pnpm --filter @sylo/api service-key <name>`: a new service key for the edge (backend API spec, rule 14), named. It writes one line of JSON
// to stdout, `{"private": "<name>:<base64url of the 32-byte secret>", "public": {"<name>": "<base64url>"}}`, to be read into a variable and
// never shown: the private half goes into the edge's Worker secret EDGE_SERVICE_KEY, the public half into the backend's SERVICE_KEYS. The
// key is a Sylo protocol key, so the crypto core makes it from its own randomness; this tool only moves the bytes out.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ToolStreams } from "./session-key.ts";

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

export async function newServiceKey(name: string): Promise<{ readonly private: string; readonly public: Readonly<Record<string, string>> }> {
  if (!NAME.test(name)) {
    throw new RangeError("a key's name is 1 to 64 letters, digits, - and _");
  }
  // The instance checks no chain, so the environment it serves changes nothing here; the key is the same kind in every one.
  const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "local" });
  const { secret, publicKey } = crypto.createServiceKey();
  try {
    return { private: `${name}:${encodeBase64url(secret)}`, public: { [name]: encodeBase64url(publicKey) } };
  } finally {
    secret.fill(0);
    crypto.dropAll();
  }
}

/** The tool as run: its exit code. Nothing goes to a terminal, which would show the private key; the runbook reads it into a variable. */
export async function serviceKeyTool(args: readonly string[], streams: ToolStreams): Promise<number> {
  const name = args[0] ?? "";
  if (args.length !== 1 || !NAME.test(name)) {
    streams.err.write("Usage: pnpm --filter @sylo/api service-key <name>, the name 1 to 64 letters, digits, - and _\n");
    return 2;
  }
  if (streams.out.terminal) {
    streams.err.write("service-key: the output holds a private key, so it goes only into a pipe or a variable, never to the screen\n");
    return 2;
  }
  streams.out.write(`${JSON.stringify(await newServiceKey(name))}\n`);
  return 0;
}

if (import.meta.main) {
  const out = { terminal: process.stdout.isTTY === true, write: (text: string) => process.stdout.write(text) };
  process.exitCode = await serviceKeyTool(process.argv.slice(2), { out, err: process.stderr });
}
