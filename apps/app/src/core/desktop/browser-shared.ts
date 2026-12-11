/** What the built-in browser's page side and its tests share, apart from the window (./browser.web.ts): the frame, a page as the window reads it, and the address bar's reading of what was typed. */

export interface Frame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface BrowserPage {
  readonly tab: number;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  /** The page's icon as an image's data address, sent once after it changes ("" for none); absent while it is as it was. */
  readonly icon?: string;
}

/**
 * What the person typed in the address bar, as an address: one with its scheme as it is, a name with a dot and no spaces as an https address, and anything else as a
 * search (DuckDuckGo: it keeps no history of the person's searches).
 */
export function addressOf(typed: string): string {
  const text = typed.trim();
  if (/^https?:\/\//i.test(text)) {
    return text;
  }
  if (!/\s/.test(text) && /^[^/]+\.[a-z]{2,}(?::\d+)?(\/.*)?$/i.test(text)) {
    return `https://${text}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
}
