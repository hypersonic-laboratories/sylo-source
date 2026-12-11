import { parseArgs } from "node:util";
import {
  type BoxOptions,
  type BoxStatus,
  boxStatus,
  buildImage,
  DEFAULT_BROKER_PORT,
  DEFAULT_IMAGE,
  DEFAULT_NAME,
  DEFAULT_PORT,
  DEFAULT_UDP_PORT,
  findLanAddress,
  type StartedBox,
  startBox,
  stopBox,
} from "./box.ts";

export const HELP = `Usage: pnpm --filter @sylo/browser box <command> [options]

  build    build the image
  start    build the image (unless --no-build), start a box and wait until neko's page and Chrome answer
  stop     stop the box and remove it with its password
  status   the box's state, neko's address and Chrome's version

Options:
  --name <name>          the box's container name (${DEFAULT_NAME}); start, stop and status
  --image <tag>          the image's tag (${DEFAULT_IMAGE}); build and start
  --port <port>          the port neko's page is published on (${DEFAULT_PORT})
  --udp-port <port>      the UDP port neko's video leaves by, the same on this machine and in the box (${DEFAULT_UDP_PORT})
  --broker-port <port>   the port the broker is published on, on this machine only (${DEFAULT_BROKER_PORT})
  --lan                  publish on every interface and advertise this machine's network address, for a phone on the same network
  --lan-address <ip>     as --lan, with this address
  --no-sandbox           run Chrome without its own sandbox, under Docker's default seccomp profile rather than seccomp.json
  --time-zone <zone>     the box's IANA time zone (this machine's)
  --chrome-flags <flags> more Chrome switches, space-separated
  --no-build             start from the image already built`;

export class UsageError extends Error {
  override readonly name = "UsageError";
}

export type BoxCommand =
  | { readonly kind: "help" }
  | { readonly kind: "build"; readonly image: string | undefined }
  | { readonly kind: "start"; readonly build: boolean; readonly options: BoxOptions }
  | { readonly kind: "stop" | "status"; readonly name: string | undefined };

const COMMANDS = ["build", "start", "stop", "status"] as const;

function port(flag: string, text: string | undefined): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < 1 || value > 65_535) {
    throw new UsageError(`--${flag} takes a port, not ${text}`);
  }
  return value;
}

type Given<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

/** Leaves out what wasn't given, so the API's defaults apply. */
function given<T extends object>(options: T): Given<T> {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as Given<T>;
}

export function parseBoxArgs(argv: readonly string[], lanAddress: () => string | undefined = findLanAddress): BoxCommand {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: "boolean", short: "h" },
      name: { type: "string" },
      image: { type: "string" },
      port: { type: "string" },
      "udp-port": { type: "string" },
      "broker-port": { type: "string" },
      lan: { type: "boolean" },
      "lan-address": { type: "string" },
      "no-sandbox": { type: "boolean" },
      "time-zone": { type: "string" },
      "chrome-flags": { type: "string" },
      "no-build": { type: "boolean" },
    },
  });
  const [verb, ...extra] = positionals;
  if (values.help === true || verb === undefined) {
    return { kind: "help" };
  }
  const command = COMMANDS.find((known) => known === verb);
  if (command === undefined || extra.length > 0) {
    throw new UsageError(command === undefined ? `unknown command ${verb}` : `${verb} takes options only`);
  }
  if (command === "build") {
    return { kind: "build", image: values.image };
  }
  if (command === "stop" || command === "status") {
    return { kind: command, name: values.name };
  }
  let lan = values["lan-address"];
  if (lan === undefined && values.lan === true) {
    lan = lanAddress();
    if (lan === undefined) {
      throw new UsageError("--lan found no address on this machine's network: give one with --lan-address");
    }
  }
  const options: BoxOptions = given({
    name: values.name,
    image: values.image,
    port: port("port", values.port),
    udpPort: port("udp-port", values["udp-port"]),
    brokerPort: port("broker-port", values["broker-port"]),
    lanAddress: lan,
    sandbox: values["no-sandbox"] === true ? false : undefined,
    timeZone: values["time-zone"],
    chromeFlags: values["chrome-flags"],
  });
  return { kind: "start", build: values["no-build"] !== true, options };
}

export function startedText(box: StartedBox): string {
  const lines = [
    `Box ${box.name} running: Chrome ${box.chrome}, its sandbox ${box.sandbox ? "on (seccomp.json)" : "off (--no-sandbox)"}`,
    `neko: ${box.url}${box.lanUrl === undefined ? "" : ` (on the network: ${box.lanUrl})`}`,
    `Password: in ${box.passwordFile}`,
    `Broker: ${box.brokerUrl}, its start and secret in ${box.startFile}`,
  ];
  return `${lines.join("\n")}\n`;
}

export function statusText(status: BoxStatus): string {
  if (status.state === "absent") {
    return `Box ${status.name}: none\n`;
  }
  const lines = [`Box ${status.name}: ${status.state}${status.health === undefined ? "" : `, ${status.health}`}`];
  if (status.url !== undefined) {
    lines.push(`neko: ${status.url}`);
  }
  if (status.state === "running") {
    lines.push(status.chrome === undefined ? "Chrome: not answering yet" : `Chrome ${status.chrome}, its sandbox ${status.sandbox === false ? "off" : "on"}`);
  }
  return `${lines.join("\n")}\n`;
}

async function run(command: BoxCommand): Promise<void> {
  switch (command.kind) {
    case "help":
      process.stdout.write(`${HELP}\n`);
      return;
    case "build":
      await buildImage(given({ image: command.image }));
      return;
    case "start":
      if (command.build) {
        await buildImage(given({ image: command.options.image }));
      }
      process.stdout.write(startedText(await startBox(command.options)));
      return;
    case "stop": {
      const name = command.name ?? DEFAULT_NAME;
      process.stdout.write((await stopBox(name)) ? `Box ${name} stopped and removed\n` : `Box ${name}: none\n`);
      return;
    }
    case "status":
      process.stdout.write(statusText(await boxStatus(command.name ?? DEFAULT_NAME)));
      return;
  }
}

if (import.meta.main) {
  let command: BoxCommand | undefined;
  try {
    command = parseBoxArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${HELP}\n`);
    process.exitCode = 2;
  }
  if (command !== undefined) {
    await run(command).catch((error: unknown) => {
      process.stderr.write(`box: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
  }
}
