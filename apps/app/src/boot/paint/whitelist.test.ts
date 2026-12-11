// The one door each way between the page and the paint slot (./whitelist.ts): a capture holds none of what must never be kept, and a drawing makes none of what must
// never run, even from a slot that asks for it.
import { describe, expect, it } from "vitest";
import { el, FakeDoc, type FakeEl } from "./fake-dom.ts";
import { assetPath, buildChildren, captureChildren, cleanSheet, cleanStyle, isPlainSheet, keepAttr, LIMITS, type PaintNode, TooBig } from "./whitelist.ts";

const root = (...children: FakeEl[]) => el("div", {}, ...children);

/** The whole snapshot as text, to look for what must not be in it. */
const dump = (nodes: readonly PaintNode[]) => JSON.stringify(nodes);

/** A tree built into a document, and everything in it as text (tags, attributes, words). */
function drawn(tree: readonly PaintNode[]) {
  const doc = new FakeDoc();
  const parent = doc.createElement("div");
  const made = buildChildren(doc, tree, parent);
  const all = parent.descendants();
  return { doc, parent, made, all, text: JSON.stringify(all.map((each) => [each.tagName, [...each.attrs]])) + parent.textContent };
}

describe("what a capture keeps", () => {
  it("keeps the words, the structure and the allowed attributes of the chat", () => {
    const page = root(
      el("div", { class: "r-flex-1", style: "color:red", role: "log", dir: "ltr", "aria-label": "Chat", "data-paint-x": "no" }, "Hello there"),
      el("span", { placeholder: "Message", lang: "en" }),
    );
    const tree = captureChildren(page);
    expect(tree).toEqual([
      { t: "div", a: { class: "r-flex-1", style: "color:red", role: "log", dir: "ltr", "aria-label": "Chat" }, c: ["Hello there"] },
      { t: "span", a: { placeholder: "Message", lang: "en" } },
    ]);
  });

  it("drops script, style, iframe, object, link, form controls and every tag it does not know, with what is inside them", () => {
    const page = root(
      el("script", {}, "steal()"),
      el("style", {}, "x{}"),
      el("iframe", { src: "https://evil.example" }),
      el("object", {}),
      el("form", {}, el("input", { type: "text" })),
      el("video", { src: "x" }),
      el("custom-thing", {}, "inside"),
      el("div", {}, "kept"),
    );
    const text = dump(captureChildren(page));
    for (const gone of ["steal", "evil.example", "inside", "x{}", "iframe", "script"]) {
      expect(text).not.toContain(gone);
    }
    expect(text).toContain("kept");
  });

  it("drops every on* handler, href, src, id, name, value and tabindex, and any value with javascript: or blob: in it", () => {
    const page = root(
      el(
        "div",
        {
          onclick: "steal()",
          onerror: "steal()",
          href: "https://x.example",
          id: "secret-id",
          name: "n",
          value: "v",
          tabindex: "0",
          "data-paint": "composer",
          class: "javascript:alert(1)",
          "aria-label": "blob:https://x.example/1",
          style: "background:url(javascript:alert(1))",
        },
        "ok",
      ),
    );
    const [node] = captureChildren(page);
    expect(node).toEqual({ t: "div", a: { "data-paint": "composer" }, c: ["ok"] });
  });

  it("keeps a picture only when its source is a data: image; any other becomes an empty box of its size", () => {
    const remote = el("img", { src: "https://cdn.example/a.png", alt: "private photo" });
    remote.rect = { width: 120, height: 80 };
    const blobbed = el("img", { src: "blob:https://app.example/1" });
    const script = el("img", { src: "data:text/html,<script>x</script>" });
    const inline = el("img", { src: "data:image/png;base64,AAAA", alt: "dot" });
    const tree = captureChildren(root(remote, blobbed, script, inline));
    expect(tree[0]).toEqual({ t: "div", a: { style: "width:120px;height:80px;flex-shrink:0" } });
    expect(dump(tree)).not.toContain("cdn.example");
    expect(dump(tree)).not.toContain("private photo");
    expect(dump(tree)).not.toContain("blob:");
    expect(dump(tree)).not.toContain("text/html");
    expect(tree[3]).toEqual({ t: "img", a: { src: "data:image/png;base64,AAAA", alt: "dot" } });
  });

  it("holds nothing of a password field, a data-no-paint surface, a textarea's words, an input's value or anything editable", () => {
    const secret = el("div", { "data-no-paint": "", class: "vault" }, "hunter2-card-4242-4242");
    secret.rect = { width: 300, height: 40 };
    const area = el("textarea", { "data-paint": "composer", placeholder: "Message" }, "half-typed private words");
    area.value = "half-typed private words";
    const editable = el("div", { contenteditable: "true" }, "typed into an editable");
    const password = el("input", { type: "password", value: "hunter2" });
    const text = el("input", { type: "text", value: "my email" });
    const select = el("select", {}, el("option", {}, "choice"));
    const tree = captureChildren(root(secret, area, editable, password, text, select, el("div", {}, "the chat")));
    const out = dump(tree);
    for (const gone of ["hunter2", "4242", "half-typed", "typed into", "my email", "choice", "vault"]) {
      expect(out).not.toContain(gone);
    }
    expect(out).toContain("the chat");
    expect(out).toContain("Message");
    expect(tree[0]).toEqual({ t: "div", a: { style: "width:300px;height:40px;flex-shrink:0" } });
  });

  it("keeps a password-typed element out whatever its tag", () => {
    expect(dump(captureChildren(root(el("div", { type: "password" }, "secret words"))))).not.toContain("secret words");
  });

  it("leaves out what is not drawn (a tab kept mounted and hidden) and what is hidden", () => {
    const hiddenTab = el("div", {}, "the vault tab with a card number");
    hiddenTab.visible = false;
    const out = dump(captureChildren(root(hiddenTab, el("div", { hidden: "" }, "hidden attr"), el("div", {}, "shown"))));
    expect(out).not.toContain("card number");
    expect(out).not.toContain("hidden attr");
    expect(out).toContain("shown");
  });

  it("marks a scroller standing at its end, for the stage to scroll its copy to", () => {
    const list = el("div", { class: "list" }, "rows");
    list.scrollHeight = 1000;
    list.clientHeight = 400;
    list.scrollTop = 600;
    const up = el("div", {}, "above");
    up.scrollHeight = 1000;
    up.clientHeight = 400;
    up.scrollTop = 100;
    const tree = captureChildren(root(list, up));
    expect(tree[0]).toMatchObject({ a: { class: "list", "data-paint-scroll": "end" } });
    expect(JSON.stringify(tree[1])).not.toContain("data-paint-scroll");
  });

  it("refuses a page over its limits (nothing is kept)", () => {
    const many = root(...Array.from({ length: LIMITS.nodes + 5 }, () => el("span", {}, "x")));
    expect(() => captureChildren(many)).toThrow(TooBig);
    let deep = el("div", {}, "bottom");
    for (let n = 0; n < LIMITS.depth + 5; n += 1) {
      deep = el("div", {}, deep);
    }
    expect(() => captureChildren(root(deep))).toThrow(TooBig);
  });

  it("strips control characters from words", () => {
    expect(captureChildren(root(el("div", {}, "a\u0000b\u0007c")))).toEqual([{ t: "div", c: ["abc"] }]);
  });
});

describe("what a drawing makes", () => {
  const evil: PaintNode[] = [
    {
      t: "div",
      a: {
        onclick: "steal()",
        onmouseover: "x()",
        href: "https://x.example",
        id: "a",
        class: "ok",
        style: "color:red;background:url(https://x.example/t.gif)",
      },
      c: [
        { t: "script", c: ["steal()"] },
        { t: "iframe", a: { src: "https://evil.example" } },
        { t: "a", a: { href: "javascript:steal()" }, c: ["link"] },
        { t: "img", a: { src: "javascript:steal()" } },
        { t: "img", a: { src: "blob:https://app.example/1" } },
        {
          t: "svg",
          a: { viewbox: "0 0 10 10", onload: "steal()" },
          c: [
            { t: "use", a: { href: "#x" } },
            { t: "path", a: { d: "M0 0", fill: "url(https://x.example/f)" } },
          ],
        },
        { t: "style", c: ["@import url(https://evil.example/x.css)"] },
        "words",
      ],
    },
  ];

  it("makes no script, frame, link, handler, id or remote request from a slot that asks for them", () => {
    const { all, text } = drawn(evil);
    const tags = all.map((each) => each.tagName);
    for (const gone of ["script", "iframe", "use", "style"]) {
      expect(tags).not.toContain(gone);
    }
    // a link stays an element and goes nowhere
    expect([...(all.find((each) => each.tagName === "a")?.attrs.keys() ?? [])]).toEqual(["inert"]);
    for (const gone of ["onclick", "onmouseover", "onload", "href", "evil.example", "x.example", "javascript:", "blob:", "steal"]) {
      expect(text).not.toContain(gone);
    }
    expect(text).toContain("words");
    expect(all[0]?.getAttribute("class")).toBe("ok");
    expect(all[0]?.getAttribute("style")).toBe("color:red");
  });

  it("makes SVG shapes in the SVG namespace and HTML in none", () => {
    const { parent } = drawn([{ t: "svg", a: { viewbox: "0 0 1 1" }, c: [{ t: "path", a: { d: "M0 0L1 1" } }] }, { t: "div" }]);
    const [svg, div] = parent.childNodes as FakeEl[];
    expect(svg?.namespace).toBe("http://www.w3.org/2000/svg");
    expect((svg?.childNodes[0] as FakeEl | undefined)?.namespace).toBe("http://www.w3.org/2000/svg");
    expect(div?.namespace).toBeUndefined();
  });

  it("assigns text as text: markup in a word stays words", () => {
    const { parent } = drawn([{ t: "div", c: ["<img src=x onerror=steal()>"] }]);
    expect(parent.descendants()).toHaveLength(1);
    expect(parent.textContent).toBe("<img src=x onerror=steal()>");
  });

  it("makes everything inert but the composer's field, the send button and what holds them", () => {
    const { all, made } = drawn([
      {
        t: "div",
        c: [
          { t: "div", c: ["a message", { t: "button", c: ["Copy"] }] },
          {
            t: "div",
            c: [
              { t: "textarea", a: { "data-paint": "composer" } },
              { t: "div", a: { "data-paint": "send" } },
              { t: "div", c: ["mic"] },
            ],
          },
        ],
      },
    ]);
    const inert = all.filter((each) => each.hasAttribute("inert")).map((each) => each.tagName + (each.getAttribute("data-paint") ?? ""));
    expect((made.live.composer as FakeEl).tagName).toBe("textarea");
    expect((made.live.send as FakeEl).getAttribute("data-paint")).toBe("send");
    expect(inert.sort()).toEqual(["button", "div", "div"]);
    expect(all[0]?.hasAttribute("inert")).toBe(false);
    expect((made.live.composer as FakeEl).hasAttribute("inert")).toBe(false);
  });

  it("takes data-paint=composer only on a textarea, and only the first", () => {
    const { made } = drawn([
      { t: "div", a: { "data-paint": "composer" } },
      { t: "textarea", a: { "data-paint": "composer" } },
      { t: "textarea", a: { "data-paint": "composer" } },
    ]);
    expect(made.live.composer).toBeDefined();
    expect((made.live.composer as FakeEl).tagName).toBe("textarea");
  });

  it("collects the scrollers to scroll to their end", () => {
    const { made } = drawn([
      { t: "div", a: { "data-paint-scroll": "end" } },
      { t: "div", a: { "data-paint-scroll": "start" } },
    ]);
    expect(made.scrollEnds).toHaveLength(1);
  });

  it("refuses a slot over its limits or of a shape that is not a tree", () => {
    expect(() => drawn(Array.from({ length: LIMITS.nodes + 5 }, () => ({ t: "span" })))).toThrow(TooBig);
    const odd = drawn([
      42 as unknown as PaintNode,
      null as unknown as PaintNode,
      { t: 5 } as unknown as PaintNode,
      { t: "div", a: { class: 7 } } as unknown as PaintNode,
    ]);
    expect(odd.all).toHaveLength(1);
  });
});

describe("styles", () => {
  it("keeps plain declarations and drops requests, hooks and imports", () => {
    expect(cleanStyle("color:red;background:url(https://x.example/a.png);width:10px")).toBe("color:red;width:10px");
    expect(cleanStyle("background-image:url(data:image/png;base64,AAAA);height:2px")).toBe("background-image:url(data:image/png;base64,AAAA);height:2px");
    expect(cleanStyle("width:expression(alert(1));left:0")).toBe("left:0");
    expect(cleanStyle("background:url(blob:https://a/1)")).toBe("");
    expect(cleanStyle("behavior:url(x.htc);margin:0")).toBe("margin:0");
    expect(cleanStyle("content:attr(data-x);top:1px")).toBe("top:1px");
    expect(cleanStyle("background:image-set(url(a.png) 1x)")).toBe("");
    // a CSS escape outside a string could spell url( or @import past the checks: the declaration goes
    expect(cleanStyle("background:\\75 rl(https://evil.example/t.gif);top:1px")).toBe("top:1px");
    expect(cleanStyle("background:u\\rl(https://evil.example/t.gif)")).toBe("");
    expect(cleanStyle('x:"abc\r;background:\\75 rl(https://evil.example/t.gif);y:"')).not.toContain("evil.example");
    expect(cleanStyle('x:"abc\f;background:\\75 rl(https://evil.example/t.gif);y:"')).not.toContain("evil.example");
  });

  it("cleans a sheet: no @import, no request off this origin, no script hook", () => {
    const css = cleanSheet(
      '@import url("https://evil.example/x.css");\n@font-face{font-family:Inter;src:url("/assets/inter.woff2")}\n.a{background:url(https://evil.example/t.gif)}\n.b{width:expression(alert(1));color:red}\n.c{background:url(blob:https://x/1)}\n/* note */.d{margin:0}',
    );
    expect(css).not.toContain("@import");
    expect(css).not.toContain("evil.example");
    expect(css).not.toContain("expression");
    expect(css).not.toContain("blob:");
    expect(css).not.toContain("note");
    expect(css).toContain('url("/assets/inter.woff2")');
    expect(css).toContain(".d{margin:0}");
  });

  it("draws no sheet with a CSS escape, a quote or a request it did not write outside a string, and keeps an icon's escaped character in its string", () => {
    for (const bad of [
      ".a{background:\\75 rl(https://evil.example/t.gif)}",
      '@\\69mport "https://evil.example/x.css";',
      ".b{background:u\\72l(/api/me)}",
      // strings holding ; { } around the escape, a quote in a comment, a quote in an unquoted url(
      '.e::before{content:"x;" \\75 rl(https://evil.example/e.png) ";"}',
      '.f{content:"{";background:\\75 rl(https://evil.example/f.png);content:"}"}',
      '.g{/*"*/ background:\\75 rl(https://evil.example/g.png) /*"*/}',
      '.a{content:url(a"b);background:\\75 rl(https://evil.example/t.gif);x:"c)}',
      '.h{x:";content:"\\75 rl(https://evil.example/h.png)"}',
      '.i{background:image-set("https://evil.example/i.png" 1x)}',
      '.j{background:src("https://evil.example/j.png")}',
      '.k{content:"a\\"b"}',
      // a lone carriage return or form feed ends a string for the browser, as a newline does
      '.l{x:"abc\r;background:\\75 rl(https://evil.example/l.gif);y:"}',
      '.m{x:"abc\f;background:\\75 rl(https://evil.example/m.gif);y:"}',
    ]) {
      expect(cleanSheet(`.ok{margin:0}\n${bad}`)).toBe("");
    }
    const icons = cleanSheet('.c:before{content:"\\f101";color:red}\n[dir="rtl"] .d{font-family:"Inter", sans-serif}\n.h{margin:0}');
    expect(icons).toContain('content:"\\f101"');
    expect(icons).toContain('[dir="rtl"]');
    expect(icons).toContain(".h{margin:0}");
    // an escape inside a url() is the url's, which is refused as a path and rewritten
    expect(cleanSheet("@font-face{font-family:Icons;src:url(/assets/a\\2e\\2e/api/me)}")).toBe('@font-face{font-family:Icons;src:url("about:blank")}');
    expect(isPlainSheet('.x{background:url("/assets/a.png")}')).toBe(true);
    expect(isPlainSheet(".x{background:url(/assets/a.png)}")).toBe(false);
  });
});

describe("attributes", () => {
  it("is an allow-list by name", () => {
    expect(keepAttr("div", "onclick", "x")).toBeUndefined();
    expect(keepAttr("div", "ONCLICK", "x")).toBeUndefined();
    expect(keepAttr("div", "href", "/x")).toBeUndefined();
    expect(keepAttr("div", "srcset", "a.png 1x")).toBeUndefined();
    expect(keepAttr("div", "contenteditable", "true")).toBeUndefined();
    expect(keepAttr("div", "aria-labelledby", "x")).toBeUndefined();
    expect(keepAttr("div", "aria-label", "Send")).toBe("Send");
    expect(keepAttr("div", "data-paint", "composer")).toBe("composer");
    expect(keepAttr("div", "data-paint", "Bad Value!")).toBeUndefined();
    expect(keepAttr("div", "data-paint-scroll", "end")).toBe("end");
    expect(keepAttr("div", "data-paintx", "x")).toBeUndefined();
    expect(keepAttr("path", "d", "M0 0")).toBe("M0 0");
    expect(keepAttr("div", "d", "M0 0")).toBeUndefined();
    expect(keepAttr("path", "fill", "url(#a)")).toBe("url(#a)");
    expect(keepAttr("path", "fill", "url(https://x.example/f)")).toBeUndefined();
    expect(keepAttr("path", "fill", "url(/assets/f.svg#a)")).toBeUndefined();
    expect(keepAttr("path", "fill", "#fff")).toBe("#fff");
    expect(keepAttr("img", "src", "data:image/webp;base64,AAAA")).toBeDefined();
    expect(keepAttr("div", "src", "data:image/webp;base64,AAAA")).toBeUndefined();
  });
});

describe("a link, the page's own files and an icon's own references", () => {
  const ORIGIN = "https://app.example";

  it("keeps a link as its element and words, never its address, target or handler", () => {
    const link = el("a", { class: "sn-item", href: "javascript:steal()", target: "_blank", "aria-current": "page", onclick: "x()" }, el("span", {}, "Chat"));
    const tree = captureChildren(root(link));
    expect(tree).toEqual([{ t: "a", a: { class: "sn-item", "aria-current": "page" }, c: [{ t: "span", c: ["Chat"] }] }]);
    const { all } = drawn(tree);
    expect(all.find((each) => each.tagName === "a")?.getAttribute("href")).toBeNull();
  });

  it("names a path of the build's own static files, and nothing else", () => {
    for (const ok of ["/assets/assets/fonts/inter.abc123.woff2", "/_expo/static/js/web/entry-1a2b.js", "/assets/node_modules/expo-symbols/font.ttf"]) {
      expect(assetPath(ok)).toBe(ok);
      expect(assetPath(`${ORIGIN}${ok}`, ORIGIN)).toBe(ok);
    }
    for (const bad of [
      `${ORIGIN}/assets/a.png`, // absolute, with no origin to take off
      "https://evil.example/assets/a.png",
      `${ORIGIN}.evil.example/assets/a.png`,
      "//evil.example/assets/a.png",
      "/assets/../api/me",
      "/assets/%2e%2e/api/me",
      "/assets/.%2e/api/me",
      "/assets/%2E./api/me",
      "/assets/%2f%2e%2e/api/me",
      "/assets/./a.png",
      "/assets/a\\..\\..\\api/me",
      "/assets//evil.example/a.png",
      "/assets/a.png?token=1",
      "/assets/a.png#x",
      "/api/me",
      "/assets",
      "assets/a.png",
      "../assets/a.png",
      "javascript:alert(1)",
      "blob:https://app.example/1",
      "data:image/png;base64,AAAA",
      "/_expo/static",
      "/_expo/other/a.js",
    ]) {
      expect(assetPath(bad, bad.startsWith(ORIGIN) && !bad.includes(".evil") ? undefined : ORIGIN)).toBeUndefined();
    }
    // an origin that merely starts the same is not the origin
    expect(assetPath(`${ORIGIN}.evil.example/assets/a.png`, ORIGIN)).toBeUndefined();
  });

  it("keeps a picture whose source is a file of the build (taken off this origin) and an empty box for any other", () => {
    const own = el("img", { src: `${ORIGIN}/assets/assets/sylo.png`, alt: "Sylo" });
    const relative = el("img", { src: "/assets/assets/relative.png" });
    const api = el("img", { src: `${ORIGIN}/api/photo?id=1` });
    api.rect = { width: 40, height: 40 };
    const other = el("img", { src: "https://cdn.example/assets/a.png" });
    other.rect = { width: 10, height: 10 };
    const queried = el("img", { src: `${ORIGIN}/assets/a.png?x=/api/me` });
    queried.rect = { width: 8, height: 8 };
    const tree = captureChildren(root(own, relative, api, other, queried), ORIGIN);
    expect(tree[0]).toEqual({ t: "img", a: { src: "/assets/assets/sylo.png", alt: "Sylo" } });
    expect(tree[1]).toEqual({ t: "img", a: { src: "/assets/assets/relative.png" } });
    expect(tree[2]).toEqual({ t: "div", a: { style: "width:40px;height:40px;flex-shrink:0" } });
    expect(tree[3]).toEqual({ t: "div", a: { style: "width:10px;height:10px;flex-shrink:0" } });
    expect(tree[4]).toEqual({ t: "div", a: { style: "width:8px;height:8px;flex-shrink:0" } });
    expect(dump(tree)).not.toContain("api/");
    expect(dump(tree)).not.toContain("cdn.example");
    // the drawing's own door takes only the path, never an absolute address, even from a slot that holds one
    const { all } = drawn([
      { t: "img", a: { src: "/assets/assets/sylo.png" } },
      { t: "img", a: { src: `${ORIGIN}/assets/assets/sylo.png` } },
      { t: "img", a: { src: "/api/me" } },
      { t: "img", a: { src: "/assets/a.png?x=1" } },
    ]);
    expect(all.map((each) => each.getAttribute("src"))).toEqual(["/assets/assets/sylo.png", null, null, null]);
  });

  it("keeps a sheet's url() to a file of the build and turns any other into about:blank", () => {
    const css = cleanSheet(
      [
        `@font-face{font-family:Icons;src:url("${ORIGIN}/assets/node_modules/font.abc.ttf") format("truetype")}`,
        `@font-face{font-family:Inter;src:url(/assets/assets/fonts/inter.woff2)}`,
        ".a{background:url(https://evil.example/assets/t.gif)}",
        ".b{background:url(/api/me)}",
        ".c{background:url(/assets/a.png?x=1)}",
        ".d{background:url(//evil.example/assets/t.gif)}",
        `.e{background:url("${ORIGIN}.evil.example/assets/t.gif")}`,
        ".f{mask:url(#m)}",
      ].join("\n"),
      ORIGIN,
    );
    expect(css).toContain('url("/assets/node_modules/font.abc.ttf")');
    expect(css).toContain('url("/assets/assets/fonts/inter.woff2")');
    expect(css).toContain('url("#m")');
    expect(css).not.toContain("evil.example");
    expect(css).not.toContain("/api/me");
    expect(css).not.toContain("x=1");
    expect(css.match(/about:blank/g)).toHaveLength(5);
    // drawn without the origin: an absolute address of the page's own is not a path either
    expect(cleanSheet(`.a{background:url("${ORIGIN}/assets/a.png")}`)).toContain("about:blank");
  });

  it("keeps an inline style's url() to a file of the build, a fragment or a data: image", () => {
    expect(cleanStyle(`background-image:url(${ORIGIN}/assets/a.png)`, ORIGIN)).toBe('background-image:url("/assets/a.png")');
    expect(cleanStyle("background-image:url(/assets/a.png)")).toBe("background-image:url(/assets/a.png)");
    expect(cleanStyle("fill:url(#sn-ink-1)")).toBe("fill:url(#sn-ink-1)");
    expect(cleanStyle("background-image:url(/api/me)")).toBe("");
    expect(cleanStyle(`background-image:url(${ORIGIN}/assets/a.png)`)).toBe("");
    expect(cleanStyle("background-image:url(/assets/a.png?x=1)")).toBe("");
    expect(cleanStyle("background-image:url(//evil.example/assets/a.png)")).toBe("");
  });

  it("keeps an icon's gradients, masks and clip paths with their ids, spelled as SVG spells them, and only a url(#id) to them", () => {
    const svg = (...kids: FakeEl[]) => el("svg", { viewBox: "0 0 24 24", width: "24", height: "24" }, ...kids);
    const icon = svg(
      el(
        "defs",
        {},
        el(
          "linearGradient",
          { id: "g1", gradientUnits: "userSpaceOnUse", x1: "0", y1: "0", x2: "24", y2: "24" },
          el("stop", { offset: "0", style: "stop-color:var(--a)" }),
        ),
        el("mask", { id: "m1", maskUnits: "userSpaceOnUse", width: "24", height: "24" }, el("rect", { width: "24", height: "24", fill: "#fff" })),
        el("clipPath", { id: "c1", clipPathUnits: "userSpaceOnUse" }, el("rect", { width: "24", height: "9" })),
      ),
      el("path", { d: "M0 0L1 1", mask: "url(#m1)", "clip-path": "url(#c1)", fill: "url(#g1)" }),
      el("path", { d: "M0 0L1 1", mask: "url(https://evil.example/m.svg#m)", "clip-path": "url(/api/me#c)", fill: "url(https://evil.example/g)" }),
      el("use", { href: "#m1" }),
      el("filter", { id: "f1" }),
    );
    const tree = captureChildren(root(icon), ORIGIN);
    const text = dump(tree);
    expect(text).toContain('"id":"g1"');
    expect(text).toContain('"mask":"url(#m1)"');
    expect(text).not.toContain("evil.example");
    expect(text).not.toContain("/api/me");
    expect(text).not.toContain('"use"');
    expect(text).not.toContain('"filter"');
    const { parent } = drawn(tree);
    const made = parent.descendants();
    const gradient = made.find((each) => each.tagName.toLowerCase() === "lineargradient");
    expect(gradient?.tagName).toBe("linearGradient");
    expect(gradient?.getAttribute("gradientUnits")).toBe("userSpaceOnUse");
    expect(gradient?.getAttribute("id")).toBe("g1");
    expect(made.find((each) => each.tagName === "clipPath")?.getAttribute("clipPathUnits")).toBe("userSpaceOnUse");
    expect(made.find((each) => each.tagName === "svg")?.getAttribute("viewBox")).toBe("0 0 24 24");
  });

  it("keeps an id only on a gradient, mask or clip path, and only a plain one", () => {
    expect(keepAttr("div", "id", "a")).toBeUndefined();
    expect(keepAttr("path", "id", "a")).toBeUndefined();
    expect(keepAttr("mask", "id", "a")).toBe("a");
    expect(keepAttr("lineargradient", "id", "g-1_x")).toBe("g-1_x");
    expect(keepAttr("clippath", "id", "a b")).toBeUndefined();
    expect(keepAttr("mask", "id", 'a"><script>')).toBeUndefined();
    expect(keepAttr("path", "mask", "url(#a)")).toBe("url(#a)");
    expect(keepAttr("path", "mask", "url(/assets/a.svg#a)")).toBeUndefined();
    expect(keepAttr("div", "mask", "url(#a)")).toBeUndefined();
  });

  it("keeps the state flags the page's own sheets select on, as short plain words, and never a stage mark or a secret mark", () => {
    const pill = el("div", { class: "sn-pill", "data-visible": "false", "data-tier": "tonal", "data-sylo-face": "light" });
    const odd = el("div", { "data-bad": 'a"><script>x</script>', "data-long": "x".repeat(65), "data-url": "https://x.example/a", "data-Paint-x": "no" });
    const tree = captureChildren(root(pill, odd));
    expect(tree[0]).toEqual({ t: "div", a: { class: "sn-pill", "data-visible": "false", "data-tier": "tonal", "data-sylo-face": "light" } });
    expect(tree[1]).toEqual({ t: "div" });
    expect(keepAttr("div", "data-paint-other", "x")).toBeUndefined();
    expect(keepAttr("div", "data-no-paint", "")).toBeUndefined();
    expect(keepAttr("div", "data-", "x")).toBeUndefined();
    expect(keepAttr("div", "data-X!", "x")).toBeUndefined();
    const { all } = drawn(tree);
    expect(all[0]?.getAttribute("data-visible")).toBe("false");
  });

  it("keeps a gradient's stops and the masks and clip paths of an icon, which have no box of their own, and drops a hidden tab's elements all the same", () => {
    const stop = el("stop", { offset: "0", style: "stop-color:red" });
    stop.visible = false;
    const gradient = el("linearGradient", { id: "g" }, stop);
    gradient.visible = false;
    const hidden = el("div", {}, "hidden tab");
    hidden.visible = false;
    const tree = captureChildren(root(el("svg", { viewBox: "0 0 1 1" }, el("defs", {}, gradient)), hidden));
    const text = dump(tree);
    expect(text).toContain('"t":"stop"');
    expect(text).toContain("stop-color:red");
    expect(text).not.toContain("hidden tab");
  });

  it("marks only an element that has scrolled to its end: a box that cannot scroll is no scroller", () => {
    const glyph = el("div", {}, "x");
    glyph.scrollHeight = 20;
    glyph.clientHeight = 18;
    glyph.scrollTop = 0;
    expect(JSON.stringify(captureChildren(root(glyph)))).not.toContain("data-paint-scroll");
  });
});
