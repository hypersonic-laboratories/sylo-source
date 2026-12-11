import { INFOBOX_TEMPLATES, type InfoboxField, type TemplateKind } from "@sylo/mepedia/infobox";

/**
 * The info box of a page by the second writer: a fixed box for each kind of subject, as Wikipedia has one template for each type of subject. It
 * is the kind's template rows (`INFOBOX_TEMPLATES`, which the client draws, empty or not) and these rows a Wikipedia box of that type also
 * holds. The writer fills the keys the notes state and no others; the client draws the rows beyond the template under it. The person's own page
 * holds the whole of a person's box (who they are, what they do, who they work for, where they studied) and what a biography adds; their partner,
 * children, parents and siblings are template rows, so both writers are told them.
 */
const EXTRA_ROWS: Readonly<Partial<Record<TemplateKind, readonly InfoboxField[]>>> = {
  you: [
    { key: "born_in", label: "Born in", format: "page", hint: "where they were born" },
    { key: "nationality", label: "Nationality", format: "text", hint: "the country they are a citizen of" },
    { key: "education", label: "Education", format: "list", hint: "schools and universities they attended, with a degree or years if a note gives them" },
    { key: "ventures", label: "Ventures", format: "list", hint: "the companies and projects they started, by name" },
    {
      key: "family",
      label: "Family",
      format: "list",
      hint: "family beyond their partner, children, parents and siblings, each with the relation, as 'Sam (uncle)'",
    },
    { key: "interests", label: "Interests", format: "list", hint: "what they are into: hobbies, pursuits, causes" },
    { key: "known_for", label: "Known for", format: "list", hint: "what they are best known for" },
  ],
  person: [
    { key: "nationality", label: "Nationality", format: "text" },
    { key: "education", label: "Education", format: "list" },
    { key: "family", label: "Family", format: "list", hint: "their family, each with the relation" },
    { key: "known_for", label: "Known for", format: "list" },
  ],
  org: [
    { key: "industry", label: "Industry", format: "text" },
    { key: "founded", label: "Founded", format: "date" },
    { key: "founders", label: "Founders", format: "list" },
    { key: "products", label: "Products", format: "list" },
    { key: "employees", label: "Employees", format: "text", hint: "how many people work there, as a note gives it" },
  ],
  place: [
    { key: "country", label: "Country", format: "page" },
    { key: "region", label: "Region", format: "page" },
  ],
  interest: [
    { key: "field", label: "Field", format: "text" },
    { key: "origin", label: "Origin", format: "text" },
  ],
  concept: [
    { key: "field", label: "Field", format: "text" },
    { key: "origin", label: "Origin", format: "text" },
  ],
};

/**
 * What the writer is told a template's list of pages holds, where the template itself says only that it holds pages: the family rows, which a
 * box fills from the family facts (`page-family`) when the writer leaves them out.
 */
const TEMPLATE_HINTS: Readonly<Record<string, string>> = {
  children: "their children, by name, each as its page where <pages> has it",
  parents: "their mother and father, by name, each as its page where <pages> has it",
  siblings: "their brothers and sisters, by name, each as its page where <pages> has it",
};

/** One row of a fixed box: its key, how its value is written, and what the writer is told it holds. */
export interface BoxRow {
  readonly key: string;
  readonly label: string;
  readonly format: string;
  readonly hint?: string;
}

/** The rows, with their labels, formats and hints, of the fixed box for a kind of subject. */
export function boxOf(kind: TemplateKind): BoxRow[] {
  const template = (INFOBOX_TEMPLATES[kind] ?? INFOBOX_TEMPLATES.interest).map((field) => ({
    key: field.key,
    label: field.label,
    format: field.format as string,
    ...(field.hint === undefined && TEMPLATE_HINTS[field.key] === undefined ? {} : { hint: TEMPLATE_HINTS[field.key] ?? field.hint }),
  }));
  const have = new Set(template.map((row) => row.key));
  return [...template, ...(EXTRA_ROWS[kind] ?? []).filter((row) => !have.has(row.key))];
}
