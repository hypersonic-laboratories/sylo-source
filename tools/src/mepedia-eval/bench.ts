// The eval's input: the seed bench's made-up history read by the product's import reader (or a saved reading), the kept facts as the store's notes,
// each fact's dated passage in the history, and the pages each writer is asked for. Made-up text only crosses to a model.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ArticleNames, type ElectedPage, electPages, withPassages } from "@sylo/loop/page-articles";
import type { Note } from "@sylo/loop/store";
import type { ChatModel } from "../ingest-eval/model.ts";
import { readBody } from "../ingest-eval/reader.ts";
import { refile } from "./refile.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));

/** The persona of the seed bench: a hardware founder, her company and her Sylo. */
export const PERSON = "Noor";
export const SYLO = "Wren";
export const NOW = Date.UTC(2026, 9, 26, 12);
/** Her details give a pronoun, as the owner's Personal details do when they are set. */
export const NAMES: ArticleNames = { person: PERSON, sylo: SYLO, pronoun: "she" };

export interface Fact {
  readonly id: number;
  readonly text: string;
  readonly about: readonly { name: string; kind: string }[];
  readonly importance: number;
  readonly confidence: number;
  readonly claim?: string;
  readonly sensitive: boolean;
  readonly key?: string;
  readonly value?: string;
  readonly quote: string;
}

interface Doc {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly lines: readonly string[];
}

export function documents(corpus: string): Doc[] {
  const docs: Doc[] = [];
  for (const block of corpus.split(/^=== DOCUMENT /mu).slice(1)) {
    const id = block.slice(0, block.indexOf(" ")).trim();
    const title = block.match(/^title: (.*)$/mu)?.[1] ?? "";
    const date = block.match(/^date: (.*)$/mu)?.[1] ?? "";
    const body = block.slice(block.indexOf("---\n") + 4);
    docs.push({ id, title, date, lines: body.split("\n").filter((line) => line.trim() !== "") });
  }
  return docs;
}

const squash = (text: string): string => text.toLowerCase().replace(/\s+/gu, " ").trim();

/** The message a quote was taken from with the one before and after it, and its document's day. */
export function passageOf(quote: string, docs: readonly Doc[]): { readonly day: string; readonly text: string } | undefined {
  const wanted = squash(quote);
  for (const doc of docs) {
    const at = doc.lines.findIndex((line) => squash(line).includes(wanted));
    if (at >= 0) {
      return {
        day: doc.date,
        text: doc.lines
          .slice(Math.max(0, at - 1), at + 2)
          .map((line) => line.replace(/^\[msg_\d+\]\s*/u, ""))
          .join("\n"),
      };
    }
  }
  return undefined;
}

export interface Bench {
  readonly notes: Note[];
  readonly passages: Map<number, string>;
  /** What reading and filing cost, in USD. */
  readonly costUsd: number;
  readonly filed: number;
}

/** A kept fact as the import files it: said by the person, dated by its document, with the words it rests on. */
function noteOf(fact: Fact, at: number, day: string | undefined): Note {
  return {
    id: fact.id,
    version: 1,
    at,
    by: "import",
    text: fact.text,
    ...(fact.about.length === 0 ? {} : { about: fact.about as Note["about"] }),
    ...(fact.key === undefined || fact.value === undefined ? {} : { key: fact.key, value: fact.value }),
    ...(fact.sensitive ? { sensitive: true as const } : {}),
    importance: fact.importance,
    confidence: fact.confidence,
    ...(fact.claim === undefined ? {} : { claim: fact.claim as Note["claim"] }),
    ...(day === undefined ? {} : { day }),
    seen: 1,
    lastSeen: at,
    said: true,
    sources: [{ source: "import-1", quote: fact.quote }] as Note["sources"],
  } as Note;
}

/** The bench: facts read from the corpus (or from `factsPath` when it exists, and saved there when it is given and does not), filed and dated. */
export async function loadBench(extract: ChatModel, options: { readonly factsPath?: string; readonly file: boolean }): Promise<Bench> {
  const corpus = readFileSync(join(HERE, "..", "ingest-eval", "seed-bench", "corpus.txt"), "utf8");
  let costUsd = 0;
  let facts: Fact[];
  if (options.factsPath !== undefined && existsSync(options.factsPath)) {
    facts = (JSON.parse(readFileSync(options.factsPath, "utf8")) as { facts: Fact[] }).facts;
  } else {
    const report = await readBody(corpus, extract, { personName: PERSON });
    costUsd += report.costUsd;
    facts = report.facts.map((fact) => ({ ...fact }) as unknown as Fact);
    if (options.factsPath !== undefined) {
      writeFileSync(options.factsPath, JSON.stringify({ facts }, null, 1));
    }
  }
  const docs = documents(corpus);
  const found = facts.map((fact) => passageOf(fact.quote, docs));
  const passages = new Map<number, string>();
  facts.forEach((fact, at) => {
    const passage = found[at];
    if (passage !== undefined) {
      passages.set(fact.id, passage.text);
    }
  });
  let notes = facts.map((fact, at) => noteOf(fact, NOW - (facts.length - at) * 60_000, found[at]?.day));
  let filed = 0;
  if (options.file) {
    const result = await refile(notes, extract, PERSON);
    notes = result.notes;
    costUsd += result.cost;
    filed = result.filed;
  }
  return { notes, passages, costUsd, filed };
}

/**
 * The pages each writer is asked for from the same notes: the old election with the old caps, and the second writer's. The owner's page carries the
 * starter note that says whose Sylo she uses, as the seed writes it and the host hands it to the writer (`roleNote`): her lead's first sentence cites it.
 */
export function elect(bench: Bench, writer: 1 | 2): readonly (ElectedPage & { readonly roleNote?: number })[] {
  const elected = electPages(bench.notes, [], [], NAMES, [], writer === 2 ? { weighed: true, writer: 2 } : { weighed: true }).elected.map(withRoleNote);
  // the second writer reads the words around each page's facts, handed to the page that is about to be written as the host hands them
  return writer === 2 ? elected.map((page) => ({ ...withPassages(page, { leaveOut: [] }, bench.passages), ...roleOf(page) })) : elected;
}

const roleOf = (page: { readonly roleNote?: number }): { readonly roleNote?: number } => (page.roleNote === undefined ? {} : { roleNote: page.roleNote });

function withRoleNote(page: ElectedPage): ElectedPage & { readonly roleNote?: number } {
  if (page.subject !== "you") {
    return page;
  }
  const id = Math.max(0, ...page.notes.map((note) => note.id)) + 1;
  return { ...page, notes: [...page.notes, { id, version: 1, text: `${PERSON} is the main user of ${SYLO}.` }], roleNote: id };
}
