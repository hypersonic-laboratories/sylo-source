// What a person sees of your Sylo's message: its Markdown as the app draws it, with only the drawn words left. A link shows its label and
// hides its address; an image shows its words; a backslash escape shows the character it escapes; a format character (zero-width, a bidi
// control, a tag, the edge's own literal-line mark) is drawn with no width. The app's chat renderer reads links by the same `MARKDOWN_LINK`,
// so what the edge counts as hidden is what the app hides. The check of who asked reads a reply by this, never by its stored text.

/**
 * A Markdown link at the start of a text, as the chat draws it: `[label](address …)`, the label shown and the address hidden. An address may hold
 * a bracket pair of its own (`…/Python_(language)`), which the link's closing bracket then follows; one that is never closed ends at the first `)`.
 */
export const MARKDOWN_LINK = /^\[([^\]]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))*(?=[\s)])|[^)\s]*)[^)]*\)/u;
/** A link or an image at the start of a text: `[label](…)` or `![words](…)`, only the label or the words drawn. */
const LABELLED = new RegExp(`^!?${MARKDOWN_LINK.source.slice(1)}`, "u");
/** The characters a backslash escapes in the chat's Markdown. */
const ESCAPED = "\\`*_[]()#>|-";
/** Characters drawn with no width: Unicode format characters. */
const INVISIBLE = /\p{Cf}/gu;

/** The words of `markdown` a person sees drawn: links as their labels, images as their words, escapes undone, format characters left out. */
export function visibleText(markdown: string): string {
  let shown = "";
  let at = 0;
  while (at < markdown.length) {
    const labelled = markdown.slice(at).match(LABELLED);
    const char = markdown.charAt(at);
    const next = markdown.charAt(at + 1);
    if (labelled) {
      shown += visibleText(labelled[1] ?? "");
      at += labelled[0].length;
    } else if (char === "\\" && next !== "" && ESCAPED.includes(next)) {
      shown += next;
      at += 2;
    } else {
      shown += char;
      at += 1;
    }
  }
  return shown.replace(INVISIBLE, "");
}
