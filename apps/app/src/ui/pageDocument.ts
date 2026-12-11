/**
 * What a web page needs before it is drawn inside the app. A page your Sylo wrote is outside content: it runs its own scripts and styles and
 * draws, and it reaches nothing past itself: no network, no navigation, nothing of the app's. Everything that makes that so is here, as pure
 * functions and strings (the frames are ./WebPageFrame.tsx and ./WebPageFrame.web.tsx; the web's host page is apps/app/public/page-frame.html).
 *
 *   PAGE_POLICY            // the content policy every page runs under
 *   pageChild(html)        // the page as its own frame holds it: a doctype at byte 0, then the page, never parsed by us
 *   PAGE_HOST              // the web's host page (served at /page-frame with PAGE_POLICY as a header, plus `sandbox`)
 *   pageHostDocument(html) // the native host: the same host with the page already in it, as one document
 *   pageDataUri(html)      // that document as a data: address (an opaque origin)
 *
 * The shape is the same everywhere: a host document of ours, under PAGE_POLICY, holds the page in a child frame (`sandbox="allow-scripts"`,
 * `srcdoc`). The policy is set on the host, outside the page (a header on the web, a meta tag at byte 0 of our own document on iOS and
 * Android), and the child inherits it, so nothing the page writes can come before it or loosen it.
 *
 * - No network: no directive allows a host, only `data:` and `blob:`. The page inlines its CSS, scripts, SVG and pictures.
 * - No navigation: `frame-src 'none'` on the host refuses every load of the child frame after its first, so a link, `location.href =`, a
 *   meta refresh or a form leaves nothing; the child's sandbox has no `allow-top-navigation`, `allow-popups` or `allow-forms`.
 * - Nothing of the app's: the child has an opaque origin of its own (no `allow-same-origin`), so no storage, cookies or window of the app's
 *   or the host's.
 */

/** The policy of a page and of the host that holds it. No source names a host: a page loads nothing from the network. */
export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'unsafe-inline' data: blob:",
  "img-src data: blob:",
  "font-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

/** What only a header can say (the web host's response): the host is sandboxed itself, and only the app may frame it. */
export const PAGE_HOST_HEADER_POLICY = `sandbox allow-scripts; ${PAGE_POLICY}; frame-ancestors 'self'`;

/** The sandbox of the child frame that holds the page: its scripts run, and that is all. */
export const PAGE_SANDBOX = "allow-scripts";

/** The policy of a page that runs no script (a file someone stored, a preview): the page's own, with script-src closed. */
export const PAGE_POLICY_NO_SCRIPT = PAGE_POLICY.replace(/script-src [^;]*/u, "script-src 'none'");

/** The start of every page as its frame holds it: standards mode, and no DNS prefetching of names the page mentions. */
const CHILD_HEAD = '<!doctype html><meta http-equiv="x-dns-prefetch-control" content="off">';

/**
 * The page as its child frame holds it. Ours comes first and the page follows byte for byte: we never read it to decide where ours goes. A page that
 * runs no script (`scripts` false) begins with its own policy, `script-src 'none'` and nothing from the network, and its frame has every sandbox flag on.
 */
export function pageChild(html: string, scripts = true): string {
  const head = scripts ? CHILD_HEAD : `${CHILD_HEAD}<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY_NO_SCRIPT}">`;
  return `${head}${html.charCodeAt(0) === 0xfeff ? html.slice(1) : html}`;
}

const HOST_HEAD = [
  "<!doctype html>",
  '<html lang="en"><head><meta charset="utf-8">',
  `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`,
  '<meta http-equiv="x-dns-prefetch-control" content="off">',
  '<meta name="referrer" content="no-referrer">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>",
  "</head><body>",
].join("");

/**
 * The web's host page, byte for byte what apps/app/public/page-frame.html holds (a test keeps them the same). It takes one message from the
 * app that framed it, `{ page, title }`, and draws the page in its child frame; anything else, or a second message, is ignored.
 */
export const PAGE_HOST = `${HOST_HEAD}<script>
addEventListener("message", function take(event) {
  var data = event.data;
  if (event.source !== parent || parent === window || !data || typeof data.page !== "string") {
    return;
  }
  removeEventListener("message", take);
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "${PAGE_SANDBOX}");
  frame.setAttribute("title", typeof data.title === "string" ? data.title : "");
  frame.srcdoc = data.page;
  document.body.appendChild(frame);
});
</script></body></html>
`;

const escapeAttribute = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * The native host: the same host with the page already in its child frame, so it needs no script and no bridge to be handed the page. With `scripts`
 * false the child's sandbox is empty (no script, no popups, no forms, an opaque origin) and the page begins under `script-src 'none'`.
 */
export function pageHostDocument(html: string, title: string, scripts = true): string {
  const sandbox = scripts ? PAGE_SANDBOX : "";
  return `${HOST_HEAD}<iframe sandbox="${sandbox}" title="${escapeAttribute(title)}" srcdoc="${escapeAttribute(pageChild(html, scripts))}"></iframe></body></html>`;
}

/** The most HTML a frame is handed: a data: address past about 2 MB is refused by the browser engines, and base64 is a third larger. */
export const PAGE_MAX_BYTES = 1_400_000;

export function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

export const tooLarge = (html: string): boolean => html.length > PAGE_MAX_BYTES || utf8Length(html) > PAGE_MAX_BYTES;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard base64 of some bytes. */
export function base64(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out.push(ALPHABET[(n >> 18) & 63], ALPHABET[(n >> 12) & 63], b === undefined ? "=" : ALPHABET[(n >> 6) & 63], c === undefined ? "=" : ALPHABET[n & 63]);
  }
  return out.join("");
}

/** The native host document as a data: address (UTF-8, base64): a document of an opaque origin. */
export function pageDataUri(html: string, title: string, scripts = true): string {
  return `data:text/html;charset=utf-8;base64,${base64(new TextEncoder().encode(pageHostDocument(html, title, scripts)))}`;
}
