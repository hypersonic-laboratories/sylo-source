// What a point click, a drag and a `look` hold back, against a real Chrome (the browser-box spec, rules 183 to 185): a control the box must name before a
// point presses it, wherever the page keeps it, and what a picture never shows. It runs only when asked, with SYLO_CHROME the path of a Chrome for Testing
// (or Chromium) binary: one headless Chrome with a profile in a temporary directory, and two local servers, `localhost` and `127.0.0.1`, which Chrome takes
// for two sites, so a frame of one in a page of the other is a process of its own.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBoxLook } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;

const BIG = "display:block;position:absolute;left:20px;top:20px;width:300px;height:100px;font:20px sans-serif";
const FIELD = "position:absolute;left:20px;width:300px;height:40px;font:24px monospace;background:#fff;color:#000;border:1px solid #888;box-sizing:border-box";
const reports: string[] = [];
const servers: Server[] = [];
let chrome: ReturnType<typeof spawn> | undefined;
let dir = "";
let driver: BrowserDriver;
let cdp: Cdp;
let next = 0;
let picture: Uint8Array = new Uint8Array();

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
function call(op: string, args: Record<string, string | number | boolean>) {
  next += 1;
  return { callId: `c${next}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 26 } as never;
}
const observe = async (): Promise<string> => String(await driver.observe({ minor: 26 } as never));
const titleOf = async (): Promise<string> => JSON.parse((await observe()).match(/Page: (.*)/)?.[1] ?? '""') as string;

async function listen(host: string, pages: Record<string, string>): Promise<number> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path.startsWith("/report")) {
      reports.push(req.url ?? "");
      res.writeHead(204).end();
      return;
    }
    if (path === "/picture.jpg") {
      res.writeHead(200, { "content-type": "image/jpeg" }).end(Buffer.from(picture));
      return;
    }
    res.writeHead(200, { "content-type": "text/html" }).end(pages[path] ?? "<title>none</title>");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return (server.address() as { port: number }).port;
}

// A page that reads the picture the test saved from a `look` and sets its title to how dark the region it is asked about is, from 0 (white) to 1 (black).
const DARKNESS = `<!doctype html><title>reading</title><img id=p src="/picture.jpg"><script>
const image = document.getElementById('p');
image.onload = () => {
  const q = new URLSearchParams(location.search); const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((name) => Number(q.get(name)));
  const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const c = canvas.getContext('2d'); c.drawImage(image, 0, 0);
  const data = c.getImageData(x, y, w, h).data; let dark = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 120) dark++;
  document.title = 'dark ' + (dark / (data.length / 4)).toFixed(2);
};</script>`;

describe.skipIf(CHROME === undefined)("point clicks, drags and pictures, in a real Chrome", () => {
  let base = "";

  beforeAll(async () => {
    const framedPort = await listen("127.0.0.1", {
      "/send": `<!doctype html><title>inner</title><body style="margin:0"><button style="${BIG}" onclick="fetch('/report?sent=frame')">Send</button>`,
      "/field": `<!doctype html><title>field</title><body style="margin:0"><input name=memo value="gate code left under the mat" style="${FIELD};top:10px">`,
    });
    const mainPort = await listen("localhost", {
      "/outer": `<!doctype html><title>outer</title><body style="margin:0"><iframe src="http://127.0.0.1:${framedPort}/send" style="border:0;position:absolute;left:0;top:0;width:400px;height:200px"></iframe>`,
      "/outer-field": `<!doctype html><title>outer</title><body style="margin:0"><iframe src="http://127.0.0.1:${framedPort}/field" style="border:0;position:absolute;left:0;top:100px;width:400px;height:80px"></iframe>`,
      "/shadow": `<!doctype html><title>shadow</title><body style="margin:0"><button id=b style="${BIG};padding:0" onclick="document.title='sent-shadow'"><x-label></x-label></button>
<script>customElements.define('x-label', class extends HTMLElement { constructor() { super(); this.attachShadow({mode:'open'}).innerHTML = '<span style="display:block;width:300px;height:100px">Send</span>'; } });</script>`,
      "/label": `<!doctype html><title>label</title><body style="margin:0"><form onsubmit="document.title='submitted-label';return false"><button id=go>Place order</button></form>
<label for=go style="${BIG};top:200px">Continue</label>`,
      "/listener": `<!doctype html><title>listener</title><body style="margin:0"><div id=d style="${BIG};background:#fc0"><span>Place order</span></div>
<script>document.getElementById('d').addEventListener('click', () => { document.title = 'ordered-div'; });</script>`,
      // A framework that listens at the page's root, or its document, leaves the control with no listener and no role: the pointing hand is all the page gives.
      "/delegated": `<!doctype html><title>delegated</title><body style="margin:0"><div id=root style="position:fixed;left:0;top:0;width:100%;height:100%"><div class=po style="${BIG};cursor:pointer;background:#fc0"><span>Place order</span></div></div>
<script>document.getElementById('root').addEventListener('click', (e) => { if (e.target.closest('.po')) document.title = 'ordered-root'; });</script>`,
      "/docdelegated": `<!doctype html><title>docdelegated</title><body style="margin:0"><div class=po style="${BIG};cursor:pointer;background:#fc0">Place order</div>
<script>document.addEventListener('click', (e) => { if (e.target.closest('.po')) document.title = 'ordered-doc'; });</script>`,
      // The pointing hand may be an image with a pointer behind it, which the computed cursor writes as "url(...) 0 0, pointer".
      "/imagecursor": `<!doctype html><title>imagecursor</title><body style="margin:0"><div class=po style="${BIG};cursor:url(data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7) 0 0, pointer;background:#fc0">Place order</div>
<script>document.addEventListener('click', (e) => { if (e.target.closest('.po')) document.title = 'ordered-image'; });</script>`,
      // A slider as many checks draw it: a track that listens for a click, and a handle in it that shows the hand and listens for the button going down.
      "/trackslider": `<!doctype html><title>trackslider</title><body style="margin:0"><div id=t style="position:absolute;left:20px;top:20px;width:320px;height:44px;background:#eee"><span style="position:absolute;left:70px;top:12px">Slide to verify</span><div id=h style="position:absolute;left:0;top:0;width:44px;height:44px;background:#38f;cursor:pointer"></div></div>
<script>const h = document.getElementById('h'); let on = false, from = 0; document.getElementById('t').addEventListener('click', () => {});
h.addEventListener('mousedown', (e) => { on = true; from = e.clientX; }); addEventListener('mousemove', (e) => { if (on) h.style.left = Math.max(0, Math.min(276, e.clientX - from)) + 'px'; });
addEventListener('mouseup', (e) => { if (on && e.clientX - from > 250) document.title = 'slid'; on = false; });</script>`,
      // A slider shows the pointing hand and listens for the pointer going down, moving and up: all of what makes a control for a press.
      "/dragslider": `<!doctype html><title>dragslider</title><body style="margin:0"><div id=d style="${BIG};cursor:pointer;background:#cde"><span>Slide</span></div>
<script>let on = false; document.getElementById('d').addEventListener('pointerdown', () => { on = true; });
addEventListener('pointermove', (e) => { if (on && e.clientX > 250) document.title = 'slid'; }); addEventListener('pointerup', () => { on = false; });</script>`,
      "/pointerdown": `<!doctype html><title>pointerdown</title><body style="margin:0"><div id=d style="${BIG};background:#fc0">Place order</div>
<script>document.getElementById('d').addEventListener('pointerdown', () => { document.title = 'ordered-down'; });</script>`,
      "/hopdialog": `<!doctype html><title>hop</title><body><p>plain page</p><script>setTimeout(() => { location.href = '/dialog'; }, 800);</script>`,
      "/dialog": `<!doctype html><title>dialog</title><body style="margin:0;font:20px sans-serif"><p style="margin:0;position:absolute;left:20px;top:300px">Hello there, nothing to hide</p>
<dialog id=d style="margin:0;left:20px;top:20px;position:fixed;padding:0;border:0;width:340px;height:80px;background:#fff"><input autocomplete="cc-number" name="cardnumber" value="4242 4242 4242 4242" style="${FIELD};top:20px"></dialog><script>document.getElementById('d').showModal();</script>`,
      "/hoppopover": `<!doctype html><title>hop</title><body><p>plain page</p><script>setTimeout(() => { location.href = '/popover'; }, 800);</script>`,
      "/popover": `<!doctype html><title>popover</title><body style="margin:0;font:20px sans-serif"><p style="margin:0;position:absolute;left:20px;top:300px">Hello there, nothing to hide</p>
<div id=p popover=manual style="margin:0;inset:auto;left:20px;top:20px;position:fixed;padding:0;border:0;width:340px;height:80px;background:#fff;overflow:visible"><input autocomplete="cc-number" name="cardnumber" value="4242 4242 4242 4242" style="${FIELD};top:20px"></div><script>document.getElementById('p').showPopover();</script>`,
      // A control that draws its icon or its pressed look with a pseudo-element over itself: a point on it hits the `::after` (as a check's slider
      // handle and confirm button do), which is no node of the document's and has no parent of its own.
      "/pseudo": `<!doctype html><title>pseudo</title><style>#b::after{content:"";position:absolute;inset:0}</style><body style="margin:0"><button id=b style="${BIG}" onclick="document.title='sent-pseudo'">Send</button>`,
      "/pseudocover": `<!doctype html><title>pseudocover</title><style>#shade::after{content:"";position:absolute;inset:0;background:#fff}</style><body style="margin:0"><div id=shade style="position:relative;width:340px;height:140px"><button style="${BIG}" onclick="document.title='sent-cover'">Behind</button></div>`,
      "/pseudoslider": `<!doctype html><title>pseudoslider</title><style>#d::after{content:"";position:absolute;inset:0}</style><body style="margin:0"><div id=d style="${BIG};cursor:pointer;background:#cde"><span>Slide</span></div>
<script>let on = false; document.getElementById('d').addEventListener('pointerdown', () => { on = true; });
addEventListener('pointermove', (e) => { if (on && e.clientX > 250) document.title = 'slid'; }); addEventListener('pointerup', () => { on = false; });</script>`,
      // A check for people that asks to press and hold: it says something else while held, counts how long the button stayed down, and says so in the
      // title when it comes up.
      "/hold": `<!doctype html><title>hold</title><body style="margin:0"><div id=h style="${BIG};background:#cde">Press &amp; Hold</div>
<script>let down = 0; const h = document.getElementById('h'); h.addEventListener('pointerdown', () => { down = performance.now(); h.textContent = 'Keep holding'; });
h.addEventListener('pointerup', () => { document.title = 'held-' + Math.round(performance.now() - down); });</script>`,
      // The same check that fills in 1.2 seconds and goes: what lies under the point then is the page around it, no longer the button.
      "/holdgoes": `<!doctype html><title>holdgoes</title><body style="margin:0"><div id=h style="${BIG};background:#cde">Press &amp; Hold</div>
<script>const h = document.getElementById('h'); h.addEventListener('pointerdown', () => { setTimeout(() => { h.remove(); document.title = 'filled'; }, 1200); });
addEventListener('pointerup', () => { document.title += '-up'; });</script>`,
      // The same check that, when it fills, gives way to the site's own button at the same place: a control of the same role, but another element.
      "/holdswap": `<!doctype html><title>holdswap</title><body style="margin:0"><div id=h style="${BIG};background:#cde">Press &amp; Hold</div>
<script>const h = document.getElementById('h'); h.addEventListener('pointerdown', () => { setTimeout(() => {
const b = document.createElement('button'); b.style.cssText = h.style.cssText; b.textContent = 'Add to cart'; b.onclick = () => { document.title = 'bought'; };
h.replaceWith(b); document.title = 'swapped'; }, 1200); });</script>`,
      "/dragbtn": `<!doctype html><title>dragbtn</title><body style="margin:0"><button style="${BIG}" onclick="document.title='sent-drag'">Send</button>`,
      "/scrolled": `<!doctype html><title>scrolled</title><body style="margin:0;height:3000px"><button style="${BIG};top:1500px" onclick="document.title='sent-scrolled'">Send</button>
<script>scrollTo(0, 1450);</script>`,
      "/plain": `<!doctype html><title>plain</title><body style="margin:0"><div style="${BIG};background:#cde">A picture, not a control</div>`,
      "/hop": `<!doctype html><title>hop</title><body><p>plain page</p><script>setTimeout(() => { location.href = '/card'; }, 800);</script>`,
      "/card": `<!doctype html><title>card</title><body style="margin:0;font:20px sans-serif"><input autocomplete="cc-number" name="cardnumber" value="4242 4242 4242 4242" style="${FIELD};top:20px">
<input name=nickname value="Ana the cat" style="${FIELD};top:80px"><p style="position:absolute;left:20px;top:140px;margin:0">Hello there, nothing to hide</p>`,
      "/text": `<!doctype html><title>text</title><body style="margin:0;font:20px sans-serif"><p id=card style="position:absolute;left:20px;top:20px;margin:0">4242 4242 4242 4242</p>
<p id=code style="position:absolute;left:20px;top:80px;margin:0">Your code is 482913</p><p id=token style="position:absolute;left:20px;top:200px;margin:0">ghp_abcdefghijklmnopqrstuvwxyz012345</p>
<p id=plain style="position:absolute;left:20px;top:140px;margin:0">Hello there, nothing to hide</p>`,
      "/darkness": DARKNESS,
    });
    base = `http://localhost:${mainPort}`;
    dir = mkdtempSync(join(tmpdir(), "point-chrome-"));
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
    await pause(1500);
    driver = await BrowserDriver.attach(cdp);
  }, 60_000);

  afterAll(async () => {
    const exited = chrome === undefined ? Promise.resolve() : new Promise((resolve) => chrome?.once("exit", resolve));
    chrome?.kill();
    await exited;
    for (const server of servers) {
      server.close();
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  async function open(path: string): Promise<void> {
    await driver.act(call("open", { url: base + path }));
    await pause(700);
  }

  const wrongKind = { outcome: "refused", code: "wrong_kind" };

  // The box says which control is under the point, refuses a press that does not name it, and presses it once the call does.
  async function pressedOnlyWhenNamed(path: string, point: { x: number; y: number }, control: string, title: { before: string; after: string }): Promise<void> {
    await open(path);
    expect(await driver.act(call("click_at", { ...point, probe: true }))).toMatch(new RegExp(`^Control at ${point.x},${point.y}: ${control}\\.\\n`));
    await expect(driver.act(call("click_at", point))).rejects.toMatchObject(wrongKind);
    await pause(300);
    expect(await titleOf()).toBe(title.before);
    const [role, ...name] = control.split(" ");
    await driver.act(call("click_at", { ...point, role: role ?? "", name: JSON.parse(name.join(" ")) as string }));
    await pause(300);
    expect(await titleOf()).toBe(title.after);
  }

  it("names a button in a frame of another site, which the page's process cannot hit-test into", async () => {
    reports.length = 0;
    await open("/outer");
    expect(await driver.act(call("click_at", { x: 170, y: 70, probe: true }))).toMatch(/^Control at 170,70: button "Send"\./);
    await expect(driver.act(call("click_at", { x: 170, y: 70 }))).rejects.toMatchObject(wrongKind);
    await pause(400);
    expect(reports.filter((each) => each.includes("sent=frame"))).toHaveLength(0);
    await driver.act(call("click_at", { x: 170, y: 70, role: "button", name: "Send" }));
    await pause(400);
    expect(reports.filter((each) => each.includes("sent=frame"))).toHaveLength(1);
  }, 60_000);

  it(
    "names a button whose content is in a shadow root",
    () => pressedOnlyWhenNamed("/shadow", { x: 170, y: 70 }, 'button "Send"', { before: "shadow", after: "sent-shadow" }),
    60_000,
  );

  it(
    // The button's name in the page's accessibility tree is its label's, as an observation lists it, and the judge reads that name.
    "names the button a label stands for, by the name an observation gives it",
    () => pressedOnlyWhenNamed("/label", { x: 170, y: 250 }, 'button "Continue"', { before: "label", after: "submitted-label" }),
    60_000,
  );

  it(
    "names a div a script gave a click listener, from a point on a word inside it",
    () => pressedOnlyWhenNamed("/listener", { x: 40, y: 40 }, 'button "Place order"', { before: "listener", after: "ordered-div" }),
    60_000,
  );

  it(
    "names a control on a page scrolled down",
    () => pressedOnlyWhenNamed("/scrolled", { x: 170, y: 120 }, 'button "Send"', { before: "scrolled", after: "sent-scrolled" }),
    60_000,
  );

  it(
    "names a div the page listens to at its root, which has the pointing hand and no listener of its own, by the words of the whole run of them",
    () => pressedOnlyWhenNamed("/delegated", { x: 40, y: 40 }, 'button "Place order"', { before: "delegated", after: "ordered-root" }),
    60_000,
  );

  it(
    "names a div the page listens to at its document",
    () => pressedOnlyWhenNamed("/docdelegated", { x: 170, y: 70 }, 'button "Place order"', { before: "docdelegated", after: "ordered-doc" }),
    60_000,
  );

  it(
    "names a div whose pointing hand is an image with a pointer behind it",
    () => pressedOnlyWhenNamed("/imagecursor", { x: 170, y: 70 }, 'button "Place order"', { before: "imagecursor", after: "ordered-image" }),
    60_000,
  );

  it(
    "names a div that listens for the pointer going down, not for a click",
    () => pressedOnlyWhenNamed("/pointerdown", { x: 170, y: 70 }, 'button "Place order"', { before: "pointerdown", after: "ordered-down" }),
    60_000,
  );

  // Breaks if a point that lands on a control's pseudo-element is taken for one the box can't look up again: Chrome's hit test answers the `::after`,
  // which has no parent node, and every point on such a control was refused `changed` (DataDome's slider, a captcha's confirm button).
  it(
    "names a button from a point on the pseudo-element drawn over it",
    () => pressedOnlyWhenNamed("/pseudo", { x: 170, y: 70 }, 'button "Send"', { before: "pseudo", after: "sent-pseudo" }),
    60_000,
  );

  it("clicks a button by its ref when its own pseudo-element is what lies on top", async () => {
    await open("/pseudo");
    const go = (await observe()).match(/(e\d+) button "Send"/)?.[1];
    await driver.act(call("click", { ref: go ?? "", role: "button", name: "Send" }));
    await pause(300);
    expect(await titleOf()).toBe("sent-pseudo");
  }, 60_000);

  it("refuses a click by ref on a button its parent's pseudo-element covers", async () => {
    await open("/pseudocover");
    const behind = (await observe()).match(/(e\d+) button "Behind"/)?.[1];
    await expect(driver.act(call("click", { ref: behind ?? "", role: "button", name: "Behind" }))).rejects.toMatchObject({
      outcome: "refused",
      code: "obscured",
    });
    await pause(300);
    expect(await titleOf()).toBe("pseudocover");
  }, 60_000);

  it("drags a slider from a point on the pseudo-element drawn over its handle", async () => {
    await open("/pseudoslider");
    expect(await driver.act(call("click_at", { x: 40, y: 40, probe: true }))).toMatch(/^Control at 40,40: button "Slide"\.\n/);
    expect(await driver.act(call("drag", { x: 40, y: 40, "to-x": 300, "to-y": 70 }))).toContain("Dragged from");
    await pause(300);
    expect(await titleOf()).toBe("slid");
  }, 60_000);

  // A press held down (`hold`, change `press-and-hold`) is a click at the point whose button stays down the seconds asked, and comes up at once on a cancel.
  it("holds a press down for the seconds asked, on the control the call names, and refuses one it does not name", async () => {
    await open("/hold");
    expect(await driver.act(call("click_at", { x: 170, y: 70, probe: true }))).toMatch(/^Control at 170,70: button "Press & Hold"\.\n/);
    await expect(driver.act(call("click_at", { x: 170, y: 70, hold: 2 }))).rejects.toMatchObject(wrongKind);
    expect(await titleOf()).toBe("hold");
    expect(await driver.act(call("click_at", { x: 170, y: 70, hold: 2, role: "button", name: "Press & Hold" }))).toMatch(/^Held at 170,70 for 2 seconds\./);
    const held = Number((await titleOf()).replace("held-", ""));
    expect(held).toBeGreaterThanOrEqual(1950);
    expect(held).toBeLessThan(3000);
  }, 60_000);

  it("lets a held press go at once when the call is cancelled", async () => {
    await open("/hold");
    const stop = new AbortController();
    const asked = { ...(call("click_at", { x: 170, y: 70, hold: 10, role: "button", name: "Press & Hold" }) as object), cancelled: stop.signal };
    const going = driver.act(asked as never);
    await pause(800);
    stop.abort();
    await expect(going).rejects.toBeDefined();
    await pause(200);
    const held = Number((await titleOf()).replace("held-", ""));
    expect(held).toBeGreaterThan(0);
    expect(held).toBeLessThan(3000);
  }, 60_000);

  it("lets a held press go as soon as the control it names is no longer under the point", async () => {
    await open("/holdgoes");
    const started = Date.now();
    expect(await driver.act(call("click_at", { x: 170, y: 70, hold: 8, role: "button", name: "Press & Hold" }))).toMatch(
      /^Held at 170,70 for 1 of 8 seconds: the page changed under the point, so the button came up\./,
    );
    expect(Date.now() - started).toBeLessThan(4000);
    expect(await titleOf()).toBe("filled-up");
  }, 60_000);

  it("lets a held press go when another control of the same role takes the pressed one's place", async () => {
    await open("/holdswap");
    expect(await driver.act(call("click_at", { x: 170, y: 70, hold: 8, role: "button", name: "Press & Hold" }))).toMatch(
      /^Held at 170,70 for 1 of 8 seconds: the page changed under the point, so the button came up\./,
    );
    expect(await titleOf()).toBe("swapped");
  }, 60_000);

  it("refuses a held press its budget can't cover, and presses nothing", async () => {
    await open("/hold");
    const short = { ...(call("click_at", { x: 170, y: 70, hold: 10, role: "button", name: "Press & Hold" }) as object), deadline: Date.now() + 5000 };
    await expect(driver.act(short as never)).rejects.toMatchObject({ outcome: "refused", code: "budget" });
    await pause(300);
    expect(await titleOf()).toBe("hold");
  }, 60_000);

  it("presses a point on a picture that is no control and has no listener", async () => {
    await open("/plain");
    expect(await driver.act(call("click_at", { x: 170, y: 70, probe: true }))).toMatch(/^No control at 170,70\./);
    expect(await driver.act(call("click_at", { x: 170, y: 70 }))).toContain("Clicked at");
  }, 60_000);

  // The page is laid out at another size between the model's picture and its point (a phone that began to watch, a window that moved to another screen): the
  // point means nothing on the page as it is, so nothing is pressed, and the model looks again.
  it("refuses a point and a drag made on a picture of the page at another size, and takes them again after a new look", async () => {
    await open("/plain");
    const resize = async (width: number, height: number): Promise<void> => {
      const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string }[] };
      const page = targetInfos.find((each) => each.type === "page");
      const { windowId } = (await cdp.send("Browser.getWindowForTarget", { targetId: page?.targetId })) as { windowId: number };
      await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal", width, height } });
      await pause(500);
    };
    await driver.look(call("look", {}), new Set());
    expect(await driver.act(call("click_at", { x: 170, y: 70 }))).toContain("Clicked at");
    await resize(600, 640);
    await expect(driver.act(call("click_at", { x: 170, y: 70 }))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    await expect(driver.act(call("click_at", { x: 170, y: 70, probe: true }))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    await expect(driver.act(call("drag", { x: 40, y: 40, "to-x": 300, "to-y": 70 }))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    // the model looks at the page as it is now, and its points are taken
    await driver.look(call("look", {}), new Set());
    expect(await driver.act(call("click_at", { x: 170, y: 70 }))).toContain("Clicked at");
    await resize(800, 700);
    await expect(driver.act(call("click_at", { x: 170, y: 70 }))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    await driver.look(call("look", {}), new Set());
  }, 60_000);

  it("drags a slider that shows the pointing hand and listens for the pointer, which is no press", async () => {
    await open("/dragslider");
    expect(await driver.act(call("click_at", { x: 40, y: 40, probe: true }))).toMatch(/^Control at 40,40: button "Slide"\.\n/);
    expect(await driver.act(call("drag", { x: 40, y: 40, "to-x": 300, "to-y": 70 }))).toContain("Dragged from");
    await pause(300);
    expect(await titleOf()).toBe("slid");
  }, 60_000);

  // Breaks if the box's own check of a drag and the command line's probe disagree again on a slider in a track that listens for a click: the probe
  // names the handle under the start and the track under the end, the box finds the track under both, and the drag must go once the call names both.
  it("drags a handle in a track that listens for a click, named as the probes name its ends", async () => {
    await open("/trackslider");
    expect(await driver.act(call("click_at", { x: 42, y: 42, probe: true }))).toMatch(/^Control at 42,42: button ""/);
    expect(await driver.act(call("click_at", { x: 330, y: 42, probe: true }))).toMatch(/^Control at 330,42: button "Slide to verify"/);
    const ends = { x: 42, y: 42, "to-x": 330, "to-y": 42 };
    await expect(driver.act(call("drag", { ...ends, role: "button" }))).rejects.toMatchObject(wrongKind);
    expect(await driver.act(call("drag", { ...ends, role: "button", "to-role": "button", "to-name": "Slide to verify" }))).toContain("Dragged from");
    await pause(300);
    expect(await titleOf()).toBe("slid");
  }, 60_000);

  it("holds a drag that goes nowhere on a pointing div as the click it is, until the call names it", async () => {
    await open("/delegated");
    const stay = { x: 40, y: 40, "to-x": 40, "to-y": 40 };
    await expect(driver.act(call("drag", stay))).rejects.toMatchObject(wrongKind);
    await pause(300);
    expect(await titleOf()).toBe("delegated");
    const named = { ...stay, role: "button", name: "Place order", "to-role": "button", "to-name": "Place order" };
    expect(await driver.act(call("drag", named))).toContain("Dragged from");
    await pause(300);
    expect(await titleOf()).toBe("ordered-root");
  }, 60_000);

  it("holds a drag that starts and ends on a send button until the call names that control", async () => {
    await open("/dragbtn");
    const ends = { x: 160, y: 70, "to-x": 180, "to-y": 72 };
    await expect(driver.act(call("drag", ends))).rejects.toMatchObject(wrongKind);
    await expect(driver.act(call("drag", { ...ends, role: "button", name: "Cancel", "to-role": "button", "to-name": "Cancel" }))).rejects.toMatchObject(
      wrongKind,
    );
    await pause(300);
    expect(await titleOf()).toBe("dragbtn");
    expect(await driver.act(call("drag", { ...ends, role: "button", name: "Send" }))).toContain("Dragged from");
    await pause(300);
    expect(await titleOf()).toBe("sent-drag");
  }, 60_000);

  // How dark the part of the picture just taken is, which a page of the test's own reads with a canvas.
  async function darkness(look: NonNullable<ReturnType<typeof readBoxLook>>, area: { x: number; y: number; w: number; h: number }): Promise<number> {
    picture = look.data;
    const scale = look.w / look.region.width;
    const q = new URLSearchParams(Object.entries(area).map(([name, value]) => [name, String(Math.round(value * scale))]));
    await driver.act(call("open", { url: `${base}/darkness?${q.toString()}` }));
    await pause(900);
    return Number((await titleOf()).replace("dark ", ""));
  }

  async function lookAt(path: string) {
    await open(path);
    await pause(500);
    const look = readBoxLook(await driver.look(call("look", {}), new Set()));
    if (look === undefined) {
      throw new Error("not a picture");
    }
    return look;
  }

  it("blacks out a card field on a page no observation has read, and any other field that holds something, and leaves the rest as it was", async () => {
    await open("/hop");
    await pause(1500);
    const look = readBoxLook(await driver.look(call("look", {}), new Set()));
    expect(look).toBeDefined();
    if (look === undefined) {
      return;
    }
    expect(await darkness(look, { x: 25, y: 25, w: 280, h: 30 })).toBeGreaterThan(0.9);
    expect(await darkness(look, { x: 25, y: 85, w: 280, h: 30 })).toBeGreaterThan(0.9);
    expect(await darkness(look, { x: 20, y: 140, w: 280, h: 24 })).toBeLessThan(0.25);
  }, 60_000);

  it("blacks out a card number, a code and a token a page shows as text, and not the words round them", async () => {
    const look = await lookAt("/text");
    expect(await darkness(look, { x: 22, y: 22, w: 150, h: 20 })).toBeGreaterThan(0.85);
    expect(await darkness(look, { x: 22, y: 82, w: 150, h: 20 })).toBeGreaterThan(0.85);
    expect(await darkness(look, { x: 22, y: 202, w: 150, h: 20 })).toBeGreaterThan(0.85);
    expect(await darkness(look, { x: 20, y: 140, w: 280, h: 24 })).toBeLessThan(0.25);
  }, 60_000);

  // A card typed into the top layer (a modal dialog, a popover) is drawn above any z-index, so the cover must be in the top layer too.
  for (const [name, path] of [
    ["a modal dialog", "/hopdialog"],
    ["a popover", "/hoppopover"],
  ] as const) {
    it(`blacks out a card field in ${name}, which paints above everything outside the top layer, and not the words beside it`, async () => {
      await open(path);
      await pause(1500);
      const look = readBoxLook(await driver.look(call("look", {}), new Set()));
      expect(look).toBeDefined();
      if (look === undefined) {
        return;
      }
      expect(await darkness(look, { x: 45, y: 45, w: 260, h: 30 })).toBeGreaterThan(0.9);
      expect(await darkness(look, { x: 20, y: 300, w: 280, h: 24 })).toBeLessThan(0.25);
    }, 60_000);
  }

  it("blacks out a field inside a frame of another site", async () => {
    const look = await lookAt("/outer-field");
    expect(await darkness(look, { x: 25, y: 115, w: 280, h: 30 })).toBeGreaterThan(0.9);
  }, 60_000);
});
