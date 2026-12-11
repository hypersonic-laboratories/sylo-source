// The catalogue of Composio toolkits (docs/specs/connectors/v1.md, rule 132): one short row each, recorded by hand by
// scripts/record-composio-catalogue.mjs and never fetched at run time. The edge, the gateway and the apps read this one copy.
import { RECORDED } from "./catalogue-rows.ts";

/** How a person signs in to a toolkit through Composio: `m` its own OAuth app, `d` an MCP server's open registration, `k` a pasted key, `o` an app of ours. */
export type CatalogueAccessCode = "m" | "d" | "k" | "o";

/** A row as recorded: `[slug, name, host, group, access, version]`. */
export interface CatalogueRow {
  readonly slug: string;
  readonly name: string;
  readonly host: string;
  readonly group: string;
  readonly access: CatalogueAccessCode;
  /** The toolkit's version when recorded, in the form of rule 43. */
  readonly version: string;
}

const ACCESS_CODES: ReadonlySet<string> = new Set(["m", "d", "k", "o"]);

function parse(recorded: readonly (readonly string[])[]): readonly CatalogueRow[] {
  return Object.freeze(
    recorded.flatMap((row) => {
      const [slug, name, host, group, access, version] = row;
      if (slug === undefined || name === undefined || host === undefined || group === undefined || access === undefined || version === undefined) {
        return [];
      }
      return ACCESS_CODES.has(access) ? [Object.freeze({ slug, name, host, group, access: access as CatalogueAccessCode, version })] : [];
    }),
  );
}

/** Every row, in the order Composio lists them, which puts the well known first. */
export const CATALOGUE: readonly CatalogueRow[] = parse(RECORDED);

const BY_ID: ReadonlyMap<string, CatalogueRow> = new Map(CATALOGUE.map((row) => [catalogueId(row.slug), row]));

/** A row's connector id: its slug with `_` written `-` (rule 133). */
export function catalogueId(slug: string): string {
  return slug.replaceAll("_", "-");
}

/** The row whose connector id is `id`, if the catalogue has one. */
export function catalogueRow(id: string): CatalogueRow | undefined {
  return BY_ID.get(id);
}

const plain = (text: string): string => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** The rows a search keeps (every word of it in the name or slug), ones whose name starts with it first: for a command's lookup (rule 272). */
export function searchRows(query: string, rowsOf: readonly CatalogueRow[] = CATALOGUE): readonly CatalogueRow[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  const hay = (row: CatalogueRow): string => plain(`${row.name} ${row.slug}`.replaceAll("_", " "));
  const kept = rowsOf.filter((row) => words.every((word) => hay(row).includes(word)));
  const first = words[0] ?? "";
  return [...kept.filter((row) => hay(row).startsWith(first)), ...kept.filter((row) => !hay(row).startsWith(first))];
}

export const catalogueErrorCodes = ["invalid_catalogue"] as const;

/**
 * Checks a recorded catalogue (rule 132, operation `check_catalogue`): every row has a version in the form of rule 43, its connector id is 2 to 32 characters of a
 * connector id, is not a curated id (`curated`) or custom connectors' prefix `x-`, and no id repeats.
 */
export function checkCatalogue(
  recorded: readonly CatalogueRow[],
  curated: readonly string[],
): { readonly ok: true } | { readonly ok: false; readonly code: "invalid_catalogue" } {
  const seen = new Set<string>();
  for (const row of recorded) {
    const id = catalogueId(row.slug);
    if (
      !/^[0-9]{8}_[0-9]{2}$/.test(row.version) ||
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) ||
      id.length < 2 ||
      id.length > 32 ||
      id.startsWith("x-") ||
      curated.includes(id) ||
      seen.has(id)
    ) {
      return { ok: false, code: "invalid_catalogue" };
    }
    seen.add(id);
  }
  return { ok: true };
}
