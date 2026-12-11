// `pnpm --filter @sylo/tools own-page-check <account id> --env dev --since 15m --note "<words of the fact just told>"`: asserts, from the account's opened traces alone, that
// the own page was written after a fact was told and tells every fact it was handed. Exit 0 only when every check holds; a `not_due` record prints its reason and exits 1.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ownComplete, ownFacts } from "@sylo/loop/page-own-body";
import type { OwnPageTrace } from "@sylo/loop/page-own-trace";

interface Trace {
  readonly id?: string;
  readonly kind?: string;
  readonly work?: string;
  readonly endedAt?: number;
  readonly messages?: readonly {
    readonly role?: string;
    readonly content?: readonly { readonly text?: string }[];
    readonly details?: { readonly action?: string };
  }[];
}

type Written = Trace & Omit<Partial<OwnPageTrace>, "outcome"> & { readonly outcome?: string; readonly why?: string; readonly skeleton?: boolean };

export interface Verdict {
  readonly ok: boolean;
  readonly lines: readonly string[];
}

/** The text of every `page read` result in a trace, newest last. */
export function pageReads(trace: Trace): string[] {
  return (trace.messages ?? [])
    .filter((message) => message.role === "toolResult" && message.details?.action === "page read")
    .map((message) => (message.content ?? []).map((part) => part.text ?? "").join("\n"));
}

/** The record of the first write after `told` (any, when it is 0), checked against the traces read, as the acceptance script asks. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a list of checks, each a guard with its own words
export function checkOwnPage(traces: readonly Trace[], options: { readonly note: string | undefined; readonly told: number }): Verdict {
  const lines: string[] = [];
  const fail = (line: string): Verdict => ({ ok: false, lines: [...lines, `FAIL ${line}`] });
  const pass = (line: string): void => void lines.push(`ok   ${line}`);
  const records = traces
    .filter((trace): trace is Written => trace.work === "page-you" && (trace.endedAt ?? 0) >= options.told)
    .sort((one, other) => (one.endedAt ?? 0) - (other.endedAt ?? 0));
  const notDue = records.filter((each) => each.outcome === "not_due");
  const writes = records.filter((each) => each.outcome !== "not_due");
  if (writes.length === 0) {
    return fail(
      notDue.length > 0
        ? `no write after the fact was told; the page was not due: ${notDue.map((each) => each.why).join(", ")}`
        : "no page-you record after the fact was told",
    );
  }
  const record = writes.at(-1) as Written;
  if (record.skeleton === true) {
    return fail("the record is a skeleton (a sensitive note was read): INCONCLUSIVE for this account");
  }
  if (record.writer !== 2 || record.outcome !== "written") {
    return fail(
      `the last write is writer ${String(record.writer)}, outcome ${String(record.outcome)}${record.untold === undefined ? "" : `, untold ${JSON.stringify(record.untold)}`}`,
    );
  }
  pass(`written by writer 2 at version ${String(record.version)} (${String(record.cause)})`);
  const notes = record.notes ?? [];
  if (options.note !== undefined && !notes.some((note) => note.text.toLowerCase().includes(options.note?.toLowerCase() ?? ""))) {
    return fail(`the new note ("${options.note}") is not among the ${notes.length} notes the page was handed`);
  }
  pass(`the page was handed ${notes.length} notes${options.note === undefined ? "" : `, the new one among them`}`);
  const placed = new Set((record.plan?.units ?? []).flatMap((unit) => unit.refs));
  const left = new Map((record.plan?.left ?? []).map((each) => [each.id, each.why]));
  const input = {
    subject: "you" as const,
    title: "",
    notes: notes.map((note) => ({ id: note.id, version: 1, text: note.text })),
    related: [],
    ...(record.role === undefined ? {} : { roleNote: record.role }),
  };
  const facts = ownFacts(input).filter((fact) => !(record.starters ?? []).includes(fact.id));
  const lost = facts.filter((fact) => !placed.has(fact.id) && !["lead", "repeat", "errand"].includes(left.get(fact.id) ?? ""));
  if (lost.length > 0) {
    return fail(`facts neither placed nor left out for a code: ${lost.map((fact) => `n${fact.id}`).join(", ")}`);
  }
  pass(`${facts.length} facts: ${placed.size} placed, ${facts.length - placed.size} left out for a code`);
  if ((record.untold ?? []).length > 0) {
    return fail(`untold: ${JSON.stringify(record.untold)}`);
  }
  pass("untold is empty");
  pass(`gate removed ${(record.gate ?? []).length} line(s), page stored only with every fact told`);
  const reads = traces
    .filter((trace) => (trace.endedAt ?? 0) > (record.endedAt ?? 0) && trace.work !== "page-you")
    .flatMap((trace) => pageReads(trace))
    .filter((text) => text.includes("[^n"));
  const read = reads.at(-1);
  if (read === undefined) {
    return fail("no traced `page read` run after the write: ask the Sylo to read its page about you, then read the trace again");
  }
  const cited = new Set([...read.matchAll(/\[\^n(\d+)\]/gu)].map((match) => Number(match[1])));
  const uncited = [...placed].filter((id) => !cited.has(id));
  if (uncited.length > 0) {
    return fail(`the stored page does not cite ${uncited.map((id) => `n${id}`).join(", ")}`);
  }
  const missing = ownComplete(read, input, new Set(left.keys()));
  if (missing.length > 0) {
    return fail(`the stored page lacks facts: ${missing.map((each) => `n${each.id}`).join(", ")}`);
  }
  pass("the stored page (traced `page read`) cites every placed note and tells every fact");
  return { ok: true, lines };
}

function opened(account: string, env: string, since: string): Trace[] {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const run = spawnSync("pnpm", ["debug:trace", account, "--env", env, "--since", since, "--json", "--full"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (run.status !== 0) {
    throw new Error(`debug:trace failed: ${run.stderr.slice(0, 300)}`);
  }
  return run.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Trace);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      env: { type: "string", default: "dev" },
      since: { type: "string", default: "15m" },
      note: { type: "string" },
      told: { type: "string", default: "0" },
    },
  });
  const [account] = positionals;
  if (account === undefined) {
    process.stderr.write("usage: own-page-check <account id> --env dev --since 15m [--note <words>] [--told <epoch ms>]\n");
    process.exit(2);
  }
  const verdict = checkOwnPage(opened(account, values.env, values.since), { note: values.note, told: Number(values.told) });
  process.stdout.write(`${verdict.lines.join("\n")}\n${verdict.ok ? "PASS" : "FAIL"}\n`);
  process.exit(verdict.ok ? 0 : 1);
}
