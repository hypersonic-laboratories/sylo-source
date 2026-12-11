// `pnpm --filter @sylo/tools mepedia-replay <trace.jsonl> [--record <n>] [--name "<the person's name>"]`: writes the own page again, with the real model, from the notes a
// `page-you` trace recorded (the notes the account's page was handed), and prints the same record the product keeps, the article and whether every fact is told on it.
// The key is OPENROUTER_API_KEY. Draws on invented notes are no evidence of what an account's page does; this is how a draw uses the account's own.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { nameFromNotes } from "@sylo/loop/page-lead";
import { ownComplete } from "@sylo/loop/page-own-body";
import type { OwnPageTrace } from "@sylo/loop/page-own-trace";
import { writerModels, writeSecond } from "../mepedia-eval/arms.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { record: { type: "string" }, name: { type: "string" } } });
const [file] = positionals;
const key = process.env.OPENROUTER_API_KEY;
if (file === undefined || key === undefined) {
  process.stderr.write('usage: OPENROUTER_API_KEY=... mepedia-replay <trace.jsonl> [--record <n>] [--name "<name>"]\n');
  process.exit(2);
}
const records = readFileSync(file, "utf8")
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map((line) => JSON.parse(line) as OwnPageTrace & { work?: string; skeleton?: boolean })
  .filter((each) => each.work === "page-you" && Array.isArray(each.notes) && each.skeleton !== true);
const record = values.record === undefined ? records.at(-1) : records[Number(values.record)];
if (record === undefined) {
  process.stderr.write("no page-you record with notes in that file\n");
  process.exit(1);
}
const named = values.name ?? nameFromNotes(record.notes.map((note) => note.text));
const words = (text: string): string => (named === undefined ? text : text.replaceAll("{user}", named));
const notes = record.notes.map((note) => ({ id: note.id, version: 1, text: words(note.text), importance: 0.7 }));
const input = {
  subject: "you" as const,
  title: named ?? "You",
  notes,
  related: [{ address: "concept/your-sylo", name: "Sylo" }],
  names: { ...(named === undefined ? {} : { person: named }), sylo: "Sylo" },
  ...(record.role === undefined ? {} : { roleNote: record.role }),
};
const arm = await writeSecond(input as never, writerModels(key));
const left = new Set((arm.written.own?.plan.left ?? []).map((each) => each.id));
const missing = arm.article === undefined ? [] : ownComplete(arm.article, input as never, left);
process.stdout.write(
  `${JSON.stringify({ own: arm.written.own, why: arm.written.why, failed: arm.written.failed, missing }, null, 2)}\n\n${arm.article ?? "(no article)"}\n`,
);
process.exit(arm.article !== undefined && missing.length === 0 ? 0 : 1);
