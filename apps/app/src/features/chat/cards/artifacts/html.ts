/**
 * A web page's plain words, for a card, a thumbnail and a screen reader: its title and its visible text, with the tags, scripts and styles gone.
 * A document whose format is `html` has HTML source for its excerpt (client protocol rule 985), cut at a block boundary; the app never shows that
 * source on a card.
 *
 *   htmlWords(excerpt)               // { title, text }: the <title> (or "") and the page's visible words, one line
 *   htmlPreview(excerpt, docTitle)   // { heading, text } for a card: text without a repeat of the heading it begins with
 *
 * - An excerpt may end inside a tag, a script or a style: all of that is dropped, never shown as words.
 * - Entities (`&amp;`, `&#8212;`) become their characters after the tags are gone, so `&lt;b&gt;` stays the words "<b>".
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "…",
  copy: "©",
};

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export function htmlWords(html: string): { title: string; text: string } {
  let s = html;
  // a cut in the middle of a tag: its start is not a word
  const open = s.lastIndexOf("<");
  if (open >= 0 && s.indexOf(">", open) < 0) s = s.slice(0, open);
  s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  // what is never read: scripts, styles and the like, to their end (or to the cut, when the excerpt ends inside one)
  s = s.replace(/<(script|style|template|svg|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const title = /<title\b[^>]*>([\s\S]*?)(?:<\/title\s*>|$)/i.exec(s)?.[1] ?? "";
  s = s.replace(/<title\b[\s\S]*?(?:<\/title\s*>|$)/gi, " ").replace(/<head\b[\s\S]*?(?:<\/head\s*>|$)/gi, " ");
  s = s.replace(/<!doctype[^>]*>/gi, " ").replace(/<\/?[a-z][^>]*>/gi, " ");
  return { title: squash(decode(title.replace(/<[^>]*>/g, " "))), text: squash(decode(s)) };
}

export function htmlPreview(html: string, docTitle: string): { heading: string; text: string } {
  const { title, text } = htmlWords(html);
  const heading = title || docTitle.trim();
  const lead = (title || docTitle).trim().toLowerCase();
  const rest = lead && text.toLowerCase().startsWith(lead) ? text.slice(lead.length).replace(/^[\s.:,;\u2013\u2014-]+/, "") : text;
  return { heading, text: rest };
}
