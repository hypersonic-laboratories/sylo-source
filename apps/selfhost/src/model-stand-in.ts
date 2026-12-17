// The model provider stood in for, inside a container of the image under trial, by trials.ts (`walk`); never part of a server. An https server for the
// provider's host name, with a certificate from a root it makes at its start, answering the OpenAI-compatible calls an edge makes with fixed words: a
// turn's streamed reply, a call that isn't streamed, embeddings. It prints one line per call saying what the call carried, never what it said.
//
//   node model-stand-in.ts --host <the provider's host name>     the key it expects as the bearer in STAND_IN_KEY
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { parseArgs } from "node:util";

/** The words every reply is made of, which the trial looks for on the person's device. */
export const REPLY = "The stand-in model answered this message.";

/** Where the root and the certificate are made inside the container; the trial copies the root out from here. */
export const ROOT_PEM = "/tmp/stand-in/root.pem";

/** A host name as a certificate names one, and nothing a command line could read otherwise. */
export const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** What one call carried, as the trial judges it: the person's key as its bearer, and the routing that keeps no prompt (`provider.zdr`, `data_collection`). */
export interface Asked {
  readonly method: string;
  readonly path: string;
  readonly model: string | undefined;
  readonly stream: boolean;
  readonly key: boolean;
  readonly privacy: boolean;
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

/** The provider's path for a chat call, streamed (a turn) or whole, under its base address. */
const COMPLETIONS = "/chat/completions";

/** Whether a call the stand-in took was a turn's: a chat call, streamed, as the loop makes one. */
export function isTurn(call: Asked): boolean {
  return call.method === "POST" && call.path.endsWith(COMPLETIONS) && call.stream;
}

export function judged(method: string, path: string, authorization: string | undefined, body: unknown, key: string): Asked {
  const provider = field(body, "provider");
  const model = field(body, "model");
  return {
    method,
    path,
    model: typeof model === "string" && model.length <= 200 ? model : undefined,
    stream: field(body, "stream") === true,
    key: key !== "" && authorization === `Bearer ${key}`,
    privacy: field(provider, "zdr") === true && field(provider, "data_collection") === "deny",
  };
}

export interface Answer {
  readonly status: number;
  readonly type: string;
  readonly text: string;
}

const COST = { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18, cost: 0.000001 } as const;

/** One chunk of a streamed reply in the provider's event form (one JSON object per `data:` line). */
function chunk(model: string, content: string, finish: string | null, usage?: object): string {
  const choice = { index: 0, delta: { role: "assistant", content }, finish_reason: finish };
  const head = { id: "gen-stand-in", provider: "StandIn", model, object: "chat.completion.chunk", created: 1_790_000_000 };
  return `data: ${JSON.stringify({ ...head, choices: [choice], ...(usage === undefined ? {} : { usage }) })}\n\n`;
}

/** The answer to one call: a streamed or a whole reply of REPLY, unit vectors of the length asked, the empty model list, or a 404. */
export function answer(method: string, path: string, body: unknown): Answer {
  const model = typeof field(body, "model") === "string" ? String(field(body, "model")) : "stand-in/model";
  if (method === "POST" && path.endsWith(COMPLETIONS)) {
    if (field(body, "stream") === true) {
      const text = [chunk(model, REPLY, null), chunk(model, "", "stop"), chunk(model, "", "stop", COST), "data: [DONE]\n\n"].join("");
      return { status: 200, type: "text/event-stream", text };
    }
    const message = { role: "assistant", content: REPLY };
    const whole = { id: "gen-stand-in", provider: "StandIn", model, object: "chat.completion", choices: [{ index: 0, message, finish_reason: "stop" }] };
    return { status: 200, type: "application/json", text: JSON.stringify({ ...whole, usage: COST }) };
  }
  if (method === "POST" && path.endsWith("/embeddings")) {
    const input = field(body, "input");
    const count = Array.isArray(input) ? input.length : 1;
    const asked = Number(field(body, "dimensions"));
    const length = Number.isInteger(asked) && asked > 0 && asked <= 8192 ? asked : 1024;
    const vector = Array.from({ length }, (_, at) => (at === 0 ? 1 : 0));
    const data = Array.from({ length: count }, (_, index) => ({ object: "embedding", index, embedding: vector }));
    return {
      status: 200,
      type: "application/json",
      text: JSON.stringify({ object: "list", model, data, usage: { prompt_tokens: count, total_tokens: count } }),
    };
  }
  if (method === "GET" && path.endsWith("/models")) {
    return { status: 200, type: "application/json", text: JSON.stringify({ data: [] }) };
  }
  return { status: 404, type: "application/json", text: JSON.stringify({ error: { code: 404, message: "the stand-in answers no such call" } }) };
}

/** A root and a certificate for `host` it signs, made with the image's openssl; the root's subject hash names it in a hashed certificate folder. */
function certificates(host: string): { readonly key: Buffer; readonly cert: Buffer; readonly hash: string } {
  const dir = ROOT_PEM.slice(0, ROOT_PEM.lastIndexOf("/"));
  mkdirSync(dir, { recursive: true });
  const openssl = (args: readonly string[]): string => execFileSync("openssl", [...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const curve = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
  openssl(["req", "-x509", ...curve, "-keyout", "root.key", "-out", "root.pem", "-days", "1", "-subj", "/CN=Sylo trial root"]);
  openssl(["req", ...curve, "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", `/CN=${host}`]);
  writeFileSync(`${dir}/leaf.cnf`, `subjectAltName=DNS:${host}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`);
  openssl([
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    "root.pem",
    "-CAkey",
    "root.key",
    "-CAcreateserial",
    "-out",
    "leaf.pem",
    "-days",
    "1",
    "-extfile",
    "leaf.cnf",
  ]);
  const hash = openssl(["x509", "-hash", "-noout", "-in", "root.pem"]).trim();
  return { key: readFileSync(`${dir}/leaf.key`), cert: readFileSync(`${dir}/leaf.pem`), hash };
}

function main(): void {
  const host = parseArgs({ options: { host: { type: "string" } } }).values.host ?? "";
  if (!HOST.test(host)) {
    process.stderr.write("usage: model-stand-in.ts --host <the provider's host name>\n");
    process.exitCode = 2;
    return;
  }
  // biome-ignore lint/style/noProcessEnv: the key the trial gave the server, handed to this container by name and never printed.
  const key = process.env.STAND_IN_KEY ?? "";
  const { key: tlsKey, cert, hash } = certificates(host);
  const server = createServer({ key: tlsKey, cert }, (request, response) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (part: string) => {
      text += part;
    });
    request.on("end", () => {
      let body: unknown;
      try {
        body = text === "" ? undefined : JSON.parse(text);
      } catch {
        body = undefined;
      }
      const path = new URL(request.url ?? "/", "https://stand-in.invalid").pathname;
      const method = request.method ?? "";
      process.stdout.write(`stand-in.asked ${JSON.stringify(judged(method, path, request.headers.authorization, body, key))}\n`);
      const answered = answer(method, path, body);
      response.writeHead(answered.status, { "content-type": answered.type });
      response.end(answered.text);
    });
  });
  server.listen(443, "0.0.0.0", () => process.stdout.write(`stand-in.ready ${hash}\n`));
}

// Run in the container, not imported: the trial reads REPLY and the root's path from here.
if (import.meta.main) {
  main();
}
