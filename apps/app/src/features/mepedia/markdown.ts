/**
 * Mepedia as plain Markdown ("Yours to take": every page exports as text any notes app reads), laid
 * out like the page: the lead with numbered footnotes, the infobox as a table, every line, related
 * pages as [[wiki links]] (a folder of exported pages opens as a linked vault in Obsidian or Logseq)
 * and the sources as the footnotes themselves, with full dates (an export outlives "8:04 AM").
 *
 *   pageMarkdown(page, pages, now, shown)   // one page, as you see it
 *   allMarkdown(pages, now)                 // every page, you first
 *
 * What you see is what you share: a sensitive line goes out only if you showed it on the page
 * (`shown`); otherwise the export says how many it left out. The whole export never includes them.
 */

import { plural, t } from "@lingui/core/macro";

import type { PageEntry } from "./pages/source";
import { references } from "./refs";
import { YOU } from "./types";
import { fullDate, kindWordOf, referenceWords } from "./words";

export function pageMarkdown(page: PageEntry, pages: readonly PageEntry[], now: number, shown: ReadonlySet<string> = new Set()): string {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const visible = (id: string) => {
    const f = page.lines.find((x) => x.id === id);
    return !!f && (!f.sensitive || shown.has(f.id));
  };
  const facts = page.lines.filter((f) => visible(f.id));
  const hidden = page.lines.length - facts.length;
  const { refs, numberOf } = references(page);
  const used = new Set<number>();
  const cite = (ids: string[]) =>
    [
      ...new Set(
        ids
          .filter(visible)
          .map(numberOf)
          .filter((n): n is number => !!n),
      ),
    ]
      .map((n) => {
        used.add(n);
        return `[^${n}]`;
      })
      .join("");
  // the lead, the page's name in bold on its first mention (as an encyclopedia opens)
  let bolded = false;
  const lead = (page.lead ?? [])
    .map((s) => {
      let text = s.text;
      if (!bolded && text.includes(page.name)) {
        text = text.replace(page.name, `**${page.name}**`);
        bolded = true;
      }
      return `${text}${cite(s.cites ?? [])}`;
    })
    .join(" ");

  const role = page.role === undefined ? "" : page.role;
  const lines = [`# ${page.name}`, "", page.id === YOU ? `*${role}*` : `*${role} · ${kindWordOf(page)}*`, "", lead, ""];
  const box = facts.filter((f) => f.box);
  if (box.length) lines.push("| | |", "|---|---|", ...box.map((f) => `| ${f.box!.label} | ${f.box!.value}${cite([f.id])} |`), "");
  lines.push(`## ${t`What I know`}`, "", ...facts.map((f) => `- ${f.text}${cite([f.id])}`));
  if (hidden) lines.push("", `*${plural(hidden, { one: "One sensitive line was left out.", other: "# sensitive lines were left out." })}*`);
  const links = page.links.filter((l) => byId.has(l.to));
  if (links.length) lines.push("", `## ${t`Related information`}`, "", ...links.map((l) => `- [[${byId.get(l.to)!.name}]]: ${l.label ?? ""}`));
  const sources = refs.filter((r) => used.has(r.n));
  if (sources.length) lines.push("", `## ${t`Sources`}`, "", ...sources.map((r) => `[^${r.n}]: ${referenceWords(r.source, now, true)}`));
  const stamped = fullDate(now);
  lines.push("", `*${t`From Mepedia, ${stamped}.`}*`, "");
  return lines.join("\n");
}

export function allMarkdown(pages: readonly PageEntry[], now: number): string {
  const you = pages.filter((p) => p.id === YOU);
  const rest = pages.filter((p) => p.id !== YOU).sort((a, b) => a.name.localeCompare(b.name));
  return [...you, ...rest].map((p) => pageMarkdown(p, pages, now)).join("\n---\n\n");
}

/** A file name for a page ("maya.md", "mepedia.md"). */
export function fileName(page?: Pick<PageEntry, "name">): string {
  const base = page
    ? page.name
        .toLowerCase()
        .replace(/[’']/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
    : "mepedia";
  return `${base || "page"}.md`;
}
