/**
 * The thumbnailer's host document: the one place a page's markup is turned into a small picture of the page. It runs in a document of its own that
 * is never shown (the web's hidden `sandbox="allow-scripts"` frame at /thumb-frame, apps/app/public/thumb-frame.html; a hidden Expo DOM WebView on
 * iOS and Android), and the page itself is only DATA to it:
 *
 *   markup  --DOMParser (inert: no script runs, nothing loads)-->  a tree  --strip script, frames, links, every address that is not data:-->
 *   serialised  --as the body of an SVG `<foreignObject>` in an <img> (static image mode: no script, no network, no navigation)-->  a canvas
 *   --toDataURL-->  one small JPEG, posted back once.
 *
 * The page is never given to a live frame, so none of its scripts run and none of its resources load: a page that draws itself with script shows
 * what its markup holds. A browser that taints the canvas for such an image answers `{ ok: false }` and the tile keeps its designed face (Chrome and
 * WebKit, run headless, do not taint it). The host takes ONE job (the web: one message from its parent; native: the job is in the document) and posts ONE message.
 *
 *   THUMB_SCRIPT               // the host's script, a string (Hermes' Function.toString is bytecode, so it can not be written as a function)
 *   THUMB_HOST                 // the web's host page: what apps/app/public/thumb-frame.html holds, byte for byte (a test keeps them the same)
 *   thumbHostDocument(job)     // the native host: the same script with its one job in the document
 *   THUMB_HEADER_POLICY        // the web host's response policy (public/_headers)
 */

import { THUMB_MAX_PIXELS, THUMB_MAX_SIDE } from "./pixel-cap";

/** What is drawn: the page at this many CSS pixels square, kept at this many pixels (a tile is at most ~200 pt, 3x on a phone: 384 is sharp enough). */
export const THUMB_VIEW = 960;
export const THUMB_OUT = 384;
/** The most markup a thumbnail takes (the first screen is at the top of a page; the rest is cut, and the parser reads what is left). */
export const THUMB_SOURCE_MAX = 300_000;
/** The most an SVG's text or a picture's data: address the host takes (it can not cut either: a larger one is drawn the plain way, by the tile itself). */
export const THUMB_ASSET_MAX = 700_000;
/** What a job draws: a page (markup, parsed and drawn), a drawing (an SVG's text) or a picture (a `data:image/` address). All three leave through the same fit and the same small JPEG. */
export type ThumbKind = "page" | "svg" | "image";
/** The one job the host takes. */
export type ThumbJob = { id: string; kind?: ThumbKind; source: string };
/** How long a job may run before it is answered as failed. */
export const THUMB_TIMEOUT_MS = 12_000;

/** The host's policy: its own inline script, pictures from data: only, nothing from the network, no frames, no forms, no base. */
export const THUMB_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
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
export const THUMB_HEADER_POLICY = `sandbox allow-scripts; ${THUMB_POLICY}; frame-ancestors 'self'`;

/**
 * Which drawing the renderer makes. A number that goes up with any change to THUMB_SCRIPT's output: a thumbnail kept by a lower one is drawn again (it is
 * in `thumbKey`), so no change to the renderer needs a cache to be wiped by hand. host.test.ts fails when the script changes and this does not.
 */
export const THUMB_RENDERER = 4;

/** How big the first screen is looked at to find where the page's content is (half the size drawn: the box needs no more). */
export const THUMB_PROBE = 480;

/**
 * Where a page's content is on its first screen, found from the pixels (the page is only data here, so there is no layout to ask): the box that holds
 * everything that is not the colour the screen's edge is. `fitBox(rgba, w, h)` answers `{ x, y, w, h, bg }` (in those pixels) for a page whose content
 * is smaller than its screen in both directions, so the tile can scale it to fit and centre it, and `null` for every page that fills its screen (its
 * content reaches nine tenths of the way across or down, its edge is not one colour, or it holds nothing). A small icon is the case this exists for, so
 * no size is too small. It is a string of plain
 * script (no regular expression, nothing to escape) so the host runs it and a test runs the same text.
 */
export const THUMB_FIT = `
function fitBox(data, w, h) {
  var counts = {}, best = null, bestN = 0, edge = 0;
  function note(x, y) {
    var i = (y * w + x) * 4;
    var key = (data[i] >> 3) + "," + (data[i + 1] >> 3) + "," + (data[i + 2] >> 3);
    var e = counts[key];
    if (!e) { e = counts[key] = { n: 0, c: [data[i], data[i + 1], data[i + 2]] }; }
    e.n += 1;
    edge += 1;
    if (e.n > bestN) { bestN = e.n; best = e; }
  }
  var x, y;
  for (x = 0; x < w; x++) { note(x, 0); note(x, h - 1); }
  for (y = 1; y < h - 1; y++) { note(0, y); note(w - 1, y); }
  if (best === null || bestN < edge * 0.6) { return null; }
  var bg = best.c, minX = w, minY = h, maxX = -1, maxY = -1;
  for (y = 0; y < h; y++) {
    for (x = 0; x < w; x++) {
      var i = (y * w + x) * 4;
      var d = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
      if (d > 48) {
        if (x < minX) { minX = x; }
        if (x > maxX) { maxX = x; }
        if (y < minY) { minY = y; }
        if (y > maxY) { maxY = y; }
      }
    }
  }
  if (maxX < 0) { return null; }
  var bw = maxX - minX + 1, bh = maxY - minY + 1;
  if (bw >= w * 0.9 || bh >= h * 0.9) { return null; }
  return { x: minX, y: minY, w: bw, h: bh, bg: bg };
}
`;

/**
 * What a picture says it is, read from its header before anything decodes it (the same reading as ./pixel-cap.ts, written in plain script so the host runs it
 * and a test holds the two to the same answers). A page's markup can hold pictures of its own as `data:image/` addresses, and a PNG, GIF or WebP of a few
 * kilobytes can declare tens of thousands of pixels a side: the host drops any that is over the cap, or whose header it can not read, before it hands the
 * page to a decoder. `imageSize(bytes)` answers `{ width, height }` or null; `sizeOk(size)` is the cap; `dataImageOk(address)` decides one `data:image/` address
 * (a picture by its header, a drawing by the size its root declares); `svgOk(text)` is the drawing's; `capAddresses(text)` swaps the addresses that fail for
 * an empty one. It reads bytes only: nothing in it parses markup, evaluates or loads.
 */
export const THUMB_PIXELS = String.raw`
var MAX_SIDE = ${THUMB_MAX_SIDE};
var MAX_PIXELS = ${THUMB_MAX_PIXELS};
function u16le(b, i) { return (b[i] || 0) | ((b[i + 1] || 0) << 8); }
function u24le(b, i) { return u16le(b, i) | ((b[i + 2] || 0) << 16); }
function u16be(b, i) { return ((b[i] || 0) << 8) | (b[i + 1] || 0); }
function u32be(b, i) { return u16be(b, i) * 65536 + u16be(b, i + 2); }
function u32le(b, i) { return u16le(b, i) + u16le(b, i + 2) * 65536; }
function tag(b, i, text) { for (var k = 0; k < text.length; k++) { if (b[i + k] !== text.charCodeAt(k)) { return false; } } return true; }
function jpegSize(b) {
  var at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 255) { return null; }
    var marker = b[at + 1] || 0;
    if (marker === 255) { at += 1; continue; }
    if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) { return { width: u16be(b, at + 7), height: u16be(b, at + 5) }; }
    if (marker === 216 || marker === 1 || (marker >= 208 && marker <= 215)) { at += 2; continue; }
    at += 2 + u16be(b, at + 2);
  }
  return null;
}
function webpSize(b) {
  if (!tag(b, 8, "WEBP")) { return null; }
  if (tag(b, 12, "VP8X")) { return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 }; }
  if (tag(b, 12, "VP8L")) {
    if (b[20] !== 47) { return null; }
    var bits = u32le(b, 21);
    return { width: (bits & 16383) + 1, height: ((bits >>> 14) & 16383) + 1 };
  }
  if (tag(b, 12, "VP8 ") && b[23] === 157 && b[24] === 1 && b[25] === 42) { return { width: u16le(b, 26) & 16383, height: u16le(b, 28) & 16383 }; }
  return null;
}
function bmpSize(b) {
  var header = u32le(b, 14);
  if (header === 12) { return { width: u16le(b, 18), height: u16le(b, 20) }; }
  if (header < 40) { return null; }
  return { width: u32le(b, 18) | 0, height: Math.abs(u32le(b, 22) | 0) };
}
function avifSize(b) {
  var end = Math.min(b.length - 12, 65536);
  for (var at = 8; at < end; at++) { if (tag(b, at, "ispe")) { return { width: u32be(b, at + 8), height: u32be(b, at + 12) }; } }
  return null;
}
function imageSize(b) {
  if (b[0] === 137 && b[1] === 80) { return tag(b, 12, "IHDR") ? { width: u32be(b, 16), height: u32be(b, 20) } : null; }
  if (b[0] === 255 && b[1] === 216) { return jpegSize(b); }
  if (b[0] === 71 && b[1] === 73) { return tag(b, 0, "GIF8") ? { width: u16le(b, 6), height: u16le(b, 8) } : null; }
  if (b[0] === 82 && b[1] === 73) { return webpSize(b); }
  if (b[0] === 66 && b[1] === 77) { return bmpSize(b); }
  if (tag(b, 4, "ftyp")) { return avifSize(b); }
  return null;
}
function sizeOk(s) {
  return !!s && s.width > 0 && s.height > 0 && s.width <= MAX_SIDE && s.height <= MAX_SIDE && s.width * s.height <= MAX_PIXELS;
}
var UNIT_PX = { "": 1, px: 1, pt: 4 / 3, pc: 16, "in": 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, em: 16, rem: 16, ex: 8 };
function lengthPx(value) {
  var m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(value || "");
  var unit = m ? m[2].toLowerCase() : "%";
  if (!m || unit === "%" || !Object.prototype.hasOwnProperty.call(UNIT_PX, unit)) { return 0; }
  return Math.abs(Number(m[1])) * UNIT_PX[unit];
}
function svgOk(text) {
  var root = /<svg\b([^>]*)>/i.exec(text);
  var attrs = root ? root[1] : "";
  function read(name) {
    var m = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(attrs);
    return m ? (m[1] !== undefined ? m[1] : m[2]) : undefined;
  }
  var w = lengthPx(read("width")), h = lengthPx(read("height"));
  return w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_PIXELS;
}
function bytesOf(b64) {
  try {
    var text = atob(b64.replace(/\s+/g, ""));
    var out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) { out[i] = text.charCodeAt(i); }
    return out;
  } catch (e) { return null; }
}
function dataImageOk(address) {
  var comma = address.indexOf(",");
  if (comma < 0) { return false; }
  var head = address.slice(5, comma).toLowerCase();
  var body = address.slice(comma + 1);
  var b64 = /;base64$/.test(head);
  try { body = decodeURIComponent(body); } catch (e) { /* taken as it is */ }
  if (head.split(";")[0] === "image/svg+xml") {
    var bytes = b64 ? bytesOf(body) : null;
    var text = b64 ? (bytes ? new TextDecoder().decode(bytes) : null) : body;
    return text !== null && svgOk(text);
  }
  if (!b64) { return false; }
  var raw = bytesOf(body);
  return !!raw && sizeOk(imageSize(raw));
}
function capAddresses(text) {
  return String(text).replace(/data:image\/[^\s"')]*/gi, function (address) { return dataImageOk(address) ? address : "data:,"; });
}
function addressesOk(text) {
  var found = String(text).match(/data:image\/[^\s"')]*/gi) || [];
  for (var i = 0; i < found.length; i++) { if (!dataImageOk(found[i])) { return false; } }
  return true;
}
`;

/** The elements a thumbnail never keeps: they run, load, navigate or hold other documents. */
const REMOVE = "script,noscript,iframe,frame,frameset,object,embed,applet,link,meta,base,title,template,audio,video,source,track,portal,dialog,form";

/** The attributes that hold an address: kept only when it is a picture held in the markup (`data:image/`) or a place in the page (`#`). */
const ADDRESSES = "src,srcset,href,xlink:href,poster,action,formaction,data,background,ping,longdesc,cite,manifest,icon,usemap";

export const THUMB_SCRIPT = `
(function () {
  var VIEW = ${THUMB_VIEW};
  var OUT = ${THUMB_OUT};
  var PROBE = ${THUMB_PROBE};
  var MAGNIFY = 16;
  var REMOVE = ${JSON.stringify(REMOVE)};
  var ADDRESSES = ${JSON.stringify(ADDRESSES)}.split(",");
  var done = false;
  function post(message) {
    if (done) { return; }
    done = true;
    try {
      if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === "function") {
        window.ReactNativeWebView.postMessage(JSON.stringify(message));
      } else if (parent && parent !== window) {
        parent.postMessage(message, "*");
      }
    } catch (e) { /* nobody to tell */ }
  }
  function safeCss(text) {
    return capAddresses(String(text)
      .replace(/@import[^;]*;?/gi, "")
      .replace(/image-set\\([^)]*\\)/gi, "none")
      .replace(/url\\(\\s*(?!['"]?(?:data:image\\/|#))[^)]*\\)/gi, "none"));
  }
  function clean(doc) {
    var gone = doc.querySelectorAll(REMOVE);
    for (var i = 0; i < gone.length; i++) { gone[i].remove(); }
    var all = doc.querySelectorAll("*");
    for (var j = 0; j < all.length; j++) {
      var el = all[j];
      if (el.localName === "style") { el.textContent = safeCss(el.textContent || ""); }
      var names = el.getAttributeNames();
      for (var k = 0; k < names.length; k++) {
        var name = names[k];
        var lower = name.toLowerCase();
        var value = el.getAttribute(name) || "";
        if (lower.indexOf("on") === 0) { el.removeAttribute(name); continue; }
        if (lower === "style") { el.setAttribute(name, safeCss(value)); continue; }
        if (ADDRESSES.indexOf(lower) >= 0 && (!/^\\s*(?:data:image\\/|#)/i.test(value) || !addressesOk(value))) { el.removeAttribute(name); }
      }
    }
  }
  var BACKGROUND = ["background-color", "background-image", "background-repeat", "background-position", "background-size", "background-origin", "background-clip"];
  function only(selector, tag) {
    var parts = selector.split(",");
    for (var i = 0; i < parts.length; i++) { if (parts[i].replace(/\\s+/g, "").toLowerCase() === tag) { return true; } }
    return false;
  }
  /** What the body paints behind the page: a root without a background of its own takes the body's (CSS 2, 14.2), which a body in a frame would not. */
  function backgroundOf(doc) {
    var own = {}, body = {}, htmlHas = false, bodyHas = false;
    function take(style, into) {
      var any = false;
      for (var i = 0; i < BACKGROUND.length; i++) {
        var value = style.getPropertyValue(BACKGROUND[i]);
        if (value) { into[BACKGROUND[i]] = value; any = true; }
      }
      return any;
    }
    try {
      for (var s = 0; s < doc.styleSheets.length; s++) {
        var rules = doc.styleSheets[s].cssRules || [];
        for (var r = 0; r < rules.length; r++) {
          var rule = rules[r];
          if (rule.type !== 1) { continue; }
          if (only(rule.selectorText, "html") && take(rule.style, own)) { htmlHas = true; }
          if (only(rule.selectorText, "body") && take(rule.style, body)) { bodyHas = true; }
        }
      }
      if (doc.body && doc.body.getAttribute("style") && take(doc.body.style, body)) { bodyHas = true; }
      if (doc.documentElement.getAttribute("style") && take(doc.documentElement.style, own)) { htmlHas = true; }
    } catch (e) { return ""; }
    if (htmlHas || !bodyHas) { return ""; }
    var css = "";
    for (var name in body) { css += name + ":" + body[name] + ";"; }
    return css;
  }
  ${THUMB_FIT}
  ${THUMB_PIXELS}
  /** Where the content is on the first screen, in the page's own pixels, or null (it fills the screen, or the picture can not be read back). */
  function contentOf(img, lay) {
    try {
      var probe = document.createElement("canvas");
      probe.width = PROBE;
      probe.height = PROBE;
      var pctx = probe.getContext("2d");
      pctx.fillStyle = "#fff";
      pctx.fillRect(0, 0, PROBE, PROBE);
      var q = PROBE / VIEW;
      pctx.drawImage(img, lay.x * q, lay.y * q, lay.w * q, lay.h * q);
      var box = fitBox(pctx.getImageData(0, 0, PROBE, PROBE).data, PROBE, PROBE);
      if (!box) { return null; }
      var k = VIEW / PROBE;
      var pad = Math.max(4, Math.round(Math.max(box.w, box.h) * k * 0.06));
      // not cut at the screen's edge: a glyph in a corner is centred like any other (what lies beyond the screen is the page's own colour)
      var x0 = Math.round(box.x * k) - pad, y0 = Math.round(box.y * k) - pad;
      var x1 = Math.round((box.x + box.w) * k) + pad, y1 = Math.round((box.y + box.h) * k) + pad;
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, bg: box.bg };
    } catch (e) { return null; }
  }
  /** A drawing is laid on the page's screen as an inline SVG at the top left, the way a page would hold it: whatever size it gives itself (none, a percentage, a few pixels) the pixels say where its content is. */
  function drawingPage(svg) {
    return '<!doctype html><html><head></head><body style="margin:0"><div style="width:' + VIEW + 'px;height:' + VIEW + 'px">' + svg + "</div></body></html>";
  }
  /** A page is its markup, serialised into a picture of a screen VIEW pixels square. */
  function pageSource(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    clean(doc);
    var root = doc.documentElement;
    var head = doc.head || root.insertBefore(doc.createElement("head"), root.firstChild);
    var frame = doc.createElement("style");
    // under the page's own rules: its first screen is a window of VIEW pixels, and a body without a height still fills it
    var back = backgroundOf(doc);
    frame.textContent = "html{width:" + VIEW + "px;height:" + VIEW + "px;overflow:hidden;background:#fff;" + back + "}body{min-height:" + VIEW + "px}";
    head.insertBefore(frame, head.firstChild);
    if (back) {
      // painted once, on the root, as the page's own frame would: the body itself draws none
      var late = doc.createElement("style");
      late.textContent = "body{background:none !important}";
      head.appendChild(late);
    }
    var markup = new XMLSerializer().serializeToString(root);
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + VIEW + '" height="' + VIEW + '"><foreignObject x="0" y="0" width="' + VIEW + '" height="' + VIEW + '">' + markup + "</foreignObject></svg>";
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }
  /** Where the picture sits on the screen of VIEW pixels: a page or a drawing is the screen; a raster picture is its own shape, as large as the screen takes, centred. */
  function layoutOf(img, kind) {
    var nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
    if (kind !== "image" || nw <= 0 || nh <= 0) { return { x: 0, y: 0, w: VIEW, h: VIEW }; }
    var s = Math.min(VIEW / nw, VIEW / nh);
    return { x: (VIEW - nw * s) / 2, y: (VIEW - nh * s) / 2, w: nw * s, h: nh * s };
  }
  function render(job) {
    var kind = job.kind === "svg" || job.kind === "image" ? job.kind : "page";
    var source = typeof job.source === "string" ? job.source : typeof job.html === "string" ? job.html : "";
    var src;
    if (kind === "page") {
      src = pageSource(source);
    } else if (kind === "svg") {
      // the size it declares is read from its text before it is laid out
      if (!svgOk(source)) { throw new Error("size"); }
      src = pageSource(drawingPage(source));
    } else {
      if (source.indexOf("data:image/") !== 0) { throw new Error("address"); }
      // the size it declares is read from its header before a decoder is given it
      if (!dataImageOk(source)) { throw new Error("size"); }
      src = source;
    }
    var img = new Image();
    img.onload = function () {
      try {
        var canvas = document.createElement("canvas");
        canvas.width = OUT;
        canvas.height = OUT;
        var ctx = canvas.getContext("2d");
        var lay = layoutOf(img, kind);
        var at = contentOf(img, lay);
        if (at) {
          // content smaller than its screen: its box is scaled to fit the tile and centred, on the colour the page is
          var scale = Math.min(OUT / at.w, OUT / at.h, MAGNIFY);
          ctx.fillStyle = "rgb(" + at.bg[0] + "," + at.bg[1] + "," + at.bg[2] + ")";
          ctx.fillRect(0, 0, OUT, OUT);
          ctx.setTransform(scale, 0, 0, scale, (OUT - at.w * scale) / 2 - at.x * scale, (OUT - at.h * scale) / 2 - at.y * scale);
          ctx.drawImage(img, lay.x, lay.y, lay.w, lay.h);
        } else {
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, OUT, OUT);
          if (kind === "image" && img.naturalWidth > 0 && img.naturalHeight > 0) {
            // a picture that fills its tile: covered from the top, as a photograph is
            var c = Math.max(OUT / img.naturalWidth, OUT / img.naturalHeight);
            ctx.drawImage(img, (OUT - img.naturalWidth * c) / 2, 0, img.naturalWidth * c, img.naturalHeight * c);
          } else {
            var q = OUT / VIEW;
            ctx.drawImage(img, lay.x * q, lay.y * q, lay.w * q, lay.h * q);
          }
        }
        post({ id: job.id, ok: true, uri: canvas.toDataURL("image/jpeg", 0.8) });
      } catch (e) {
        post({ id: job.id, ok: false, why: "canvas" });
      }
    };
    img.onerror = function () { post({ id: job.id, ok: false, why: "image" }); };
    img.src = src;
    setTimeout(function () { post({ id: job.id, ok: false, why: "time" }); }, ${THUMB_TIMEOUT_MS});
  }
  function take(job) {
    try { render(job); } catch (e) { post({ id: job && job.id, ok: false, why: "parse" }); }
  }
  if (window.__SYLO_THUMB__) {
    take(window.__SYLO_THUMB__);
  } else {
    addEventListener("message", function once(event) {
      var data = event.data;
      if (event.source !== parent || parent === window || !data || (typeof data.source !== "string" && typeof data.html !== "string")) { return; }
      removeEventListener("message", once);
      take(data);
    });
    try { parent.postMessage({ ready: true }, "*"); } catch (e) { /* no parent */ }
  }
})();
`;

const HOST_HEAD = [
  "<!doctype html>",
  '<html lang="en"><head><meta charset="utf-8">',
  `<meta http-equiv="Content-Security-Policy" content="${THUMB_POLICY}">`,
  '<meta http-equiv="x-dns-prefetch-control" content="off">',
  '<meta name="referrer" content="no-referrer">',
  "</head><body>",
].join("");

/** The web's host page, byte for byte what apps/app/public/thumb-frame.html holds. It says `{ ready: true }` once, takes one job `{ id, kind, source }` from the app that framed it, and answers `{ id, ok, uri }`. */
export const THUMB_HOST = `${HOST_HEAD}<script>${THUMB_SCRIPT}</script></body></html>\n`;

/** A string as a script's literal that no markup can close: `<`, `>` and `&` leave as escapes, as do the two line separators a script's string may not hold. */
export function scriptLiteral(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** What the host is handed of a source: a page is cut to what its first screen needs; a drawing or a picture is whole or not at all. */
export function jobSource(kind: ThumbKind | undefined, source: string): string {
  if (kind === undefined || kind === "page") return source.slice(0, THUMB_SOURCE_MAX);
  return source.length <= THUMB_ASSET_MAX ? source : "";
}

/** The native host: the same script, with its one job already in the document (no message to be handed it). */
export function thumbHostDocument(job: ThumbJob): string {
  return `${HOST_HEAD}<script>window.__SYLO_THUMB__=${scriptLiteral({ id: job.id, kind: job.kind ?? "page", source: jobSource(job.kind, job.source) })};</script><script>${THUMB_SCRIPT}</script></body></html>`;
}
