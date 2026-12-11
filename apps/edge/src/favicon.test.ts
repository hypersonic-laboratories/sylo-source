// The favicon route (favicon.ts): only public host names are fetched, every redirect hop is held to the same rule, and only a small raster picture is returned.
// When a site has no `/favicon.ico`, the icon its page declares is fetched under that same rule, from a bounded read of the page.

import { describe, expect, it } from "vitest";
import { faviconRoute, type IconCache, publicHost, type Send } from "./favicon.ts";

const BASE = "https://edge.example.com/v1/favicon";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function memory(): IconCache & { readonly size: () => number } {
  const kept = new Map<string, Response>();
  return {
    match: async (key) => kept.get(key.url)?.clone(),
    put: async (key, value) => void kept.set(key.url, value),
    size: () => kept.size,
  };
}

function ask(host: string, send: Send, cache: IconCache = memory(), extra = "") {
  return faviconRoute(new Request(`${BASE}?host=${host}${extra}`), send, cache);
}

function sends(...answers: Response[]) {
  const urls: string[] = [];
  const send: Send = async (url) => {
    urls.push(url);
    return answers.shift() ?? new Response(null, { status: 404 });
  };
  return { send, urls };
}

const hop = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const page = (html: string, type = "text/html; charset=utf-8") => new Response(html, { headers: { "content-type": type } });
const linking = (href: string, rel = "icon") =>
  page(`<!doctype html><html><head><title>x</title><link rel="${rel}" href="${href}"></head><body></body></html>`);

const image = (type = "image/png", body: BodyInit = PNG, headers: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": type, ...headers } });

describe("favicon route", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "[::1]",
    "0x7f.1",
    "0x7f.0x1",
    "0X7F.0X0.0X0.0X1",
    "0177.0.0.01",
    "a.0x",
    "localhost",
    "printer.local",
    "nas.lan",
    "169.254.169.254",
    "a.b.internal",
    "example.com:8080",
    "a b.com",
    "user@evil.com",
    "",
    "x",
  ])("refuses %s without fetching anything", async (host) => {
    const { send, urls } = sends(image());
    const answer = await ask(encodeURIComponent(host), send);
    expect(answer.status).toBe(400);
    expect(urls).toEqual([]);
  });

  it("takes a public name and normalises case and a trailing dot", () => {
    expect(publicHost("Example.COM.")).toBe("example.com");
    expect(publicHost("123.456")).toBeUndefined();
  });

  it("refuses a name whose last label a URL parser reads as a number, and keeps one that only starts like hex", () => {
    expect(new URL("https://0x7f.0x1/").hostname).toBe("127.0.0.1");
    expect(publicHost("0x7f.0x1")).toBeUndefined();
    expect(publicHost("10.0x0a")).toBeUndefined();
    expect(publicHost("0x7f.0xyz")).toBe("0x7f.0xyz");
    expect(publicHost("0x7f.example.com")).toBe("0x7f.example.com");
  });

  it("refuses another query parameter and another method", async () => {
    const { send, urls } = sends(image());
    expect((await ask("example.com", send, memory(), "&via=example.net")).status).toBe(400);
    expect((await faviconRoute(new Request(`${BASE}?host=example.com`, { method: "POST" }), send, memory())).status).toBe(405);
    expect(urls).toEqual([]);
  });

  it("returns a site's favicon with a safe header set, and keeps it so the site is asked once", async () => {
    const cache = memory();
    const { send, urls } = sends(image("image/png; charset=binary"));
    const first = await ask("example.com", send, cache);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("x-content-type-options")).toBe("nosniff");
    expect(first.headers.get("cache-control")).toContain("max-age=86400");
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(PNG);
    const second = await ask("example.com", send, cache);
    expect(second.status).toBe(200);
    expect(urls).toEqual(["https://example.com/favicon.ico"]);
  });

  it.each(["text/html", "image/svg+xml", "application/octet-stream", ""])("returns no picture when the site says %s", async (type) => {
    const { send } = sends(image(type, "<svg xmlns='http://www.w3.org/2000/svg'/>"));
    expect((await ask("example.com", send)).status).toBe(404);
  });

  it("returns none for a body that is not the picture its type claims", async () => {
    const { send } = sends(image("image/png", "<html>not a png</html>"));
    expect((await ask("example.com", send)).status).toBe(404);
  });

  it("returns none past 64 KB, declared or streamed", async () => {
    const big = new Uint8Array(70 * 1024);
    big.set(PNG);
    expect((await ask("example.com", sends(image("image/png", big, { "content-length": String(big.length) })).send)).status).toBe(404);
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(big);
        controller.close();
      },
    });
    expect((await ask("example.org", sends(new Response(streamed, { headers: { "content-type": "image/png" } })).send)).status).toBe(404);
  });

  it("follows a redirect to another public https host but not to a private, local, plain or ported one", async () => {
    const ok = sends(hop("https://cdn.example.net/icon.png"), image());
    expect((await ask("example.com", ok.send)).status).toBe(200);
    expect(ok.urls).toEqual(["https://example.com/favicon.ico", "https://cdn.example.net/icon.png"]);
    for (const target of [
      "http://example.net/i.png",
      "https://127.0.0.1/i.png",
      "https://[::1]/i.png",
      "https://169.254.169.254/latest",
      "https://nas.local/i.png",
      "https://example.net:8443/i.png",
      "https://u:p@example.net/i.png",
    ]) {
      const refused = sends(hop(target));
      expect((await ask("example.com", refused.send)).status).toBe(404);
      expect(refused.urls).toEqual(["https://example.com/favicon.ico", "https://example.com/"]);
    }
  });

  it("gives up after three redirects and remembers a site with no icon for a while", async () => {
    const loop = () => hop("/favicon.ico", 301);
    const cache = memory();
    const looped = sends(loop(), loop(), loop(), loop(), image());
    const answer = await ask("example.com", looped.send, cache);
    expect(answer.status).toBe(404);
    expect(looped.urls).toHaveLength(5);
    expect(looped.urls[4]).toBe("https://example.com/");
    expect(answer.headers.get("cache-control")).toContain("max-age=3600");
    expect(cache.size()).toBe(1);
  });

  it("takes the icon the page declares when the site has no /favicon.ico, and keeps it", async () => {
    const cache = memory();
    const { send, urls } = sends(new Response(null, { status: 404 }), linking("https://cdn.example.net/brand/icon.png"), image());
    const answer = await ask("example.com", send, cache);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(PNG);
    expect(urls).toEqual(["https://example.com/favicon.ico", "https://example.com/", "https://cdn.example.net/brand/icon.png"]);
    expect((await ask("example.com", send, cache)).status).toBe(200);
    expect(urls).toHaveLength(3);
  });

  it("reads the page when /favicon.ico answers something that is not a picture", async () => {
    const { send, urls } = sends(page("<html>no icon here</html>"), linking("/i.png"), image());
    expect((await ask("example.com", send)).status).toBe(200);
    expect(urls).toEqual(["https://example.com/favicon.ico", "https://example.com/", "https://example.com/i.png"]);
  });

  it.each([
    ['<link rel="icon" href="/static/icon.png">', "https://example.com/static/icon.png"],
    ['<link rel="icon" href="icon.png">', "https://example.com/icon.png"],
    ['<link rel="icon" href="//cdn.example.net/i.png">', "https://cdn.example.net/i.png"],
    ["<LINK REL='Shortcut Icon' HREF=/s.ico>", "https://example.com/s.ico"],
    ['<link href="/t.png?a=1&amp;b=2" sizes="180x180" rel="apple-touch-icon">', "https://example.com/t.png?a=1&b=2"],
    ['<link rel="stylesheet" href="/a.css"><link rel="icon" href="/second.png">', "https://example.com/second.png"],
    ['<!-- <link rel="icon" href="/old.png"> --><link rel="icon" href="/new.png">', "https://example.com/new.png"],
    ['<link rel="icon" <link rel="icon" href="/closed.png">', "https://example.com/closed.png"],
    ['<link rel="icon" type="image/svg+xml" href="/i.svg"><link rel="icon" type="image/png" href="/i.png">', "https://example.com/i.png"],
    [
      '<link rel="icon" href="data:image/png;base64,AAAA"><link rel="icon" href="http://example.com/p.png"><link rel="icon" href="/h.png">',
      "https://example.com/h.png",
    ],
  ])("resolves %s", async (link, expected) => {
    const { send, urls } = sends(new Response(null, { status: 404 }), page(`<html><head>${link}</head></html>`), image());
    expect((await ask("example.com", send)).status).toBe(200);
    expect(urls[2]).toBe(expected);
  });

  it("resolves a relative href against where the page's redirects ended", async () => {
    const { send, urls } = sends(new Response(null, { status: 404 }), hop("https://www.example.com/en/"), linking("img/i.png"), image());
    expect((await ask("example.com", send)).status).toBe(200);
    expect(urls).toEqual(["https://example.com/favicon.ico", "https://example.com/", "https://www.example.com/en/", "https://www.example.com/en/img/i.png"]);
  });

  it.each([
    "https://127.0.0.1/i.png",
    "https://10.0.0.5/i.png",
    "https://0x7f.0x1/i.png",
    "https://0x7f.1/i.png",
    "https://2130706433/i.png",
    "https://017700000001/i.png",
    "https://[::1]/i.png",
    "https://169.254.169.254/latest",
    "https://nas.local/i.png",
    "https://a.b.internal/i.png",
    "https://example.net:8443/i.png",
    "https://u:p@example.net/i.png",
    "http://example.net/i.png",
  ])("never fetches a declared icon at %s", async (href) => {
    const { send, urls } = sends(new Response(null, { status: 404 }), linking(href), image());
    expect((await ask("example.com", send)).status).toBe(404);
    expect(urls).toEqual(["https://example.com/favicon.ico", "https://example.com/"]);
  });

  it("holds every redirect of the page and of the declared icon to the same rule", async () => {
    const icon = sends(new Response(null, { status: 404 }), linking("https://cdn.example.net/i.png"), hop("https://0x7f.0x1/i.png"), image());
    expect((await ask("example.com", icon.send)).status).toBe(404);
    expect(icon.urls).toEqual(["https://example.com/favicon.ico", "https://example.com/", "https://cdn.example.net/i.png"]);
    const pageHop = sends(new Response(null, { status: 404 }), hop("https://169.254.169.254/"), linking("/i.png"), image());
    expect((await ask("example.com", pageHop.send)).status).toBe(404);
    expect(pageHop.urls).toEqual(["https://example.com/favicon.ico", "https://example.com/"]);
  });

  it("takes only a picture from the declared address", async () => {
    const { send } = sends(new Response(null, { status: 404 }), linking("/i.png"), page("<html>not a picture</html>"));
    expect((await ask("example.com", send)).status).toBe(404);
  });

  it("reads a page only up to its </head> or 64 KB", async () => {
    const chunk = 16 * 1024;
    const streamed = (head: string, count: number) => {
      let pulled = 0;
      let left = count;
      let sent = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            const next = sent ? new TextEncoder().encode(" ".repeat(chunk)) : new TextEncoder().encode(head);
            sent = true;
            pulled += next.byteLength;
            left -= 1;
            controller.enqueue(next);
            if (left === 0) {
              controller.enqueue(new TextEncoder().encode('<link rel="icon" href="/late.png"></head>'));
              controller.close();
            }
          },
        },
        { highWaterMark: 0 },
      );
      return { response: new Response(body, { headers: { "content-type": "text/html" } }), pulled: () => pulled };
    };
    const short = streamed('<html><head><link rel="icon" href="/i.png"></head><body>', 64);
    const found = sends(new Response(null, { status: 404 }), short.response, image());
    expect((await ask("example.com", found.send)).status).toBe(200);
    expect(found.urls[2]).toBe("https://example.com/i.png");
    expect(short.pulled()).toBeLessThan(chunk);
    const long = streamed("<html><head>", 10);
    const capped = sends(new Response(null, { status: 404 }), long.response, image());
    expect((await ask("example.com", capped.send)).status).toBe(404);
    expect(capped.urls).toEqual(["https://example.com/favicon.ico", "https://example.com/"]);
    expect(long.pulled()).toBeLessThanOrEqual(64 * 1024 + chunk);
  });

  it("gives today's blank answer for a page that declares no icon or is not a page", async () => {
    for (const answer of [
      page("<html><head><title>x</title></head></html>"),
      page('<link rel="icon" href="/i.png">', "text/plain"),
      new Response(null, { status: 500 }),
    ]) {
      const cache = memory();
      const { send, urls } = sends(new Response(null, { status: 404 }), answer, image());
      const blank = await ask("example.com", send, cache);
      expect(blank.status).toBe(404);
      expect(blank.headers.get("cache-control")).toContain("max-age=3600");
      expect(urls).toEqual(["https://example.com/favicon.ico", "https://example.com/"]);
    }
  });

  it("answers 404 when the fetch itself fails", async () => {
    const send: Send = async () => {
      throw new Error("refused");
    };
    expect((await ask("example.com", send)).status).toBe(404);
  });
});
