// Whether a backed-up Hub key file is the key the build pins (J3). The key file is read from standard input, so a backup can be tested without ever being
// written to disk:
//
//   age -d -i <(age-plugin-yubikey --identity) ~/.config/sylo-app/hub/production-1.key.age | node apps/hub/src/verify-key.ts --env production --generation 1
//
// It derives the public half in memory and prints one line: whether it is the key `keys/<env>.json` pins at that generation. It never writes, prints or logs
// the key, or any part of it, and an input that is not a key says so without quoting it.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type Environment, hex, publicKeyOfText } from "./keys.ts";

const KEYS = new URL("../keys/", import.meta.url);

/** The one line to print, and the exit status: 0 for a match, 1 for a key that is not the pinned one, 2 for an input that holds no key. */
export function verdict(
  input: string,
  env: Environment,
  generation: number,
  pinned: readonly { generation: number; publicKey: string }[],
): { line: string; status: number } {
  const known = pinned.find((each) => each.generation === generation);
  if (known === undefined) {
    return { line: `keys/${env}.json pins no key of generation ${generation}`, status: 2 };
  }
  if (input.trim() === "") {
    return { line: "nothing received: the decrypt did not give a key (no YubiKey, a wrong touch or PIN, or a wrong file)", status: 2 };
  }
  const held = publicKeyOfText(input, env);
  if (held === undefined) {
    return { line: "what was received is not a Hub key file for this environment", status: 2 };
  }
  if (held.generation === generation && hex(held.publicKey) === known.publicKey) {
    return { line: `matches ${env} key ${generation} (${known.publicKey.slice(0, 8)}...)`, status: 0 };
  }
  return { line: "does not match", status: 1 };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { env: { type: "string" }, generation: { type: "string" } }, strict: true });
  const env = values.env;
  const generation = Number(values.generation);
  if ((env !== "staging" && env !== "production") || !Number.isInteger(generation)) {
    process.stderr.write("usage: verify-key.ts --env <staging|production> --generation <n>   (the key file on standard input)\n");
    process.exit(2);
  }
  const pinned = (JSON.parse(readFileSync(new URL(`${env}.json`, KEYS), "utf8")) as { keys: { generation: number; publicKey: string }[] }).keys;
  const { line, status } = verdict(readFileSync(0, "utf8"), env, generation, pinned);
  process.stdout.write(`${line}\n`);
  process.exit(status);
}
