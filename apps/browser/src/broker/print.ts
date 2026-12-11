// A page that asks to print (the browser-box spec, rule 137, change `printed-and-downloaded-pdfs`). The box's Chrome prints nothing (its policy
// turns printing off, so `window.print()` returns at once), and the box makes the PDF of the page in its place, kept as a download of the tab's window.
//
// How a call is noticed, by structure alone: the page's `window.print` is replaced, in the page's own world of each document of the tab and of its
// origin's frames, by one that dispatches an event of a name drawn once per broker on the top document. A world of the box's own listens for it from the
// document's start and counts. The box reads and clears that count after each acting op has settled. A binding would tell the box at once, but it needs
// the runtime domain enabled, which pages can notice and the box never does (rule 39).

/** The world the count is kept in, one per document, whatever made it. */
export const PRINT_WORLD = "sylo-print";

/** The page's side: `window.print` replaced by one that tells the top document, as the top's own call or a frame's; one of another origin can't. */
export function printScript(event: string): string {
  return `(function () {
  var name = ${JSON.stringify(event)};
  var own = window.print;
  if (typeof own !== "function") { return; }
  window.print = new Proxy(own, { apply: function () {
    try { window.top.document.dispatchEvent(new CustomEvent(name, { detail: window === window.top ? "top" : "frame" })); } catch (error) {}
  } });
})()`;
}

/** The box's side, in its own world of the top document: counts the calls of the top's own document and of its frames apart. */
export function countScript(event: string): string {
  return `(function () {
  if (globalThis.__syloPrints !== undefined) { return; }
  var prints = { top: 0, frame: 0 };
  globalThis.__syloPrints = prints;
  document.addEventListener(${JSON.stringify(event)}, function (event) {
    if (event.detail === "top") { prints.top += 1; } else { prints.frame += 1; }
  }, true);
})()`;
}

/** Run in the print world: what was asked since the last read, and the count cleared. */
export const READ_EXPRESSION = `(function () {
  var prints = globalThis.__syloPrints;
  if (prints === undefined) { return "none"; }
  var asked = prints.top > 0 ? "top" : prints.frame > 0 ? "frame" : "none";
  prints.top = 0;
  prints.frame = 0;
  return asked;
})()`;

/** What a read answers: the top-level document asked, only a frame did, or nobody. */
export type PrintAsked = "top" | "frame" | "none";

export function printAskedOf(value: unknown): PrintAsked {
  return value === "top" || value === "frame" ? value : "none";
}

/** What came of a call of the top document's print: a PDF kept as the download named, none for a secret, or none for a failure. */
export type Printed = { readonly kept: string } | "secret" | "held" | "failed";

/** What the line says of a print the box makes no PDF of because of what the page holds: what a look would cover, or a secret field or a wait on the tab. */
const PRINTED_SECRET =
  "The page asked to print, and the browser made no PDF of it: the page holds a filled field, a password, card or code field, or a card number, code or token, or a sign-in or payment waits on it.";

/** The action line's sentence for what came of a page's print (rule 137). */
export function printLine(asked: Exclude<PrintAsked, "none">, printed?: Printed): string {
  if (asked === "frame") {
    return "A frame of the page asked to print, and the browser made no PDF: it makes one of a tab's whole page only.";
  }
  if (printed === "secret") {
    return PRINTED_SECRET;
  }
  if (printed === "held") {
    return "The page asked to print, and the browser made no PDF of it: the person holds its window.";
  }
  if (printed === undefined || printed === "failed") {
    return "The page asked to print, and the browser couldn't make a PDF of it.";
  }
  return `The page asked to print, and the browser saved the page as a PDF, ${printed.kept}, in place of printing it.`;
}

/** The longest title a PDF's file name takes, so `.pdf` survives a record's cut to 120 code points (rule 138). */
const MAX_TITLE = 100;

/** The file name of a page's PDF: the tab's title, or `page` for none, and `.pdf`. */
export function printedName(title: string): string {
  const cut = [...title.trim()].slice(0, MAX_TITLE).join("").trim();
  return `${cut === "" ? "page" : cut}.pdf`;
}
