/**
 * The built-in guide article as plain Markdown, for the read-only preview at the top of the Sylo guide source: each article under its title,
 * its sections under their headings, with the footnote marks and the page links the article carries for Mepedia taken out, since a preview has
 * neither a footnote list nor a page to open. Worked out from the guide's own data (`@sylo/mepedia/seed-guide`), so it says what the facts say.
 */
import { GUIDE_PAGES, type GuidePage } from "@sylo/mepedia/seed-guide";

/** One block of the preview: a title, a section's heading, or a paragraph. */
export type GuideBlock = { kind: "title" | "heading" | "para"; text: string };

/** An article's prose without its footnote marks (`[^n12]`) and with each page link (`[[concept/pod|pod]]`) as its words. */
export function plainProse(article: string): string {
  return article
    .replace(/\[\^[^\]]*\]/g, "")
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "$1")
    .replace(/\[\[([^\]]*)\]\]/g, (_, address: string) => address.split("/").at(-1) ?? address)
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ");
}

/** The guide's articles as Markdown: the product's own article. */
export function guideMarkdown(pages: readonly GuidePage[] = GUIDE_PAGES): string {
  const order = [...pages].sort((a, b) => Number(b.key === "sylo") - Number(a.key === "sylo"));
  return order
    .flatMap((page) => {
      // every note is cited by the article that says it; the marks are dropped below, so any number stands for them
      const article = page.article(Object.fromEntries(Object.keys(page.notes).map((key) => [key, 0])));
      return article === undefined ? [] : [`# ${page.subject.name}\n\n${plainProse(article)}`];
    })
    .join("\n\n");
}

/** Markdown as the preview draws it: `# ` a title, `## ` a heading, any other run of lines a paragraph. */
export function markdownBlocks(markdown: string): GuideBlock[] {
  const blocks: GuideBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) blocks.push({ kind: "para", text: para.join(" ") });
    para = [];
  };
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    const title = /^#\s+(.+)$/.exec(line);
    const heading = /^##+\s+(.+)$/.exec(line);
    if (line === "") flush();
    else if (heading?.[1] !== undefined) {
      flush();
      blocks.push({ kind: "heading", text: heading[1] });
    } else if (title?.[1] !== undefined) {
      flush();
      blocks.push({ kind: "title", text: title[1] });
    } else para.push(line);
  }
  flush();
  return blocks;
}
