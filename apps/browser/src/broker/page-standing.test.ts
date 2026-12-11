// Where a tab's page stands with its site, read by structure (the browser-box spec, rule 32, change `page-standing-told`): the main document's status, the
// vendors' frames by origin and whether they are drawn, HUMAN's element and the challenge pages' scripts.
import { describe, expect, test } from "vitest";
import type { CdpClient } from "./cdp.ts";
import { DOCUMENT_FACTS, type DocumentFacts, frameKind, pageStanding } from "./page-standing.ts";

const TAB = { sessionId: "S1", targetId: "MAIN" };
// The vendors' frame addresses, in parts.
const RECAPTCHA = ["https://www.google.com", "recaptcha", "api2", ""].join("/");
const HCAPTCHA = ["https://newassets.hcaptcha.com", "captcha", "v1", "static", "hcaptcha.html"].join("/");
const TURNSTILE = ["https://challenges.cloudflare.com", "cdn-cgi", "challenge-platform", "turnstile"].join("/");

interface Frame {
  readonly id: string;
  readonly url: string;
  /** Whether its element is drawn where a person could see it. */
  readonly shown?: boolean;
  /** A cross-site frame, which Chrome runs in a process of its own and lists as a target. */
  readonly cross?: boolean;
  readonly parent?: string;
}

interface Script {
  readonly status?: number;
  readonly human?: boolean;
  readonly cloudflare?: boolean;
  readonly akamai?: boolean;
  readonly captcha?: boolean;
  readonly imperva?: boolean;
  readonly answered?: Readonly<Record<string, boolean>>;
  readonly frames?: readonly Frame[];
  /** Whether the page script runs at all. */
  readonly unreadable?: boolean;
}

function fakeCdp(script: Script): CdpClient {
  const frames = script.frames ?? [];
  const owners = new Map(frames.map((frame, at) => [at + 1, frame]));
  const send = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    switch (method) {
      case "Page.createIsolatedWorld":
        return { executionContextId: 7 };
      case "Runtime.evaluate":
        if (script.unreadable === true) {
          throw new Error("no context");
        }
        return {
          result: {
            value: {
              status: script.status,
              human: script.human ?? false,
              cloudflare: script.cloudflare ?? false,
              akamai: script.akamai ?? false,
              captcha: script.captcha ?? false,
              imperva: script.imperva ?? false,
              answered: script.answered ?? {},
            },
          },
        };
      case "Page.getFrameTree":
        return {
          frameTree: {
            frame: { id: TAB.targetId, url: "https://shop.example.com/" },
            childFrames: frames
              .filter((frame) => frame.cross !== true)
              .map((frame) => ({ frame: { id: frame.id, url: frame.url, parentId: frame.parent ?? TAB.targetId } })),
          },
        };
      case "Target.getTargets":
        return {
          targetInfos: [
            { targetId: TAB.targetId, type: "page", url: "https://shop.example.com/" },
            ...frames
              .filter((frame) => frame.cross === true)
              .map((frame) => ({ targetId: frame.id, type: "iframe", url: frame.url, parentFrameId: frame.parent ?? TAB.targetId })),
            // Another tab's frame is never this page's.
            { targetId: "OTHER-FRAME", type: "iframe", url: "https://challenges.cloudflare.com/x", parentFrameId: "OTHER-TAB" },
          ],
        };
      case "DOM.getFrameOwner": {
        const at = frames.findIndex((frame) => frame.id === params.frameId);
        return { backendNodeId: at + 1 };
      }
      case "DOM.resolveNode":
        return { object: { objectId: `node-${String(params.backendNodeId)}` } };
      case "Runtime.callFunctionOn": {
        const frame = owners.get(Number(String(params.objectId).replace("node-", "")));
        return { result: { value: frame?.shown ?? true } };
      }
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  return { send, on: () => () => undefined, close: () => undefined, open: true } as unknown as CdpClient;
}

describe("a vendor's frame by its address", () => {
  test.each([
    [`${TURNSTILE}`, { check: "turnstile", part: "checkbox" }],
    [`${RECAPTCHA}anchor?ar=1&k=key&size=normal`, { check: "recaptcha", part: "checkbox" }],
    [`${RECAPTCHA}anchor?ar=1&k=key&size=invisible`, { invisible: true }],
    ["https://www.recaptcha.net/recaptcha/enterprise/bframe?k=key", { check: "recaptcha", part: "challenge" }],
    [`${HCAPTCHA}#frame=checkbox&id=1`, { check: "hcaptcha", part: "checkbox" }],
    [`${HCAPTCHA}#frame=challenge&id=1`, { check: "hcaptcha", part: "challenge" }],
    ["https://geo.captcha-delivery.com/captcha/?initialCid=x&t=fe", { check: "datadome", part: "challenge" }],
    ["https://geo.captcha-delivery.com/captcha/?initialCid=x&t=bv", { refused: "datadome" }],
    ["https://client-api.arkoselabs.com/fc/gc/?token=x", { check: "arkose", part: "challenge" }],
  ])("%s", (url, kind) => {
    expect(frameKind(url)).toEqual(kind);
  });

  test.each([
    ["a site's own frame", "https://shop.example.com/embed"],
    ["Google's maps", "https://www.google.com/maps/embed?pb=1"],
    ["a look-alike host", "https://challenges.cloudflare.com.example.com/x"],
    ["plain http", "http://challenges.cloudflare.com/x"],
    ["no address", "about:blank"],
  ])("is none for %s", (_name, url) => {
    expect(frameKind(url)).toBeUndefined();
  });
});

describe("the standing of a tab's page", () => {
  test("is the main document's status, and nothing else on an ordinary page", async () => {
    expect(await pageStanding(fakeCdp({ status: 200 }), TAB)).toEqual({ status: 200 });
    expect(await pageStanding(fakeCdp({ status: 403 }), TAB)).toEqual({ status: 403 });
  });

  test("tells a check by a vendor's frame the page draws, wherever it is in the page", async () => {
    const turnstile = { id: "F1", url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x", cross: true };
    expect(await pageStanding(fakeCdp({ status: 200, frames: [turnstile] }), TAB)).toEqual({ status: 200, check: "turnstile" });
    const nested = { id: "F2", url: "https://newassets.hcaptcha.com/c#frame=checkbox", cross: true, parent: "F1" };
    const host = { id: "F1", url: "https://login.example.net/", cross: true };
    expect(await pageStanding(fakeCdp({ frames: [host, nested] }), TAB)).toEqual({ check: "hcaptcha" });
  });

  test("tells none for a widget that is passed, invisible, or not drawn, nor for another tab's frame", async () => {
    const anchor = { id: "F1", url: `${RECAPTCHA}anchor?k=1&size=normal`, cross: true };
    expect(await pageStanding(fakeCdp({ frames: [anchor], answered: { recaptcha: true } }), TAB)).toEqual({});
    const invisible = { id: "F1", url: `${RECAPTCHA}anchor?k=1&size=invisible`, cross: true };
    const waiting = { id: "F2", url: `${RECAPTCHA}bframe?k=1`, cross: true, shown: false };
    expect(await pageStanding(fakeCdp({ frames: [invisible, waiting] }), TAB)).toEqual({});
  });

  test("tells the picture a widget shows even once its box is ticked, as a check", async () => {
    const anchor = { id: "F1", url: `${RECAPTCHA}anchor?k=1&size=normal`, cross: true };
    const picture = { id: "F2", url: `${RECAPTCHA}bframe?k=1`, cross: true, shown: true };
    expect(await pageStanding(fakeCdp({ frames: [anchor, picture], answered: { recaptcha: true } }), TAB)).toEqual({ check: "recaptcha" });
  });

  test("tells HUMAN's press and hold, and the vendors' challenge pages, by the page's own structure", async () => {
    expect(await pageStanding(fakeCdp({ status: 403, human: true }), TAB)).toEqual({ status: 403, check: "human" });
    expect(await pageStanding(fakeCdp({ status: 403, cloudflare: true }), TAB)).toEqual({ status: 403, check: "cloudflare" });
    expect(await pageStanding(fakeCdp({ status: 200, akamai: true }), TAB)).toEqual({ status: 200, check: "akamai" });
  });

  test("tells a vendor's refusal before any check", async () => {
    const blocked = { id: "F1", url: "https://geo.captcha-delivery.com/captcha/?t=bv", cross: true };
    const widget = { id: "F2", url: "https://challenges.cloudflare.com/x", cross: true };
    expect(await pageStanding(fakeCdp({ status: 403, frames: [widget, blocked] }), TAB)).toEqual({ status: 403, refused: "datadome" });
  });

  test("leaves out what it can't read, and never a status no document comes with", async () => {
    expect(await pageStanding(fakeCdp({ unreadable: true }), TAB)).toEqual({});
    expect(await pageStanding(fakeCdp({ status: 0 }), TAB)).toEqual({});
  });
});

describe("a site's own picture CAPTCHA and Imperva's block page", () => {
  test("are told from the page's facts: a picture CAPTCHA is a check, Imperva's page a refusal unless a check it shows asks", async () => {
    expect(await pageStanding(fakeCdp({ status: 200, captcha: true }), TAB)).toEqual({ status: 200, check: "captcha" });
    expect(await pageStanding(fakeCdp({ status: 200, imperva: true }), TAB)).toEqual({ status: 200, refused: "imperva" });
    const inside = { id: "F1", url: `${HCAPTCHA}#frame=checkbox&id=1`, cross: true };
    expect(await pageStanding(fakeCdp({ status: 200, imperva: true, frames: [inside] }), TAB)).toEqual({ status: 200, check: "hcaptcha" });
  });
});

/** An element of a page the page script reads: its tag's attributes and what it shows. */
interface Element {
  readonly tag: string;
  readonly attributes?: Readonly<Record<string, string>>;
  readonly text?: string;
  readonly hidden?: boolean;
}

// A typed null: most selectors are a tag's.
function matchOf(pattern: RegExp, text: string): RegExpExecArray | null {
  return pattern.exec(text);
}

/** The page script run over a page made of `elements` at `url`, as Chrome runs it in the box's world. */
function factsOf(url: string, elements: readonly Element[], status = 200): DocumentFacts {
  const node = (element: Element) => ({
    src: element.attributes?.src === undefined ? "" : new URL(element.attributes.src, url).href,
    value: element.attributes?.value,
    textContent: element.text ?? "",
    getAttribute: (name: string) => element.attributes?.[name] ?? null,
    getBoundingClientRect: () => (element.hidden === true ? { width: 0, height: 0, right: 0, bottom: 0 } : { width: 300, height: 80, right: 300, bottom: 80 }),
    checkVisibility: () => element.hidden !== true,
    ownerDocument: { defaultView: { scrollX: 0, scrollY: 0 } },
  });
  const all = (tag: string) => elements.filter((element) => element.tag === tag).map(node);
  const document = {
    URL: url,
    // biome-ignore lint/style/useNamingConvention: the DOM's own name for the address a document's links resolve against.
    baseURI: url,
    scripts: all("script"),
    images: all("img"),
    getElementById: (id: string) => {
      const found = elements.find((element) => element.attributes?.id === id);
      return found === undefined ? null : node(found);
    },
    querySelector: (selector: string) => (selector === ".error-code" ? (all("error-code")[0] ?? null) : null),
    querySelectorAll: (selector: string) => {
      const named = matchOf(/^\[name="(.+)"\]$/u, selector)?.[1];
      return named === undefined ? all(selector) : elements.filter((element) => element.attributes?.name === named).map(node);
    },
  };
  const performance = { getEntriesByType: () => (url.startsWith("chrome-error:") ? [] : [{ responseStatus: status }]) };
  const run = new Function("document", "performance", `return ${DOCUMENT_FACTS};`) as (document: unknown, performance: unknown) => DocumentFacts;
  return run(document, performance);
}

/** Imperva's own path on the site it protects. */
const IMPERVA = "/_Incapsula_Resource";

describe("the page script, over pages the old word lists caught", () => {
  test("finds Amazon's picture CAPTCHA by the form that posts its answer, and any site's picture served from a captcha path", () => {
    const amazon = factsOf("https://www.amazon.com/errors/validateCaptcha", [
      { tag: "form", attributes: { action: "/errors/validateCaptcha", method: "get" } },
      { tag: "img", attributes: { src: "https://images-na.ssl-images-amazon.com/captcha/abcdefgh/Captcha_x.jpg" } },
      { tag: "input", attributes: { id: "captchacharacters", name: "field-keywords" } },
    ]);
    expect(amazon.captcha).toBe(true);
    expect(factsOf("https://shop.example.com/verify", [{ tag: "img", attributes: { src: "/captcha/image.png" } }]).captcha).toBe(true);
    // A picture under that path that the page does not draw asks nothing, and a form posting elsewhere is none.
    expect(factsOf("https://shop.example.com/", [{ tag: "img", attributes: { src: "/captcha/image.png" }, hidden: true }]).captcha).toBe(false);
    expect(factsOf("https://shop.example.com/", [{ tag: "form", attributes: { action: "/search" } }]).captcha).toBe(false);
  });

  test("finds Imperva's block page by its iframe of the site's own resource, and not the script that resource adds to ordinary pages", () => {
    const blocked = factsOf("https://www.example.com/", [{ tag: "iframe", attributes: { src: `${IMPERVA}?a=24` } }]);
    expect(blocked.imperva).toBe(true);
    const ordinary = factsOf("https://www.example.com/", [{ tag: "script", attributes: { src: `${IMPERVA}?b=1` } }]);
    expect(ordinary.imperva).toBe(false);
  });

  test("reads the status of Chrome's own error page, which a response with no body shows, and nothing a site writes like it", () => {
    expect(factsOf("chrome-error://chromewebdata/", [{ tag: "error-code", text: "HTTP ERROR 429" }]).status).toBe(429);
    expect(factsOf("https://www.example.com/", [{ tag: "error-code", text: "HTTP ERROR 429" }], 200).status).toBe(200);
  });

  test("finds the press-and-hold and the vendors' challenge pages by their own element and scripts", () => {
    const human = factsOf("https://www.example.com/", [{ tag: "div", attributes: { id: "px-captcha" } }], 403);
    expect(human).toMatchObject({ status: 403, human: true });
    const cloudflare = factsOf("https://www.example.com/", [
      { tag: "script", attributes: { src: "/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=1" } },
    ]);
    expect(cloudflare.cloudflare).toBe(true);
    // Cloudflare's script for its detections on an ordinary page is no challenge page.
    expect(factsOf("https://www.example.com/", [{ tag: "script", attributes: { src: "/cdn-cgi/challenge-platform/scripts/jsd/main.js" } }]).cloudflare).toBe(
      false,
    );
  });
});
