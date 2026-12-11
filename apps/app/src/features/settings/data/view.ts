/**
 * What Data controls shows of what your Sylo keeps about you, worked out from Mepedia's source: which rows there are, where each leads,
 * and every word. Plain functions, so every row and every sentence can be read here and checked without a screen.
 *
 *   const view = dataView(source.mepedia, { name, cut });
 *   view.memory     // Memory settings · Import memory: each opens its page in Mepedia, and Settings goes
 *   dataHint(cut)   // what Settings' own row for this page says it holds
 *
 * ONE PLACE. What your Sylo keeps, the facts' export and Forget everything live on one page, Memory in Mepedia
 * (features/mepedia/MemoryScreen), and this page has one row that opens it. Nothing of it is drawn twice: the export and the way to
 * forgetting used to stand here as well, under words of their own.
 *
 * WHICH ROWS. A row is there only where the page it opens is drawn: asked of Mepedia's own rule for its routes (`leadsBackToList`, the
 * one the tab's layout redirects by), never worked out again here. So no row leads to a redirect. A page that is drawn says for itself
 * when it can do nothing just now (not connected, your Sylo sealed, an older Sylo): the row stays and leads to that sentence, the same
 * for every row, so the page keeps its shape whatever the connection does. A build without the Mepedia tab has none of these rows.
 *
 * WHAT THESE WORDS MAY SAY, and no more: that the facts are what your Sylo keeps about you and live in Mepedia, and what each page
 * holds. What an export is, and what forgetting does, is said by the pages that do them (features/mepedia/memory-view, the page that forgets).
 */

import { t } from "@lingui/core/macro";
import { hasMemory, MEMORY_HREF, memoryTitle } from "../../mepedia/memory-view";
import { leadsBackToList, type MepediaSource } from "../../mepedia/noted/source";

/** What this build has of Mepedia, as its release cut says (the page hands it over: release.ts). */
export type DataCut = {
  /** The rows over Mepedia at all: Settings' own switch for them, in a build that has the Mepedia tab. */
  notes: boolean;
  /** What Sylo keeps (the setting) has its part of Memory in this build. */
  keeping: boolean;
};

/** The pages under Mepedia's tab a row here opens. */
export type MepediaPage = "memory" | "import";
export const MEPEDIA_HREF = { memory: MEMORY_HREF, import: "/mepedia/import" } as const;
/** The import in progress, which the Import row opens while one goes. */
export const IMPORTING_PAGE = "/mepedia/importing" as const;
/** What the Import row says to a screen reader while an import goes: it opens that import's view. */
export const IMPORTING_HINT = () => t`Closes Settings and opens the import in progress in Mepedia`;

/** A row that closes Settings and opens a page in Mepedia. */
export type LeavingRow = {
  page: MepediaPage;
  href: (typeof MEPEDIA_HREF)[MepediaPage] | typeof IMPORTING_PAGE;
  title: string;
  line?: string;
  /** What pressing it does, for a screen reader: it says that Settings goes. */
  hint: string;
};

export type DataRowsView = {
  /** Memory: the way to the one page that holds what your Sylo keeps, and to Mepedia's Import. Absent with no row to show. */
  memory?: { title: string; note: string; rows: LeavingRow[] };
};

/**
 * Whether Mepedia's page `page` is drawn for `source`: asked of the tab's own rule, with the segments its layout reads for that page.
 * Where the rule says the route leads back to the list, the page isn't drawn, and no row opens it.
 */
export function opens(source: MepediaSource, page: MepediaPage): boolean {
  return !leadsBackToList(["(app)", "mepedia", page], source);
}

export type DataViewOptions = { name: string; cut: DataCut };

export function dataView(source: MepediaSource | undefined, { name, cut }: DataViewOptions): DataRowsView {
  if (source === undefined || !cut.notes) return {};
  const rows: LeavingRow[] = [];
  // Memory's own rule (the one its button and its route go by): a build without the setting's part has the page only for what else it holds
  if (hasMemory(source, cut.keeping)) {
    rows.push({
      page: "memory",
      href: MEPEDIA_HREF.memory,
      title: t`Memory settings`,
      line: t`What ${name} keeps, and exporting or forgetting your facts`,
      hint: t`Closes Settings and opens Memory in Mepedia`,
    });
  }
  if (opens(source, "import")) {
    rows.push({
      page: "import",
      href: MEPEDIA_HREF.import,
      title: t`Import memory`,
      line: t`From ChatGPT and others, into Mepedia`,
      hint: t`Closes Settings and opens Mepedia’s import`,
    });
  }
  return rows.length === 0 ? {} : { memory: { title: memoryTitle(), note: t`Your facts live in Mepedia, so these open there.`, rows } };
}

/** What Settings' own row for Data controls says the page holds, for a screen reader. */
export function dataHint(cut: DataCut, name: string): string {
  return cut.notes ? t`The facts ${name} keeps about you, and deleting your account` : t`Delete your account and chats`;
}
