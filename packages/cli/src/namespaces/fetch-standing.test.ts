// biome-ignore-all lint/security/noSecrets: the inputs are vendors' markup and addresses, not secrets.
import { describe, expect, test } from "vitest";
import { type FetchedResponse, type FetchStanding, fetchStanding } from "./fetch-standing.ts";
import { elementsIn } from "./readable.ts";

const URL_AT = "https://shop.example.com/item/7";

function standing(status: number, html: string, headers: Record<string, string> = {}): FetchStanding {
  const response: FetchedResponse = { url: URL_AT, status, headers: new Headers(headers), html };
  return fetchStanding(response);
}

// Each vendor's answer as it serves one, cut to what it is known by: the status, the headers and the page's markup. Its words are kept, to show they
// decide nothing.
const VENDORS: readonly (readonly [string, number, Record<string, string>, string, FetchStanding])[] = [
  [
    "Cloudflare's challenge page, by its header",
    403,
    { "cf-mitigated": "challenge", server: "cloudflare" },
    "<title>Just a moment...</title><script>(function(){window._cf_chl_opt={}})();</script>",
    { check: "cloudflare" },
  ],
  [
    "Cloudflare's challenge page, by the script that orchestrates it",
    503,
    {},
    '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=1"></script>',
    { check: "cloudflare" },
  ],
  [
    "Cloudflare's own block page (a firewall rule)",
    403,
    { server: "cloudflare" },
    '<title>Attention Required! | Cloudflare</title><link rel="stylesheet" id="cf_styles-css" href="/cdn-cgi/styles/cf.errors.css">',
    { refused: "cloudflare" },
  ],
  [
    "Turnstile on a refused answer",
    403,
    {},
    '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async></script><div class="cf-turnstile"></div>',
    { check: "turnstile" },
  ],
  [
    "reCAPTCHA's checkbox on a 429",
    429,
    {},
    '<title>Sorry...</title><script src="https://www.google.com/recaptcha/api.js" async defer></script><form action="index"></form>',
    { check: "recaptcha" },
  ],
  [
    "reCAPTCHA's frame from recaptcha.net",
    403,
    {},
    '<iframe src="https://www.recaptcha.net/recaptcha/api2/anchor?k=x&size=normal"></iframe>',
    { check: "recaptcha" },
  ],
  ["hCaptcha on a refused answer", 403, {}, '<script src="https://js.hcaptcha.com/1/api.js" async defer></script>', { check: "hcaptcha" }],
  [
    "HUMAN's press and hold",
    403,
    {},
    '<title>Access to this page has been denied</title><div id="px-captcha"></div><script src="/AbCdEf12/captcha/captcha.js?a=c"></script>',
    { check: "human" },
  ],
  [
    "DataDome's check",
    403,
    { "x-datadome": "protected" },
    '<script>var dd={"rt":"c","cid":"x"}</script><script src="https://ct.captcha-delivery.com/c.js"></script>',
    { check: "datadome" },
  ],
  [
    "DataDome's block frame",
    403,
    {},
    '<iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=x&t=bv&referer=y" title="DataDome CAPTCHA"></iframe>',
    { refused: "datadome" },
  ],
  ["Arkose's challenge", 403, {}, '<script src="https://client-api.arkoselabs.com/v2/api.js" data-callback="setup"></script>', { check: "arkose" }],
  ["Akamai's challenge page", 200, {}, '<script src="/_sec/cp_challenge/ak-challenge-4-3.js"></script>', { check: "akamai" }],
  ["Akamai's edge refusal", 403, { server: "AkamaiGHost" }, "<title>Access Denied</title><p>Reference #18.1</p>", { refused: "akamai" }],
  [
    "Imperva's block page",
    200,
    {},
    '<html><head><meta name="robots" content="noindex"></head><iframe id="main-iframe" src="/_Incapsula_Resource?CWUDNSAI=9&incident_id=1">',
    { refused: "imperva" },
  ],
  [
    "a site's own picture CAPTCHA (Amazon's)",
    200,
    {},
    '<title>Amazon.com</title><form method="get" action="/errors/validateCaptcha"><img src="https://images-na.ssl-images-amazon.com/captcha/x/Captcha_y.jpg"></form>',
    { check: "captcha" },
  ],
];

describe("a fetched answer's standing, by its structure", () => {
  test.for(VENDORS)("%s", ([, status, headers, html, expected]) => {
    expect(standing(status, html, headers)).toEqual(expected);
  });

  test("a 200 page titled Access Denied, or saying it, is no block and no check", () => {
    expect(standing(200, "<title>Access Denied</title><p>Access denied. Are you a robot? Verify you are human. Unusual traffic. CAPTCHA.</p>")).toEqual({});
  });

  test("an error status with no vendor's mark is neither: the status tells it", () => {
    expect(standing(403, "<title>Access Denied</title><p>You don't have permission to access this page.</p>")).toEqual({});
    expect(standing(429, "<title>Too Many Requests</title>")).toEqual({});
    expect(standing(503, "<title>Service Unavailable</title>")).toEqual({});
  });

  test("a widget on a page that loaded is the page's own, such as a form's", () => {
    const form = '<h1>Contact us</h1><form action="/send"><script src="https://www.google.com/recaptcha/api.js"></script></form>';
    expect(standing(200, form)).toEqual({});
    expect(standing(200, '<script src="https://js.hcaptcha.com/1/api.js"></script>')).toEqual({});
    expect(standing(200, '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>')).toEqual({});
  });

  test("an invisible widget asks nothing until it shows its picture", () => {
    expect(standing(403, '<script src="https://www.google.com/recaptcha/api.js?render=6Lc_site_key"></script>')).toEqual({});
    expect(standing(403, '<iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible"></iframe>')).toEqual({});
    expect(standing(403, '<iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox&size=invisible"></iframe>')).toEqual({});
    expect(standing(403, '<script src="https://www.google.com/recaptcha/api.js?render=explicit"></script>')).toEqual({ check: "recaptcha" });
  });

  test("a vendor's script an ordinary page carries is none", () => {
    expect(standing(200, '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script><p>Hello</p>')).toEqual({});
    expect(standing(200, '<script src="/_Incapsula_Resource?SWJIYLWA=x"></script><p>Hello</p>')).toEqual({});
    expect(standing(200, '<link rel="stylesheet" href="/cdn-cgi/styles/cf.errors.css">')).toEqual({});
    expect(standing(520, '<link rel="stylesheet" href="/cdn-cgi/styles/cf.errors.css">')).toEqual({});
    expect(standing(200, "<p>Hello</p>", { server: "AkamaiGHost" })).toEqual({});
    expect(standing(200, "<p>Hello</p>", { "cf-mitigated": "block" })).toEqual({});
  });

  test("a mark in a comment, a script's own code or an attribute's words is none", () => {
    expect(standing(403, '<!-- <div id="px-captcha"></div> -->')).toEqual({});
    expect(standing(403, "<script>document.write('<iframe src=\"https://hcaptcha.com/x\"></iframe>')</script>")).toEqual({});
    expect(standing(403, '<a href="https://www.google.com/recaptcha/about/">reCAPTCHA</a><img alt="px-captcha">')).toEqual({});
    expect(standing(403, '<iframe src="https://hcaptcha.com.example.net/x"></iframe>')).toEqual({});
  });

  test("a refusal is told before a check on the same page", () => {
    const both = '<iframe src="/_Incapsula_Resource?CWUDNSAI=1"></iframe><script src="https://js.hcaptcha.com/1/api.js"></script>';
    expect(standing(403, both)).toEqual({ refused: "imperva" });
  });

  test("an answer with no HTML is read by its headers alone", () => {
    expect(fetchStanding({ url: URL_AT, status: 403, headers: new Headers({ "cf-mitigated": "challenge" }) })).toEqual({ check: "cloudflare" });
    expect(fetchStanding({ url: URL_AT, status: 403 })).toEqual({});
  });
});

// The inputs the word check this replaces matched (its titles and words), as they stand with no vendor's mark: none is a check or a block by its words
// now. Each real vendor's answer carries a mark (the cases above); these, with an error status, are told by that status as the site's refusal.
describe("the old word check's inputs, with no vendor's mark", () => {
  test.for([
    "<title>Just a moment...</title>",
    "<title>Attention Required!</title>",
    "<title>Access Denied</title>",
    "<title>Pardon Our Interruption</title>",
    "<p>Are you a robot?</p>",
    "<p>Verify you are human</p>",
    "<p>Our systems have detected unusual traffic from your computer network.</p>",
    "<p>Checking your browser before accessing the site.</p>",
    "<p>Please complete the CAPTCHA.</p>",
  ])("%s", (html) => {
    expect(standing(200, html)).toEqual({});
    expect(standing(403, html)).toEqual({});
  });
});

describe("the elements of a page", () => {
  test("are its opening tags with the attributes asked for, decoded, and none inside a comment or a raw-text element", () => {
    const html =
      '<!-- <iframe src="/a"> --><script src="/s.js?a=1&amp;b=2">var x = "<iframe src=\'/b\'>";</script><textarea><form action="/c"></textarea><IFRAME SRC=/d></iframe><div id=x>';
    expect(elementsIn(html, ["src", "action", "id"])).toEqual([
      { name: "script", attributes: { src: "/s.js?a=1&b=2" } },
      { name: "textarea", attributes: {} },
      { name: "iframe", attributes: { src: "/d" } },
      { name: "div", attributes: { id: "x" } },
    ]);
  });
});
