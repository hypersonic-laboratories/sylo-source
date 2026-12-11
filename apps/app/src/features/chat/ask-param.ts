/**
 * A question HQ hands the person's own Sylo (`/chat?ask=…`): HQ opens Sylo's web app framed beside it, and the question goes in the main chat's composer
 * for the person to read and send themselves. Only while the app is framed: the page policy lets HQ alone frame it (frame-ancestors), so the words are the
 * ones the person typed in HQ. A link anywhere else opens the app unframed, and its words are dropped. Never sent from here; a phone build takes none.
 */

/** The most characters of a question put in the composer: a question, not a document. */
export const ASK_MOST = 2000;

/** Where the address is read: the platform, and whether the page is framed. */
export interface AskWhere {
  readonly platform: string;
  readonly framed: boolean;
}

/**
 * The words `?ask=` puts in the composer, or undefined: none given, only blank, not the web, or a page that is not framed. One line (its breaks and runs
 * of space read as one space), cut to `ASK_MOST` characters, its first value only.
 */
export function askFromAddress(raw: string | readonly string[] | undefined, where: AskWhere): string | undefined {
  if (where.platform !== "web" || !where.framed) return undefined;
  const first = typeof raw === "string" ? raw : raw?.[0];
  const text = first?.replace(/\s+/gu, " ").trim();
  if (text === undefined || text === "") return undefined;
  return Array.from(text).slice(0, ASK_MOST).join("");
}

/** Whether this page is shown inside another's frame (only HQ may frame it); false where there is no window or the browser won't say. */
export function framedPage(view: { readonly self: unknown; readonly top: unknown } | undefined = globalThis.window): boolean {
  if (view === undefined) return false;
  try {
    return view.self !== view.top;
  } catch {
    // Browsers let any page read `top`; one that refuses is not trusted to be framed by HQ, so the question is dropped.
    return false;
  }
}
