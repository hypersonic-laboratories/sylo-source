// `extract` against a real Chrome (the browser-box spec, rule 198), on local pages that stand for what a model meets: a long list, rows beside password, code and card fields,
// links a person was emailed, and a page whose own script overrides the DOM's methods and records every focus, click, scroll and DOM change. It runs only when asked, with
// SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: one headless Chrome with a profile in a temporary directory and one local server.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBoxExtract } from "@sylo/protocol/box/extract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp, type CdpEvent } from "./cdp.ts";
import { filledValues } from "./wipe.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;

const LIST = `<!doctype html><title>list</title><body><ul>${Array.from(
  { length: 300 },
  (_, at) => `<li class="item"><a class="t" href="/p/${at + 1}">Item ${at + 1}</a> <span class="price">$${at + 1}.00</span></li>`,
).join("")}</ul>`;

// Every kind of row a model may ask for: plain ones, and ones that hold a field a person fills.
const MIXED = `<!doctype html><title>mixed</title><body><ul>
<li class="r">plain one <a href="/one">One</a></li>
<li class="r">with password <input type="password" value="hunter2hunter2"> <span>pw row</span></li>
<li class="r">with echo <input name="q" value="typedvalue99"> <span>echo row</span></li>
<li class="r">with code <div role="textbox" contenteditable="true" aria-label="Verification code">123456</div> <span>code row</span></li>
<li class="r">with note <textarea>private note</textarea> <span>note row</span></li>
<li class="r">with pick <select><option>chosen</option></select> <span>pick row</span></li>
<li class="r">links <a class="m" href="https://app.example.com/auth/verify?token=aaaaaaaaaaaaaaaa">Magic</a> <a class="g" href="https://accounts.google.com/signin/v2">Google</a>
 <a class="s" href="/ok?x=1#top">Fine</a> <a class="j" href="javascript:void(0)">Js</a> <a class="u" href="https://bob:secret@example.com/">Creds</a></li>
<li class="r">when <time datetime="2026-01-02T03:04:05Z">Jan 2</time> <img class="pic" alt="A cat" title="Cat title"> <button aria-label="Close it">x</button></li>
</ul>
<input class="own" value="selfvalue77"><div class="own">own div</div>
<form class="loose"><input name="a" value="v1"><span class="inform">in form</span></form>`;

// A row that holds text a person never sees: a script, a style, a template, a hidden element, beside the words they do.
const UNSEEN = `<!doctype html><title>unseen</title><body><ul>
<li class="r">shown words <script>var csrf = "tok_live_9f8e7d6c5b4a";</script><style>.x{color:red}</style><template>in a template</template><span hidden>hidden span</span><b>bold</b></li>
<li class="r"><script>var session = "abcdef0123456789";</script></li>
</ul>`;

// A page that does everything a hostile one could against a reader: it replaces the DOM's query methods and the text getter, names forms and images after methods
// (document.querySelectorAll is then the form), and records every event, DOM change and request it can see.
const HOSTILE = `<!doctype html><title>hostile</title><body>
<form name="querySelectorAll"></form><img name="querySelector"><form id="f"><input name="getAttribute"><input name="querySelectorAll"></form>
<ul><li class="r">alpha <a href="/a">A</a></li><li class="r">beta <a href="/b">B</a></li></ul>
<script>
const log = (window.__log = []);
Element.prototype.querySelectorAll = () => [];
Element.prototype.querySelector = () => null;
Element.prototype.getAttribute = () => 'HACKED';
Element.prototype.contains = () => true;
Document.prototype.querySelectorAll = () => [];
Node.prototype.contains = () => true;
Object.defineProperty(Node.prototype, 'textContent', { get() { return 'HACKED'; }, configurable: true });
new MutationObserver((records) => log.push(['mutation', records.length])).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
for (const type of ['focus', 'blur', 'focusin', 'focusout', 'click', 'mousedown', 'mouseover', 'scroll', 'input', 'change', 'keydown', 'select', 'selectionchange', 'resize', 'visibilitychange']) {
  addEventListener(type, () => log.push([type]), true);
  document.addEventListener(type, () => log.push([type]), true);
}
window.fetch = (...args) => { log.push(['fetch']); return Promise.reject(new Error('no')); };
const open = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (...args) { log.push(['xhr']); return open.apply(this, args); };
</script>`;

let chrome: ReturnType<typeof spawn> | undefined;
let dir = "";
let server: Server | undefined;
let driver: BrowserDriver;
let cdp: Cdp;
let base = "";
const requests: string[] = [];
const events: CdpEvent[] = [];

let next = 0;
function call(op: string, args: Record<string, unknown>) {
  next += 1;
  return { callId: `c${next}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 39 } as never;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(CHROME === undefined)("extracting rows from a page, in a real Chrome", () => {
  beforeAll(async () => {
    const pages: Record<string, string> = { "/list": LIST, "/mixed": MIXED, "/hostile": HOSTILE, "/unseen": UNSEEN };
    server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      requests.push(path);
      res.writeHead(pages[path] === undefined ? 404 : 200, { "content-type": "text/html" }).end(pages[path] ?? "");
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server?.address() as { port: number } | null)?.port ?? 0;
    base = `http://127.0.0.1:${port}`;
    dir = mkdtempSync(join(tmpdir(), "extract-chrome-"));
    chrome = spawn(
      CHROME ?? "",
      [
        "--headless=new",
        `--user-data-dir=${dir}/profile`,
        "--use-mock-keychain",
        "--password-store=basic",
        "--no-first-run",
        "--no-sandbox",
        "--window-size=800,700",
        "--remote-debugging-pipe",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    cdp.on((event) => events.push(event));
    await pause(1500);
    driver = await BrowserDriver.attach(cdp);
  }, 60_000);

  afterAll(async () => {
    const exited = chrome === undefined ? Promise.resolve() : new Promise((resolve) => chrome?.once("exit", resolve));
    chrome?.kill();
    await exited;
    server?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  async function open(path: string): Promise<void> {
    await driver.act(call("open", { url: `${base}${path}` }));
    await pause(600);
  }

  async function extract(args: Record<string, unknown>) {
    const text = await driver.extract(call("extract", args));
    const read = readBoxExtract(text);
    if (read === undefined) {
      throw new Error(`not an extract: ${text.slice(0, 200)}`);
    }
    return { read, text };
  }

  it("reads a list's rows by their selectors, a value for each field, with links made whole", async () => {
    await open("/list");
    const { read } = await extract({ rows: "li.item", fields: ["title=a.t@text", "link=a.t@href", "price=.price@text", "missing=.nothing@text"], limit: 3 });
    expect(read.rows).toEqual([
      ["Item 1", `${base}/p/1`, "$1.00", null],
      ["Item 2", `${base}/p/2`, "$2.00", null],
      ["Item 3", `${base}/p/3`, "$3.00", null],
    ]);
    expect(read.more).toBe(297);
  }, 60_000);

  it("pages a 300-row list by skip, and the pages add up to the list", async () => {
    await open("/list");
    const seen: string[] = [];
    for (let skip = 0; skip < 300; skip += 120) {
      const { read } = await extract({ rows: "li.item", fields: ["title=a.t@text"], skip, limit: 120 });
      seen.push(...read.rows.map((row) => row[0] ?? ""));
      expect(read.more).toBe(Math.max(0, 300 - skip - 120));
    }
    expect(seen).toEqual(Array.from({ length: 300 }, (_, at) => `Item ${at + 1}`));
  }, 60_000);

  it("answers whole rows within 20000 code points and counts the rows it did not write", async () => {
    await open("/list");
    // Each value is the whole row's text, padded by the selector-free field: 12 fields of the same long text make rows too big for 200 of them to fit.
    const fields = Array.from({ length: 12 }, (_, at) => `f${at}=@text`);
    const { read, text } = await extract({ rows: "li.item", fields, limit: 200 });
    expect([...text].length).toBeLessThanOrEqual(20_000);
    expect(read.rows.length).toBeGreaterThan(0);
    expect(read.rows.length).toBeLessThan(200);
    expect(read.rows.length + read.more).toBe(300);
    for (const row of read.rows) {
      expect(row).toHaveLength(12);
    }
  }, 60_000);

  it("leaves out every row that is or holds a password, a code, a note, a choice or a field, and never writes a field's value", async () => {
    await open("/mixed");
    const { read, text } = await extract({ rows: "li.r", fields: ["t=@text"] });
    const texts = read.rows.map((row) => row[0]);
    expect(texts.some((each) => each?.includes("plain one"))).toBe(true);
    for (const left of ["pw row", "echo row", "code row", "note row", "pick row"]) {
      expect(
        texts.some((each) => each?.includes(left)),
        left,
      ).toBe(false);
    }
    for (const secret of ["hunter2hunter2", "typedvalue99", "123456", "private note", "selfvalue77", "v1"]) {
      expect(text, secret).not.toContain(secret);
    }
    // The rows beside them are all written, and the ones left out are counted nowhere.
    expect(read.rows).toHaveLength(3);
  }, 60_000);

  it("leaves out a row that is a field itself, and a field read from inside a form is not a row with one in it", async () => {
    await open("/mixed");
    const own = await extract({ rows: ".own", fields: ["t=@text"] });
    expect(own.read.rows).toEqual([["own div"]]);
    expect(own.text).not.toContain("selfvalue77");
    const inForm = await extract({ rows: ".inform", fields: ["t=@text"] });
    expect(inForm.read.rows).toEqual([["in form"]]);
  }, 60_000);

  it("writes an address the page hides: a sign-in provider's, a link a person is emailed, a script's, one with a password in it", async () => {
    await open("/mixed");
    filledValues.addLink("https://app.example.com/auth/verify?token=aaaaaaaaaaaaaaaa");
    try {
      const { read } = await extract({
        rows: "li.r",
        fields: [
          "magic=a.m@href",
          "google=a.g@href",
          "fine=a.s@href",
          "js=a.j@href",
          "creds=a.u@href",
          "alt=img.pic@alt",
          "title=img.pic@title",
          "label=button@label",
          "when=time@datetime",
        ],
        skip: 1,
      });
      expect(read.rows).toEqual([
        ["(hidden)", "(hidden)", `${base}/ok?x=1#top`, "(hidden)", "(hidden)", null, null, null, null],
        [null, null, null, null, null, "A cat", "Cat title", "Close it", "2026-01-02T03:04:05Z"],
      ]);
    } finally {
      filledValues.forget();
    }
  }, 60_000);

  it("reads the words a person sees in a row, never a script's, a style's, a template's or a hidden element's", async () => {
    await open("/unseen");
    const { read } = await extract({ rows: "li.r", fields: ["text=@text"] });
    expect(read.rows[0]?.[0]).toBe("shown words bold");
    expect(JSON.stringify(read)).not.toMatch(/csrf|tok_live|session|template|hidden span|color/u);
    const scripts = await extract({ rows: "script", fields: ["code=@text"] });
    expect(scripts.read.rows.every((row) => row[0] === "" || row[0] === null)).toBe(true);
  }, 60_000);

  it("reads the page's own rows, whatever its script did to the DOM's methods, and does nothing the page can see", async () => {
    await open("/hostile");
    const session = (await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: await tabTarget(), flatten: true })).sessionId;
    await cdp.send("Network.enable", {}, { sessionId: session });
    await cdp.send("Runtime.evaluate", { expression: "window.__log.length = 0; 0", returnByValue: true }, { sessionId: session });
    // The page's own script sees the lies it told: the same reads in its world find nothing, and a text reads HACKED.
    const own = await cdp.send<{ result: { value: unknown } }>(
      "Runtime.evaluate",
      { expression: "JSON.stringify([Element.prototype.querySelectorAll.call(document.body, 'li').length, document.body.textContent])", returnByValue: true },
      { sessionId: session },
    );
    expect(own.result.value).toBe('[0,"HACKED"]');
    await cdp.send("Runtime.evaluate", { expression: "window.__log.length = 0; 0", returnByValue: true }, { sessionId: session });
    const before = events.length;
    const requestsBefore = requests.length;
    const { read } = await extract({ rows: "li.r", fields: ["t=@text", "href=a@href", "label=a@label"] });
    await pause(400);
    expect(read.rows).toEqual([
      ["alpha A", `${base}/a`, null],
      ["beta B", `${base}/b`, null],
    ]);
    const log = await cdp.send<{ result: { value: unknown } }>(
      "Runtime.evaluate",
      { expression: "JSON.stringify(window.__log)", returnByValue: true },
      { sessionId: session },
    );
    expect(log.result.value).toBe("[]");
    const network = events.slice(before).filter((event) => event.sessionId === session && event.method.startsWith("Network."));
    expect(network.map((event) => event.method)).toEqual([]);
    expect(requests.slice(requestsBefore)).toEqual([]);
  }, 60_000);

  it("refuses a selector that is not CSS", async () => {
    await open("/mixed");
    await expect(driver.extract(call("extract", { rows: "li[", fields: ["t=@text"] }))).rejects.toMatchObject({ outcome: "refused", code: "invalid_args" });
  }, 60_000);

  async function tabTarget(): Promise<string> {
    const { targetInfos } = await cdp.send<{ targetInfos: Array<{ targetId: string; type: string; url: string }> }>("Target.getTargets");
    const found = targetInfos.find((each) => each.type === "page" && each.url.startsWith(base));
    if (found === undefined) {
      throw new Error("no page");
    }
    return found.targetId;
  }
});
