#!/usr/local/bin/node
// sylo-secret <name>: the value of a key kept on this computer by `sylo browser keep`, on standard output, for code to use in place of a pasted key
// (`helix config set token "$(sylo-secret helix)"`). `--list` shows each key's name, site and length, never a value. The run's output is cleaned of
// every kept value (the browser-box spec, rule 192), so a value printed by mistake never reaches your Sylo.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const folder = process.env.SYLO_SECRETS_FOLDER ?? join(homedir(), ".config", "sylo", "secrets");
const [, , first, ...rest] = process.argv;

function read(name) {
  try {
    const file = JSON.parse(readFileSync(join(folder, name), "utf8"));
    return file !== null && typeof file === "object" && file.v === 1 && typeof file.value === "string" ? file : undefined;
  } catch {
    return undefined;
  }
}

if (first === "--list" && rest.length === 0) {
  const names = (() => {
    try {
      return readdirSync(folder)
        .filter((each) => NAME.test(each))
        .sort();
    } catch {
      return [];
    }
  })();
  const lines = names.flatMap((name) => {
    const file = read(name);
    return file === undefined ? [] : [`${name}  ${String(file.origin).replace(/^https?:\/\//u, "")}  ${[...file.value].length} characters`];
  });
  process.stdout.write(lines.length === 0 ? "No keys are kept.\n" : `${lines.join("\n")}\n`);
} else if (first !== undefined && NAME.test(first) && rest.length === 0) {
  const file = read(first);
  if (file === undefined) {
    process.stderr.write(`sylo-secret: no key is kept as ${first}; sylo browser keep makes one from a page.\n`);
    process.exit(1);
  }
  process.stdout.write(file.value);
} else {
  process.stderr.write("usage: sylo-secret <name> | --list\n");
  process.exit(2);
}
