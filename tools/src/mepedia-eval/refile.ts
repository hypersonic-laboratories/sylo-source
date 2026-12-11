// A stand-in for the filing pass, which the filing slice lands as `page-refile` and then replaces this with. Once an import settles, the facts that
// landed on the person's page alone are read in batches against the subjects the notes name, so "Noor's company" files on Kestrel Instruments too, and a
// specific thing several facts are about becomes a subject of its own. One call per 90 facts. Answers the notes with the subjects added.
import type { Note } from "@sylo/loop/store";
import type { ChatModel } from "../ingest-eval/model.ts";

const KINDS: ReadonlySet<string> = new Set(["org", "project", "place", "event", "decision", "person", "work", "concept"]);

const INSTRUCTION = `You file facts in a private encyclopedia about the life of {{PERSON}}. The user message holds <subjects>, the articles the encyclopedia has or may have (name, kind, and two facts that say what each is), and <facts>, facts so far filed only on {{PERSON}}'s own page, each with a ref.

1. For each fact that is substantially about one or more of the subjects, even where it names it by a description or a pronoun ("{{PERSON}}'s company", "the rig", "their co-founder", "the product"), file it there: give the ref and the subject names exactly as <subjects> writes them. Only where the fact really is about that subject; a fact only about {{PERSON}}'s own habits, tastes or views is filed nowhere.
2. Propose a new subject only for a specific, named thing (an organisation, product, project, place, event or decision) that at least three of the facts are about and that would make a real encyclopedia article. Never a theme ("work habits", "tools", "views on hiring"), never {{PERSON}}.
Answer with one JSON object and nothing else: {"filed":[{"ref":"n12","subjects":["Kestrel Instruments"]}],"new":[{"name":"...","kind":"org|project|place|event|decision|person|work|concept","refs":["n3","n9","n14"]}]}`;

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a stand-in for the filing lane's refile, kept as the prototype wrote it until that lands
export async function refile(
  notes: readonly Note[],
  call: ChatModel,
  Person: string,
): Promise<{ notes: Note[]; cost: number; filed: number; created: string[] }> {
  const subjects = new Map<string, { name: string; kind: string; facts: string[] }>();
  for (const note of notes) {
    for (const s of note.about ?? []) {
      const entry = subjects.get(s.name) ?? { name: s.name, kind: s.kind, facts: [] };
      if (entry.facts.length < 2) {
        entry.facts.push(note.text);
      }
      subjects.set(s.name, entry);
    }
  }
  const lonely = notes.filter((note) => (note.about ?? []).length === 0 && note.sensitive !== true);
  const extra = new Map<number, { name: string; kind: string }[]>();
  let cost = 0;
  const created: string[] = [];
  const fence = (value: unknown) => JSON.stringify(value).replace(/[<>&]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const batches: Note[][] = [];
  for (let at = 0; at < lonely.length; at += 90) {
    batches.push(lonely.slice(at, at + 90));
  }
  const answers = await Promise.all(
    batches.map((batch) =>
      call({
        system: INSTRUCTION.replaceAll("{{PERSON}}", Person),
        user: `<subjects>\n${fence([...subjects.values()])}\n</subjects>\n<facts>\n${fence(batch.map((n) => ({ ref: `n${n.id}`, text: n.text })))}\n</facts>`,
        maxTokens: 6000,
      }),
    ),
  );
  const proposals = new Map<string, { kind: string; refs: Set<string> }>();
  for (const answer of answers) {
    cost += answer.costUsd;
    if (answer.text === undefined) {
      continue;
    }
    const body = answer.text.slice(answer.text.indexOf("{"), answer.text.lastIndexOf("}") + 1);
    const read = JSON.parse(body) as { filed?: { ref: string; subjects: string[] }[]; new?: { name: string; kind: string; refs: string[] }[] };
    for (const each of read.filed ?? []) {
      const id = Number(each.ref.replace(/^n/u, ""));
      const listed = Array.isArray(each.subjects) ? each.subjects : [each.subjects ?? []].flat();
      const known = listed.flatMap((name: string) => {
        const s = subjects.get(name);
        return s === undefined ? [] : [{ name: s.name, kind: s.kind }];
      });
      if (known.length > 0) {
        extra.set(id, [...(extra.get(id) ?? []), ...known]);
      }
    }
    for (const each of read.new ?? []) {
      // a kind the model made up (not one it was offered) is no page
      if (!KINDS.has(each.kind)) {
        continue;
      }
      const entry = proposals.get(each.name) ?? { kind: each.kind, refs: new Set<string>() };
      for (const ref of Array.isArray(each.refs) ? each.refs : []) {
        entry.refs.add(ref);
      }
      proposals.set(each.name, entry);
    }
  }
  for (const [name, { kind, refs }] of proposals) {
    const lower = name.toLowerCase();
    const existing = [...subjects.values()].find((s) => lower.includes(s.name.toLowerCase()) || s.name.toLowerCase().includes(lower));
    if (existing !== undefined) {
      // a "new" subject that is an existing one by another name files on the existing one
      for (const ref of refs) {
        const id = Number(ref.replace(/^n/u, ""));
        extra.set(id, [...(extra.get(id) ?? []), { name: existing.name, kind: existing.kind }]);
      }
      continue;
    }
    if (refs.size < 3 || lower === Person.toLowerCase()) {
      continue;
    }
    created.push(`${name} [${kind}] ${refs.size}`);
    for (const ref of refs) {
      const id = Number(ref.replace(/^n/u, ""));
      extra.set(id, [...(extra.get(id) ?? []), { name, kind }]);
    }
  }
  const out = notes.map((note) => {
    const more = extra.get(note.id);
    // filed on a subject now, and on the person's page still: the redesign's election keeps a fact that names the person there
    return more === undefined ? note : ({ ...note, about: [...(note.about ?? []), ...more], text: note.text } as Note);
  });
  return { notes: out, cost, filed: extra.size, created };
}
