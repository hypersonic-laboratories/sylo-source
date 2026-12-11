// `hub-bot`: the daemon. It polls the public repository every minute (an ETag request, free when nothing moved) and runs one pass of `createBot`. Settings are read from the unit's
// own files: `/etc/hub-bot/config.json` (root-owned) and the credentials systemd loads into `$CREDENTIALS_DIRECTORY` (`github-token`, `audit-key`). No inbound port, no workflow.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadCatalogue } from "../catalogue.ts";
import { auditorFromEnv, fileLedger } from "../submit/audit.ts";
import { createBot, DEFAULT_LIMITS } from "./bot.ts";
import { containerChecker } from "./checker.ts";
import { githubApi } from "./github.ts";
import { logger } from "./log.ts";
import { pingSigner } from "./ping.ts";
import { fileStore } from "./state.ts";

export interface Config {
  readonly repository: string;
  /** The check image, `name@sha256:...`. */
  readonly image: string;
  /** The signer's socket. */
  readonly signerSocket: string;
  readonly openPerOwner?: number;
}

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

/** The config, refused when another user could have written it (it names the image the checks run in and the repository the token acts on). */
export function readConfig(path: string): Config {
  const info = statSync(path);
  if ((info.mode & 0o022) !== 0 || info.uid !== 0) {
    throw new Error("the bot's config is root-owned and writable by no one else");
  }
  const value = JSON.parse(readFileSync(path, "utf8")) as Partial<Config>;
  if (typeof value.repository !== "string" || !REPOSITORY.test(value.repository) || typeof value.image !== "string" || typeof value.signerSocket !== "string") {
    throw new Error("the bot's config needs repository, image and signerSocket");
  }
  return value as Config;
}

function gatesAndReserved(): { reserved: string[]; gates: Record<string, string> } {
  const catalogue = loadCatalogue();
  const gates: Record<string, string> = {};
  for (const [namespace, actions] of catalogue) {
    for (const action of actions) {
      gates[`${namespace} ${action.name}`] = action.gate;
    }
  }
  return { reserved: [...catalogue.keys()], gates };
}

async function main(): Promise<void> {
  // biome-ignore lint/style/noProcessEnv: systemd's own directories for the unit's credentials and state.
  const { CREDENTIALS_DIRECTORY, STATE_DIRECTORY, CONFIG_FILE } = process.env;
  if (CREDENTIALS_DIRECTORY === undefined || STATE_DIRECTORY === undefined) {
    throw new Error("run it as hub-bot.service: it needs the unit's credentials and state directories");
  }
  const config = readConfig(CONFIG_FILE ?? "/etc/hub-bot/config.json");
  const secret = (name: string): string => readFileSync(join(CREDENTIALS_DIRECTORY, name), "utf8").trim();
  const log = logger((line) => process.stdout.write(`${line}\n`));
  const bot = createBot({
    repository: config.repository,
    gh: githubApi({ repository: config.repository, token: secret("github-token") }),
    check: containerChecker({ image: config.image, work: join(STATE_DIRECTORY, "work") }),
    auditor: auditorFromEnv({ OPENROUTER_API_KEY: secret("audit-key") }, fileLedger(join(STATE_DIRECTORY, "spend.jsonl"))),
    catalogue: gatesAndReserved(),
    now: () => new Date(),
    store: fileStore(join(STATE_DIRECTORY, "state.json")),
    ping: async () => {
      if (!(await pingSigner(config.signerSocket))) {
        log({ event: "ping-failed" });
      }
    },
    log,
    limits: { ...DEFAULT_LIMITS, openPerOwner: config.openPerOwner ?? DEFAULT_LIMITS.openPerOwner },
  });
  log({ event: "started" });
  // One pass at a time and a pause after each: a slow pass never overlaps the next.
  for (;;) {
    await bot.tick();
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(() => {
    process.stderr.write("hub-bot stopped\n");
    process.exit(1);
  });
}
