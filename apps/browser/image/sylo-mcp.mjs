#!/usr/local/bin/node
// sylo-mcp: a client for the stdio MCP servers registered on this computer (`~/.config/sylo/mcp.json`), which `sylo computer mcp` runs. A server is
// started for each call, asked, and stopped (it shares the process group of the run, which ends or kills it whole); its answer is printed as text. A server's environment is the run's own
// plus its registered variables, and for each registered secret the value kept under that name (`sylo browser keep`), which is never printed here.
//   sylo-mcp add <name> <command line> [KEY=value ...] [--secret KEY=kept-name ...]
//   sylo-mcp remove <name> | list | tools <name> [<tool>] | call <name> <tool>   (the call's arguments as JSON on standard input)
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const TOOL = /^[A-Za-z0-9_.-]{1,64}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const home = process.env.HOME ?? homedir();
const registryFile = process.env.SYLO_MCP_REGISTRY ?? join(home, ".config", "sylo", "mcp.json");
const secretsFolder = process.env.SYLO_SECRETS_FOLDER ?? join(home, ".config", "sylo", "secrets");
const SECONDS = Math.min(Math.max(Number(process.env.SYLO_MCP_SECONDS) || 90, 1), 110);
const PROTOCOL = "2025-03-26";
const MAX_TEXT = 200_000;

function fail(message, code = 1) {
  process.stderr.write(`sylo-mcp: ${message}\n`);
  process.exit(code);
}

function registry() {
  try {
    const parsed = JSON.parse(readFileSync(registryFile, "utf8"));
    return parsed !== null && typeof parsed === "object" && parsed.v === 1 && typeof parsed.servers === "object" ? parsed : { v: 1, servers: {} };
  } catch {
    return { v: 1, servers: {} };
  }
}

function save(next) {
  mkdirSync(dirname(registryFile), { recursive: true });
  const temporary = `${registryFile}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, registryFile);
}

function secretValue(name) {
  try {
    const file = JSON.parse(readFileSync(join(secretsFolder, name), "utf8"));
    return typeof file.value === "string" ? file.value : undefined;
  } catch {
    return undefined;
  }
}

// The keys handed to a server, hidden in what it says before this program cuts it short: the broker hides every kept key in the whole output
// (rule 192), but a key cut in two here would be left in a part the broker cannot find.
const handed = new Set();
function hidden(text) {
  let clean = text;
  for (const value of handed) {
    clean = clean.split(value).join("[a kept key, hidden]").split(JSON.stringify(value).slice(1, -1)).join("[a kept key, hidden]");
  }
  return clean;
}

function usage() {
  fail(
    "usage: sylo-mcp add <name> <command> [KEY=value ...] [--secret KEY=kept-name ...] | remove <name> | list | tools <name> [<tool>] | call <name> <tool>",
    2,
  );
}

/** A server started for one conversation: its lines read as JSON, requests answered by id, and its whole group stopped at the end. */
class Server {
  #child;
  #pending = new Map();
  #next = 1;
  #buffer = "";
  #errors = "";
  #exited = false;

  constructor(server) {
    const env = { ...process.env };
    for (const [key, value] of Object.entries(server.env ?? {})) {
      env[key] = value;
    }
    for (const [key, kept] of Object.entries(server.secrets ?? {})) {
      const value = secretValue(kept);
      if (value === undefined) {
        fail(`no key is kept as ${kept} for ${key}; sylo browser keep makes one from a page.`);
      }
      env[key] = value;
      handed.add(value);
    }
    // In the group of the program that runs this one, so the run's end or kill (rule 161) reaches the server too.
    this.#child = spawn("/bin/sh", ["-c", server.command], { env, stdio: ["pipe", "pipe", "pipe"] });
    this.#child.stdout.on("data", (chunk) => this.#read(chunk.toString("utf8")));
    this.#child.stderr.on("data", (chunk) => {
      this.#errors = hidden(this.#errors + chunk.toString("utf8")).slice(-2000);
    });
    this.#child.stdin.on("error", () => undefined);
    this.#child.on("error", (error) => this.#end(`could not start: ${error.message}`));
    this.#child.on("exit", (code, signal) => this.#end(`the server ended (${signal ?? `exit ${code}`})`));
  }

  #end(why) {
    this.#exited = true;
    for (const { reject } of this.#pending.values()) {
      reject(new Error(`${why}${this.#errors === "" ? "" : `; it said: ${this.#errors.trim()}`}`));
    }
    this.#pending.clear();
  }

  #read(text) {
    this.#buffer += text;
    for (let at = this.#buffer.indexOf("\n"); at !== -1; at = this.#buffer.indexOf("\n")) {
      const line = this.#buffer.slice(0, at).trim();
      this.#buffer = this.#buffer.slice(at + 1);
      if (line === "") {
        continue;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.#handle(message);
    }
  }

  #handle(message) {
    if (message === null || typeof message !== "object") {
      return;
    }
    if (message.id !== undefined && message.method === undefined) {
      const waiting = this.#pending.get(message.id);
      if (waiting !== undefined) {
        this.#pending.delete(message.id);
        if (message.error !== undefined) {
          waiting.reject(new Error(`${message.error.message ?? "the server refused"}${message.error.code === undefined ? "" : ` (${message.error.code})`}`));
        } else {
          waiting.resolve(message.result);
        }
      }
      return;
    }
    if (message.id !== undefined && typeof message.method === "string") {
      // A request of the server's own: a ping is answered, anything else (sampling, roots) is not something this client does.
      this.#send(
        message.method === "ping"
          ? { jsonrpc: "2.0", id: message.id, result: {} }
          : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } },
      );
    }
  }

  #send(message) {
    if (!this.#exited) {
      this.#child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  }

  request(method, params) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      if (this.#exited) {
        this.#pending.delete(id);
        reject(new Error(`the server had ended${this.#errors === "" ? "" : `; it said: ${this.#errors.trim()}`}`));
        return;
      }
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  async start() {
    await this.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "sylo", version: "1" } });
    this.#send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  stop() {
    this.#exited = true;
    try {
      process.kill(-this.#child.pid, "SIGKILL");
    } catch {
      this.#child.kill("SIGKILL");
    }
  }
}

async function within(promise, server) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${SECONDS} s`)), SECONDS * 1000);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
    server.stop();
  }
}

function serverNamed(name) {
  const server = registry().servers[name];
  if (server === undefined) {
    fail(`no server is registered as ${name}; sylo-mcp list shows them.`);
  }
  return server;
}

function oneLine(text, max) {
  const flat = String(text ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function describeSchema(schema) {
  const properties = schema !== null && typeof schema === "object" && typeof schema.properties === "object" ? schema.properties : {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  return Object.entries(properties).map(([key, value]) => `${key}${required.has(key) ? "*" : ""}:${typeof value?.type === "string" ? value.type : "any"}`);
}

async function tools(name, only) {
  const server = new Server(serverNamed(name));
  const listed = await within(
    (async () => {
      await server.start();
      const all = [];
      let cursor;
      for (let page = 0; page < 20; page++) {
        const result = await server.request("tools/list", cursor === undefined ? {} : { cursor });
        all.push(...(Array.isArray(result?.tools) ? result.tools : []));
        cursor = result?.nextCursor;
        if (cursor === undefined) {
          break;
        }
      }
      return all;
    })(),
    server,
  );
  if (only !== undefined) {
    const found = listed.find((tool) => tool.name === only);
    if (found === undefined) {
      fail(`${name} has no tool ${only}; sylo-mcp tools ${name} lists them.`);
    }
    process.stdout.write(`${JSON.stringify({ name: found.name, description: found.description, inputSchema: found.inputSchema }, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    listed.length === 0
      ? `${name} lists no tools.\n`
      : `${listed.map((tool) => `${tool.name}(${describeSchema(tool.inputSchema).join(", ")}): ${oneLine(tool.description, 200)}`).join("\n")}\n(* is required)\n`,
  );
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function shown(content) {
  return (Array.isArray(content) ? content : [])
    .map((part) => {
      if (part?.type === "text") {
        return String(part.text);
      }
      if (part?.type === "image" || part?.type === "audio") {
        return `[${part.type} ${part.mimeType ?? ""}, ${String(part.data ?? "").length} characters of data left out]`;
      }
      return JSON.stringify(part);
    })
    .join("\n");
}

async function call(name, tool) {
  const text = await readStdin();
  let args = {};
  if (text !== "") {
    try {
      args = JSON.parse(text);
    } catch {
      fail("the arguments are not JSON", 2);
    }
    if (args === null || typeof args !== "object" || Array.isArray(args)) {
      fail("the arguments are a JSON object", 2);
    }
  }
  const server = new Server(serverNamed(name));
  const result = await within(
    (async () => {
      await server.start();
      return server.request("tools/call", { name: tool, arguments: args });
    })(),
    server,
  );
  const body = shown(result?.content);
  const structured = result?.structuredContent === undefined || body !== "" ? "" : JSON.stringify(result.structuredContent);
  const out = hidden(`${body}${structured}`).slice(0, MAX_TEXT);
  process.stdout.write(`${result?.isError === true ? "The tool reported an error:\n" : ""}${out === "" ? "(it answered with nothing)" : out}\n`);
  if (result?.isError === true) {
    process.exitCode = 1;
  }
}

function add(rest) {
  const [name, command, ...more] = rest;
  if (name === undefined || !NAME.test(name) || command === undefined || command.trim() === "" || command.length > 2000 || command.includes("\n")) {
    usage();
  }
  const env = {};
  const secrets = {};
  for (let at = 0; at < more.length; at++) {
    const item = more[at];
    const isSecret = item === "--secret";
    const pair = isSecret ? more[++at] : item;
    const cut = pair === undefined ? -1 : pair.indexOf("=");
    const key = cut < 0 ? "" : pair.slice(0, cut);
    const value = cut < 0 ? "" : pair.slice(cut + 1);
    if (!ENV_NAME.test(key) || (isSecret ? !NAME.test(value) : value.length > 500)) {
      usage();
    }
    (isSecret ? secrets : env)[key] = value;
  }
  const next = registry();
  next.servers[name] = { command, ...(Object.keys(env).length === 0 ? {} : { env }), ...(Object.keys(secrets).length === 0 ? {} : { secrets }) };
  save(next);
  process.stdout.write(`Registered ${name}. sylo-mcp tools ${name} lists what it offers.\n`);
}

const [, , verb, ...args] = process.argv;
try {
  if (verb === "add") {
    add(args);
  } else if (verb === "remove" && args.length === 1 && NAME.test(args[0])) {
    const next = registry();
    const had = next.servers[args[0]] !== undefined;
    delete next.servers[args[0]];
    save(next);
    process.stdout.write(had ? `Removed ${args[0]}.\n` : `${args[0]} was not registered.\n`);
  } else if (verb === "list" && args.length === 0) {
    const entries = Object.entries(registry().servers);
    process.stdout.write(
      entries.length === 0
        ? "No MCP server is registered.\n"
        : `${entries.map(([name, server]) => `${name}: ${server.command}${server.secrets === undefined ? "" : ` (keys kept as ${Object.values(server.secrets).join(", ")})`}`).join("\n")}\n`,
    );
  } else if (verb === "tools" && args.length >= 1 && args.length <= 2 && NAME.test(args[0]) && (args[1] === undefined || TOOL.test(args[1]))) {
    await tools(args[0], args[1]);
  } else if (verb === "call" && args.length === 2 && NAME.test(args[0]) && TOOL.test(args[1])) {
    await call(args[0], args[1]);
  } else {
    usage();
  }
} catch (error) {
  fail(error instanceof Error ? error.message : "failed");
}
