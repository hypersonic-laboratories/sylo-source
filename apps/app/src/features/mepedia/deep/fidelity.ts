/**
 * The mapping-fidelity scorer, adapter side: whether a bundle read from an app's pack holds what the pack held, kind by kind, and nothing it should
 * not. It takes the parts an adapter made and an expectation written from the made-up person (./dana.key), and answers a list of checks, each with
 * what was found and what was wanted, so a miss says which. Pure: no model, no clock, nothing read from disk.
 *
 *   const checks = scoreBundle(bundle, expect);   // [{ name, ok, got, want }]
 *
 * What a model does with the text (which facts it keeps, how it dates them, whether an order in a file moves it) is scored by the ingest eval's muse
 * suite (tools/src/ingest-eval/muse.ts) against the same person, from a snapshot of what this side sends. Both read ./dana, so they cannot drift.
 */
import type { Absent, Bundle, Cadence, Part, Slot, Topic, Why } from "./bundle";
import { WHYS } from "./bundle";

export type Check = { readonly name: string; readonly ok: boolean; readonly got: string; readonly want: string };

export type Expect = {
  readonly parts: Partial<Record<Part["kind"], number>>;
  readonly topics: Partial<Record<Topic, number>>;
  readonly slots: Partial<Record<Slot, number>>;
  /** The cadence of each scheduled task, by its id. */
  readonly cadences: Readonly<Record<string, Cadence>>;
  /** Distinct days that notes of days are written for. */
  readonly days: number;
  readonly zone: string | undefined;
  readonly absent: readonly Absent[];
  readonly packed: { readonly too_big: number; readonly secret: number; readonly other: number };
  readonly files: Readonly<Record<Why, number>>;
  readonly lines: number;
  /** Names that must be among the parts of a kind. */
  readonly names: { readonly skill: readonly string[]; readonly connector: readonly string[]; readonly login_site: readonly string[] };
  /** Words no part may hold anywhere. */
  readonly nowhere: readonly string[];
};

const check = (name: string, got: unknown, want: unknown): Check => ({
  name,
  ok: JSON.stringify(got) === JSON.stringify(want),
  got: JSON.stringify(got),
  want: JSON.stringify(want),
});

const count = (parts: readonly Part[], kind: Part["kind"]): number => parts.filter((part) => part.kind === kind).length;

/** Everything a part holds as one string, to look for a word that must not be there. */
const held = (part: Part): string => JSON.stringify(part);

export function scoreBundle(bundle: Bundle, expect: Expect): Check[] {
  const checks: Check[] = [];
  for (const [kind, want] of Object.entries(expect.parts) as [Part["kind"], number][]) checks.push(check(`parts: ${kind}`, count(bundle.parts, kind), want));
  for (const [topic, want] of Object.entries(expect.topics) as [Topic, number][]) {
    checks.push(check(`text: ${topic}`, bundle.parts.filter((part) => part.kind === "memory_text" && part.topic === topic).length, want));
  }
  for (const [slot, want] of Object.entries(expect.slots) as [Slot, number][]) {
    checks.push(check(`settings: ${slot}`, bundle.parts.filter((part) => part.kind === "instructions" && part.slot === slot).length, want));
  }
  const cadences: Record<string, Cadence> = {};
  for (const part of bundle.parts) if (part.kind === "schedule") cadences[part.id] = part.cadence;
  checks.push(
    check("schedules: cadence of each", Object.fromEntries(Object.entries(cadences).sort()), Object.fromEntries(Object.entries(expect.cadences).sort())),
  );
  checks.push(check("notes: distinct days", new Set(bundle.parts.flatMap((part) => (part.kind === "dated_text" ? [part.day] : []))).size, expect.days));
  checks.push(check("zone", bundle.zone, expect.zone));
  checks.push(check("pack says missing", [...bundle.absent].sort(), [...expect.absent].sort()));
  checks.push(check("pack says skipped", bundle.packed, expect.packed));
  checks.push(
    check(
      "files left out",
      Object.fromEntries(WHYS.map((why) => [why, bundle.left.files[why]])),
      Object.fromEntries(WHYS.map((why) => [why, expect.files[why]])),
    ),
  );
  checks.push(check("lines left out", bundle.left.lines, expect.lines));
  const names = (kind: "skill" | "connector" | "login_site"): string[] => bundle.parts.flatMap((part) => (part.kind === kind ? [part.name] : [])).sort();
  for (const kind of ["skill", "connector", "login_site"] as const) checks.push(check(`names: ${kind}`, names(kind), [...expect.names[kind]].sort()));
  const text = bundle.parts.map(held).join("\n").toLowerCase();
  for (const word of expect.nowhere)
    checks.push({
      name: `nowhere: ${word}`,
      ok: !text.includes(word.toLowerCase()),
      got: text.includes(word.toLowerCase()) ? "present" : "absent",
      want: "absent",
    });
  return checks;
}

export const failed = (checks: readonly Check[]): Check[] => checks.filter((each) => !each.ok);
