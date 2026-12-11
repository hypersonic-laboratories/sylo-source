// Where a tab's page stands with its site (the browser-box spec, rule 32, change `page-standing-told`): the HTTP status its main document came with, and
// a check for people or a vendor's refusal found by the page's structure (the vendor's own frame by its origin, element or script), never by its words.
// Read in a world of the box's own, so the page's scripts can't answer for it; anything that can't be read is left out, never guessed.
import type { CheckKind, PageStanding, RefusalKind } from "@sylo/protocol/box/standing";
import { isStatus } from "@sylo/protocol/box/standing";
import type { CdpClient } from "./cdp.ts";

const STANDING_WORLD = "sylo-standing";
const TIMEOUT_MS = 2000;

/** A tab as the standing reads it: its own session, and its main frame, whose id is the tab's target. */
export interface StandingTab {
  readonly sessionId: string;
  readonly targetId: string;
}

/** A frame of the tab's page: its address, and the frame it is in, when that is in the tab's own process (where its owner element can be looked at). */
export interface PageFrame {
  readonly id: string;
  readonly url: string;
  readonly parent?: string;
}

/**
 * What the page script reads of the main document: its status, HUMAN's press-and-hold element, a vendor's challenge page by its script, a site's own picture
 * CAPTCHA, Imperva's block page, and the response fields a widget fills once it is passed.
 */
export interface DocumentFacts {
  readonly status?: unknown;
  readonly human?: unknown;
  readonly cloudflare?: unknown;
  readonly akamai?: unknown;
  readonly captcha?: unknown;
  readonly imperva?: unknown;
  readonly answered?: { readonly turnstile?: unknown; readonly recaptcha?: unknown; readonly hcaptcha?: unknown };
}

// Whether an element is drawn where a person could see it: some size, not pushed above or left of the page (where a widget's hidden picture waits), and
// not hidden by CSS on it or an ancestor.
const SHOWN = `function () {
  const box = this.getBoundingClientRect();
  const view = this.ownerDocument.defaultView;
  if (box.width < 2 || box.height < 2 || box.right + view.scrollX <= 0 || box.bottom + view.scrollY <= 0) return false;
  return typeof this.checkVisibility !== "function" || this.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}`;

// The main document's facts. A response field holds a token once its widget was passed; the vendors name these fields themselves. A site's own picture
// CAPTCHA is a form that posts its answer to `/errors/validateCaptcha` (Amazon's) or a picture it serves from a `/captcha/` path. Imperva's block page is
// an iframe of its `/_Incapsula_Resource` on the site itself; the script of that path it adds to ordinary pages is no block. A response with an empty body
// shows Chrome's own error page, whose status is Chrome's code on it (`HTTP ERROR 429`), read only at Chrome's own error address, which no page can take.
export const DOCUMENT_FACTS = `(() => {
  const shown = (${SHOWN});
  const nav = performance.getEntriesByType("navigation")[0];
  const answered = (name) => [...document.querySelectorAll('[name="' + name + '"]')].some((field) => typeof field.value === "string" && field.value !== "");
  const px = document.getElementById("px-captcha");
  const script = (part) => [...document.scripts].some((each) => each.src.includes(part));
  const pathOf = (address) => { try { return new URL(address, document.baseURI).pathname; } catch { return ""; } };
  const form = [...document.querySelectorAll("form")].some((each) => pathOf(each.getAttribute("action") || "") === "/errors/validateCaptcha");
  const picture = [...document.images].some((image) => pathOf(image.src).includes("/captcha/") && shown.call(image));
  const imperva = [...document.querySelectorAll("iframe")].some((frame) => pathOf(frame.src) === "/_Incapsula_Resource");
  const chromeError = document.URL.startsWith("chrome-error:") ? document.querySelector(".error-code") : null;
  const errorStatus = chromeError === null ? undefined : Number((chromeError.textContent.match(/\\b([1-5][0-9][0-9])\\b/) || [])[1]);
  return {
    status: nav !== undefined && nav.responseStatus > 0 ? nav.responseStatus : errorStatus,
    human: px !== null && shown.call(px),
    cloudflare: script("/cdn-cgi/challenge-platform/") && script("/orchestrate/"),
    akamai: script("/_sec/cp_challenge/"),
    captcha: form || picture,
    imperva,
    answered: { turnstile: answered("cf-turnstile-response"), recaptcha: answered("g-recaptcha-response"), hcaptcha: answered("h-captcha-response") },
  };
})()`;

/** The standing of the tab's page; empty when the box can read none of it. */
export async function pageStanding(cdp: CdpClient, tab: StandingTab): Promise<PageStanding> {
  const facts = await documentFacts(cdp, tab);
  const frames = await pageFrames(cdp, tab);
  const found = await vendorOf(cdp, tab, frames, facts);
  const status = facts?.status;
  return { ...(isStatus(status) ? { status } : {}), ...found };
}

async function documentFacts(cdp: CdpClient, tab: StandingTab): Promise<DocumentFacts | undefined> {
  const context = await worldOf(cdp, tab, tab.targetId);
  if (context === undefined) {
    return undefined;
  }
  const evaluated = await cdp
    .send<{ result?: { value?: unknown } }>(
      "Runtime.evaluate",
      { expression: DOCUMENT_FACTS, contextId: context, returnByValue: true },
      { sessionId: tab.sessionId, timeoutMs: TIMEOUT_MS },
    )
    .catch(() => undefined);
  const value = evaluated?.result?.value;
  return typeof value === "object" && value !== null ? (value as DocumentFacts) : undefined;
}

async function worldOf(cdp: CdpClient, tab: StandingTab, frameId: string): Promise<number | undefined> {
  const made = await cdp
    .send<{ executionContextId?: number }>(
      "Page.createIsolatedWorld",
      { frameId, worldName: STANDING_WORLD },
      { sessionId: tab.sessionId, timeoutMs: TIMEOUT_MS },
    )
    .catch(() => undefined);
  return made?.executionContextId;
}

interface FrameTree {
  readonly frame: { readonly id: string; readonly url?: string; readonly parentId?: string };
  readonly childFrames?: readonly FrameTree[];
}

/**
 * The frames of the tab's page: those in its own process, from its frame tree, and the cross-site ones Chrome runs in processes of their own, which every
 * check's frame is (its vendor's origin is never the site's), found by the frame each is in.
 */
export async function pageFrames(cdp: CdpClient, tab: StandingTab): Promise<PageFrame[]> {
  const frames: PageFrame[] = [];
  const tree = await cdp.send<{ frameTree?: FrameTree }>("Page.getFrameTree", {}, { sessionId: tab.sessionId, timeoutMs: TIMEOUT_MS }).catch(() => undefined);
  const walk = (node: FrameTree): void => {
    frames.push({ id: node.frame.id, url: node.frame.url ?? "", ...(node.frame.parentId === undefined ? {} : { parent: node.frame.parentId }) });
    for (const child of node.childFrames ?? []) {
      walk(child);
    }
  };
  if (tree?.frameTree !== undefined) {
    walk(tree.frameTree);
  }
  const known = new Set([tab.targetId, ...frames.map((frame) => frame.id)]);
  const local = new Set(known);
  const listed = await cdp.send<{ targetInfos?: readonly TargetInfo[] }>("Target.getTargets", {}, { timeoutMs: TIMEOUT_MS }).catch(() => undefined);
  const iframes = (listed?.targetInfos ?? []).filter((info) => info.type === "iframe" && typeof info.parentFrameId === "string");
  // A frame inside a cross-site frame joins once the frame it is in has: the list is walked until it adds none.
  for (let added = true; added; ) {
    added = false;
    for (const info of iframes) {
      if (!known.has(info.targetId) && known.has(info.parentFrameId ?? "")) {
        known.add(info.targetId);
        frames.push({ id: info.targetId, url: info.url, ...(local.has(info.parentFrameId ?? "") ? { parent: info.parentFrameId } : {}) });
        added = true;
      }
    }
  }
  return frames.filter((frame) => frame.id !== tab.targetId);
}

interface TargetInfo {
  readonly targetId: string;
  readonly type: string;
  readonly url: string;
  readonly parentFrameId?: string;
}

/** What a vendor's frame is, by its address: a check that may ask (`checkbox`), its picture or full page (`challenge`), or a refusal. */
type AskingFrame = { readonly check: CheckKind; readonly part: "checkbox" | "challenge" };
type FrameKind = AskingFrame | { readonly refused: RefusalKind } | { readonly invisible: true };

/** A vendor's frame by its origin and path, or undefined for any other frame. */
export function frameKind(url: string): FrameKind | undefined {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return undefined;
  }
  if (address.protocol !== "https:") {
    return undefined;
  }
  const host = address.hostname.toLowerCase();
  return VENDOR_FRAMES.find((vendor) => vendor.hosts.some((domain) => host === domain || host.endsWith(`.${domain}`)))?.kind(address);
}

/** Each vendor's frames: the domains they are served from, and what a frame of them is by its path, query or fragment. */
const VENDOR_FRAMES: readonly { readonly hosts: readonly string[]; readonly kind: (address: URL) => FrameKind | undefined }[] = [
  { hosts: ["challenges.cloudflare.com"], kind: () => ({ check: "turnstile", part: "checkbox" }) },
  { hosts: ["google.com", "recaptcha.net"], kind: recaptchaFrame },
  { hosts: ["hcaptcha.com"], kind: hcaptchaFrame },
  // DataDome's own frame says which it is: `t=bv` is its block page, any other its check (a picture or a slider, or the device check that passes by itself).
  {
    hosts: ["captcha-delivery.com"],
    kind: (address) => (address.searchParams.get("t") === "bv" ? { refused: "datadome" } : { check: "datadome", part: "challenge" }),
  },
  { hosts: ["arkoselabs.com", "funcaptcha.com"], kind: () => ({ check: "arkose", part: "challenge" }) },
];

// reCAPTCHA's checkbox (`anchor`, none in its invisible kind, which asks nothing until it shows its picture) and its picture (`bframe`).
function recaptchaFrame(address: URL): FrameKind | undefined {
  if (!address.pathname.startsWith("/recaptcha/")) {
    return undefined;
  }
  if (address.pathname.endsWith("/bframe")) {
    return { check: "recaptcha", part: "challenge" };
  }
  if (!address.pathname.endsWith("/anchor")) {
    return undefined;
  }
  return address.searchParams.get("size") === "invisible" ? { invisible: true } : { check: "recaptcha", part: "checkbox" };
}

// hCaptcha names its frames in the fragment: the checkbox (none in its invisible kind) and the challenge.
function hcaptchaFrame(address: URL): FrameKind | undefined {
  const fragment = new URLSearchParams(address.hash.replace(/^#/u, ""));
  const frame = fragment.get("frame");
  if (frame === "challenge") {
    return { check: "hcaptcha", part: "challenge" };
  }
  if (frame !== "checkbox") {
    return undefined;
  }
  return fragment.get("size") === "invisible" ? { invisible: true } : { check: "hcaptcha", part: "checkbox" };
}

/** The vendors' frames the page draws where a person could see them, by kind: a frame that is not drawn asks nothing. */
async function shownFrames(cdp: CdpClient, tab: StandingTab, frames: readonly PageFrame[]): Promise<FrameKind[]> {
  const kinds: FrameKind[] = [];
  for (const frame of frames) {
    const kind = frameKind(frame.url);
    if (kind !== undefined && !("invisible" in kind) && (await frameShown(cdp, tab, frame))) {
      kinds.push(kind);
    }
  }
  return kinds;
}

/**
 * The check or refusal the page shows, from its vendors' frames, HUMAN's element and the vendors' challenge pages: a vendor's refusal first, then a picture
 * or page that asks, then a checkbox that is not yet passed.
 */
async function vendorOf(
  cdp: CdpClient,
  tab: StandingTab,
  frames: readonly PageFrame[],
  facts: DocumentFacts | undefined,
): Promise<{ readonly check?: CheckKind; readonly refused?: RefusalKind }> {
  const kinds = await shownFrames(cdp, tab, frames);
  const refusal = kinds.find((kind) => "refused" in kind);
  if (refusal !== undefined && "refused" in refusal) {
    return { refused: refusal.refused };
  }
  const asks = kinds.filter((kind): kind is AskingFrame => "check" in kind);
  const challenge = asks.find((kind) => kind.part === "challenge")?.check;
  const checkbox = asks.find((kind) => kind.part === "checkbox" && !passed(kind.check, facts))?.check;
  const check = challenge ?? (facts?.human === true ? "human" : undefined) ?? pageCheck(facts) ?? checkbox;
  if (check !== undefined) {
    return { check };
  }
  // Imperva's page is a refusal unless a check it shows in it (hCaptcha's, reCAPTCHA's) asks, which was told above.
  return facts?.imperva === true ? { refused: "imperva" } : {};
}

// Whether the widget's response field holds its token: the visitor passed it.
function passed(check: CheckKind, facts: DocumentFacts | undefined): boolean {
  const answered = facts?.answered;
  return (
    (check === "turnstile" && answered?.turnstile === true) ||
    (check === "recaptcha" && answered?.recaptcha === true) ||
    (check === "hcaptcha" && answered?.hcaptcha === true)
  );
}

// A vendor's challenge page, by the script it runs from its own path on the site, or a site's own picture CAPTCHA.
function pageCheck(facts: DocumentFacts | undefined): CheckKind | undefined {
  if (facts?.cloudflare === true) {
    return "cloudflare";
  }
  if (facts?.akamai === true) {
    return "akamai";
  }
  return facts?.captcha === true ? "captcha" : undefined;
}

// A frame's element in the frame it is in, when that is in the tab's own process; a frame nested in a cross-site frame is taken as drawn.
async function frameShown(cdp: CdpClient, tab: StandingTab, frame: PageFrame): Promise<boolean> {
  if (frame.parent === undefined) {
    return true;
  }
  const session = { sessionId: tab.sessionId, timeoutMs: TIMEOUT_MS };
  const owner = await cdp.send<{ backendNodeId?: number }>("DOM.getFrameOwner", { frameId: frame.id }, session).catch(() => undefined);
  const context = owner?.backendNodeId === undefined ? undefined : await worldOf(cdp, tab, frame.parent);
  if (owner?.backendNodeId === undefined || context === undefined) {
    return true;
  }
  const resolved = await cdp
    .send<{ object?: { objectId?: string } }>("DOM.resolveNode", { backendNodeId: owner.backendNodeId, executionContextId: context }, session)
    .catch(() => undefined);
  const objectId = resolved?.object?.objectId;
  if (objectId === undefined) {
    return true;
  }
  const shown = await cdp
    .send<{ result?: { value?: unknown } }>("Runtime.callFunctionOn", { objectId, functionDeclaration: SHOWN, returnByValue: true }, session)
    .catch(() => undefined);
  return shown?.result?.value !== false;
}
