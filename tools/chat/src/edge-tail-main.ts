// `pnpm edge:tail`: what it prints and why is in edge-tail.ts; when to read it, in docs/ops/dev-environment.md.
import { spawn } from "node:child_process";
import { TailSplitter } from "./call-smoke.ts";
import { eventLinesOf, tailArgsOf } from "./edge-tail.ts";

const args = tailArgsOf(process.argv.slice(2));
if ("exit" in args) {
  process.stdout.write(`${args.text}\n`);
  process.exit(args.exit);
}

// The edge's own wrangler, run in its package by name. Its stdout is the raw tail: read here and never passed on.
const child = spawn("pnpm", ["--filter", "@sylo/edge", "exec", "wrangler", ...args], {
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  stdio: ["ignore", "pipe", "inherit"],
});
const splitter = new TailSplitter();
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk: string) => {
  for (const value of splitter.push(chunk)) {
    for (const line of eventLinesOf(value)) {
      process.stdout.write(`${line}\n`);
    }
  }
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code) => process.exit(code ?? 0));
