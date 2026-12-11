// The key page's release tool (SIGNING.md):
//
//   node apps/keys/src/release/cli.ts keygen --env <env> --generation <n> [--out <file>]    make a release key (offline)
//   node apps/keys/src/release/cli.ts sign --env <env> --dist <dir> --key <file> [--seq <n>] [--same-as <dir>] [--ledger <file>] [--last <n>]
//                                                                                          sign a build's release (offline)
//   node apps/keys/src/release/cli.ts verify --env <env> --dist <dir>                      check a signed release (anywhere, no key)
//
// `--pins <file>` names the pinned keys (by default keys/<env>.json beside this package); `--key-page` and `--app` name a preview's or local's
// origins, as the build takes them. keygen and sign refuse to run in CI.
//
// `sign` keeps its own record of the last seq it signed (`--ledger`, by default ~/.config/sylo-app/keys-release/<env>.seq): without `--seq` it
// signs the next, and it refuses a seq that isn't above the last or is a leap past it. `--last <n>` starts a ledger for an environment that
// already has releases. `--same-as <dir>` refuses unless the folder is byte for byte another build, such as CI's artifact (SIGNING.md).

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readDeployment } from "../config.ts";
import type { Deployment } from "./manifest.ts";
import { generateKey, type Ledger, lastSigned, pinnedKeys, readKey, refuseInCi, signRelease, verifyFolder } from "./sign.ts";

const keys = join(dirname(fileURLToPath(import.meta.url)), "../../keys");

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** The signer's record of the last seq it signed: `--ledger`, else one per environment beside the release keys; `--last` starts one. */
function ledgerOf(values: { readonly ledger?: string | undefined; readonly last?: string | undefined }, environment: string): Ledger {
  const file = values.ledger ?? join(homedir(), ".config/sylo-app/keys-release", `${environment}.seq`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  return values.last === undefined ? { file } : { file, start: Number(values.last) };
}

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: [...rest],
    options: {
      env: { type: "string" },
      "key-page": { type: "string" },
      app: { type: "string" },
      generation: { type: "string" },
      out: { type: "string" },
      dist: { type: "string" },
      seq: { type: "string" },
      key: { type: "string" },
      "same-as": { type: "string" },
      ledger: { type: "string" },
      last: { type: "string" },
      pins: { type: "string" },
    },
  });
  const environment = values.env ?? "";
  const origins = readDeployment({ ENVIRONMENT: environment, KEY_PAGE_ORIGIN: values["key-page"], APP_ORIGIN: values.app });
  if (origins === undefined) {
    throw new Error("--env production|staging, or preview|local with --key-page and --app");
  }
  const deployment: Deployment = { environment, keyPage: origins.keyPage, app: origins.app };
  const pins = (): ReturnType<typeof pinnedKeys> => pinnedKeys(values.pins ?? join(keys, `${environment}.json`));
  // biome-ignore lint/style/noProcessEnv: the tool refuses to hold a key where CI runs.
  const env = process.env;
  switch (command) {
    case "keygen": {
      refuseInCi("keygen", env);
      const generation = Number(values.generation);
      const out = values.out ?? join(homedir(), ".config/sylo-app/keys-release", `${environment}-${generation}.key`);
      mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
      const key = generateKey(out, environment, generation);
      say(`key written to ${out} (mode 600); it is never printed, never copied into a repository.`);
      say(`Pin this in apps/keys/keys/${environment}.json:\n  { "generation": ${generation}, "publicKey": "${key.publicKey}" }`);
      return;
    }
    case "sign": {
      refuseInCi("sign", env);
      if (values.dist === undefined || values.key === undefined) {
        throw new Error("sign takes --dist <dir> and --key <file>");
      }
      const ledger = ledgerOf(values, environment);
      const seq = values.seq === undefined ? lastSigned(ledger, deployment) + 1 : Number(values.seq);
      const sameAs = values["same-as"];
      const { manifest } = signRelease(values.dist, deployment, seq, readKey(values.key, environment), pins(), {
        ledger,
        ...(sameAs === undefined ? {} : { sameAs }),
      });
      say(`signed ${environment} release ${seq}: manifest.json (sha256 ${manifest}) and manifest.sig in ${values.dist}`);
      return;
    }
    case "verify": {
      if (values.dist === undefined) {
        throw new Error("verify takes --dist <dir>");
      }
      const manifest = await verifyFolder(values.dist, deployment, pins());
      say(`${environment} release ${manifest.seq}: signed by a pinned key, every file as named`);
      return;
    }
    default:
      throw new Error("keygen, sign or verify");
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
});
