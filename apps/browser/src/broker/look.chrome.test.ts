// `look`, `click_at` and `drag` against a real Chrome (the browser-box spec, rules 183 to 185), on local pages that stand for the visual checks
// people meet: a slider puzzle drawn on a canvas, a grid of picture tiles, and the same slider inside a frame of another site. It runs only when asked,
// with SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: one headless Chrome with a profile in a temporary directory, and two local
// servers, `localhost` and `127.0.0.1`, which Chrome takes for two sites, so the frame is a process of its own.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readObservation } from "@sylo/protocol/box/observation";
import { readBoxLook } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;

/** Where the slider's gap is, in the canvas's pixels: the page never says, only the picture does. */
const GAP = 187;

// A canvas of 320 x 160 with a bright dotted background and a dark square cut out at GAP; a handle on a track below it follows the pointer while the
// button is down, and the page records whether it was let go within 4 pixels of the gap. A real slider also reads how the pointer moved, so it counts
// the moves between the press and the release and wants at least ten.
const SLIDER = (report: string): string => `<!doctype html><title>slider</title><body style="margin:0;background:#fff">
<canvas id=c width=320 height=160 style="display:block;margin:20px"></canvas>
<div id=track style="position:relative;width:320px;height:40px;margin:0 20px;background:#ddd"><div id=handle style="position:absolute;left:0;top:0;width:40px;height:40px;background:#36c"></div></div>
<script>
const c = document.getElementById('c').getContext('2d');
const g = c.createLinearGradient(0, 0, 320, 160); g.addColorStop(0, '#fc6'); g.addColorStop(1, '#6cf');
c.fillStyle = g; c.fillRect(0, 0, 320, 160);
for (let i = 0; i < 60; i++) { c.fillStyle = 'rgba(0,0,0,.25)'; c.fillRect((i * 53) % 320, (i * 29) % 160, 3, 3); }
c.fillStyle = '#111'; c.fillRect(${GAP}, 60, 40, 40);
const handle = document.getElementById('handle'); const track = document.getElementById('track');
let down = false, moves = 0, grab = 0;
handle.addEventListener('mousedown', (e) => { down = true; moves = 0; grab = e.clientX - handle.offsetLeft - track.getBoundingClientRect().left; });
window.addEventListener('mousemove', (e) => { if (!down) return; moves++; const x = Math.max(0, Math.min(280, e.clientX - track.getBoundingClientRect().left - grab)); handle.style.left = x + 'px'; });
window.addEventListener('mouseup', () => { if (!down) return; down = false; const ok = Math.abs(handle.offsetLeft - ${GAP}) <= 4 && moves >= 10; document.title = (ok ? 'solved' : 'failed') + ' ' + handle.offsetLeft + ' ' + moves; fetch('${report}?ok=' + (ok ? 1 : 0)); });
</script>`;

// Nine tiles drawn on canvases, which a model sees as pictures and the accessibility tree lists as nothing; the third is the odd one out. A tile toggles
// when pressed. Beside them, a real button, which is pressed by its ref.
const GRID = `<!doctype html><title>grid</title><body style="margin:0;font:16px sans-serif">
<div id=grid style="display:grid;grid-template-columns:repeat(3,100px);gap:4px;margin:20px"></div>
<button id=verify style="margin:0 20px">Verify</button><p id=out></p>
<script>
const picked = new Set(); const grid = document.getElementById('grid');
for (let i = 0; i < 9; i++) {
  const tile = document.createElement('canvas'); tile.width = 100; tile.height = 100; const t = tile.getContext('2d');
  t.fillStyle = i === 2 ? '#c33' : '#3a6'; t.fillRect(0, 0, 100, 100);
  tile.addEventListener('click', () => { picked.has(i) ? picked.delete(i) : picked.add(i); document.title = 'picked ' + [...picked].sort().join(','); });
  grid.appendChild(tile);
}
document.getElementById('verify').addEventListener('click', () => { document.getElementById('out').textContent = 'verify pressed'; });
</script>`;

const OUTER = (inner: string): string =>
  `<!doctype html><title>outer</title><body style="margin:0"><iframe src="${inner}" style="border:0;width:380px;height:300px;margin:10px"></iframe>`;

let chrome: ReturnType<typeof spawn> | undefined;
let dir = "";
const servers: Server[] = [];
let driver: BrowserDriver;
let reports: string[] = [];
let framed = 0;

async function listen(host: string, handler: (path: string, res: import("node:http").ServerResponse) => void): Promise<number> {
  const server = createServer((req, res) => handler(new URL(req.url ?? "/", "http://x").pathname + new URL(req.url ?? "/", "http://x").search, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return (server.address() as { port: number }).port;
}

let next = 0;
function call(op: string, args: Record<string, string | number | boolean>) {
  next += 1;
  return {
    callId: `c${next}`,
    op,
    args,
    deadline: Date.now() + 20_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: 26,
  } as never;
}

// The observation writes the title as a JSON string (rule 33).
const titleOf = async (): Promise<string> => JSON.parse(String(await driver.observe({ minor: 26 } as never)).match(/Page: (.*)/)?.[1] ?? '""') as string;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(CHROME === undefined)("looking at a page and pointing at it, in a real Chrome", () => {
  let pages: { slider: string; grid: string; outer: string };

  beforeAll(async () => {
    const framedPort = await listen("127.0.0.1", (path, res) => {
      if (path.startsWith("/report")) {
        reports.push(path);
        framed += 1;
        res.writeHead(204).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" }).end(SLIDER("/report"));
    });
    const mainPort = await listen("localhost", (path, res) => {
      if (path.startsWith("/report")) {
        reports.push(path);
        res.writeHead(204).end();
        return;
      }
      const bodies: Record<string, string> = { "/grid": GRID, "/outer": OUTER(`http://127.0.0.1:${framedPort}/`) };
      const body = bodies[path] ?? SLIDER("/report");
      res.writeHead(200, { "content-type": "text/html" }).end(body);
    });
    pages = { slider: `http://localhost:${mainPort}/slider`, grid: `http://localhost:${mainPort}/grid`, outer: `http://localhost:${mainPort}/outer` };
    dir = mkdtempSync(join(tmpdir(), "look-chrome-"));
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
    const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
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

  async function open(url: string): Promise<void> {
    await driver.act(call("open", { url }));
    await pause(600);
  }

  async function lookAt(args: Record<string, number> = {}) {
    const text = await driver.look(call("look", args), new Set());
    const look = readBoxLook(text);
    if (look === undefined) {
      throw new Error(`not a look: ${text.slice(0, 200)}`);
    }
    return look;
  }

  it("pictures the page's visible area as a JPEG within its bytes, and says where the picture sits on the page", async () => {
    await open(pages.slider);
    const look = await lookAt();
    expect(look.region).toEqual({ x: 0, y: 0, width: expect.any(Number), height: expect.any(Number) });
    expect(look.region.width).toBeGreaterThan(300);
    expect(look.data.length).toBeLessThanOrEqual(14_000);
    expect(look.w).toBeLessThanOrEqual(1280);
    expect(look.w / look.h).toBeCloseTo(look.region.width / look.region.height, 1);
  }, 60_000);

  it("zooms to a region, which comes sharper than the whole page and is placed by the page's own pixels", async () => {
    const whole = await lookAt();
    const zoom = await lookAt({ x: 20, y: 20, width: 320, height: 160 });
    expect(zoom.region).toEqual({ x: 20, y: 20, width: 320, height: 160 });
    expect(zoom.w / zoom.region.width).toBeGreaterThanOrEqual(whole.w / whole.region.width);
    expect(zoom.data.length).toBeLessThanOrEqual(14_000);
  }, 60_000);

  it("drags a canvas slider by points read off the picture, and the page counts a hand's many small moves", async () => {
    await open(pages.slider);
    const zoom = await lookAt({ x: 20, y: 20, width: 320, height: 160 });
    // The handle starts at the track's left (page x 20 + 20), the gap's left edge is at page x 20 + GAP; the grip is the handle's middle.
    const scale = zoom.region.width / zoom.w;
    const pictureGap = (GAP + 20 - zoom.region.x) / scale;
    expect(pictureGap).toBeGreaterThan(0);
    const toPage = (pixel: number): number => Math.round(zoom.region.x + pixel * scale);
    const grip = 20 + 20;
    const drop = toPage(pictureGap) + 20;
    const answer = await driver.act(call("drag", { x: grip, y: 20 + 160 + 20 + 20, "to-x": drop, "to-y": 20 + 160 + 20 + 20 }));
    expect(answer).toContain("Dragged from");
    await pause(200);
    expect(await titleOf()).toMatch(/^solved /);
  }, 60_000);

  it("clicks a tile drawn on a canvas by a point once the call names it, and refuses a point on a control the page lists", async () => {
    await open(pages.grid);
    // A tile the page gave a click listener is a control with no name: pressed as one, the call naming it.
    const tile = { x: 20 + 2 * 104 + 50, y: 20 + 50 };
    expect(await driver.act(call("click_at", { ...tile, probe: true }))).toMatch(/^Control at \d+,\d+: button ""\.\n/);
    await expect(driver.act(call("click_at", tile))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    const answer = await driver.act(call("click_at", { ...tile, role: "button" }));
    expect(answer).toContain("Clicked at");
    await pause(200);
    expect(await titleOf()).toBe("picked 2");
    await expect(driver.act(call("click_at", { x: 40, y: 20 + 3 * 100 + 2 * 4 + 20 + 10 }))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    await expect(driver.act(call("click_at", { x: 5000, y: 10 }))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    // The box says which control is under the point, and presses it only when the call names it by that role and name: the judge reads those (rule 85).
    const verify = { x: 40, y: 20 + 3 * 100 + 2 * 4 + 20 + 10 };
    expect(await driver.act(call("click_at", { ...verify, probe: true }))).toMatch(new RegExp(`^Control at ${verify.x},${verify.y}: button "Verify"\\.\\n`));
    expect(await driver.act(call("click_at", { x: 600, y: 300, probe: true }))).toMatch(/^No control at 600,300\.\n/);
    await expect(driver.act(call("click_at", { ...verify, role: "button", name: "Other" }))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
    expect(await driver.act(call("click_at", { ...verify, role: "button", name: "Verify" }))).toContain("Clicked at");
    await pause(200);
    expect(String(await driver.observe({ minor: 26 } as never))).toContain("verify pressed");
  }, 60_000);

  it("drags a slider inside a frame of another site, which the picture shows and the accessibility tree does not", async () => {
    reports = [];
    await open(pages.outer);
    await pause(600);
    const zoom = await lookAt({ x: 0, y: 0, width: 400, height: 320 });
    expect(zoom.data.length).toBeGreaterThan(1000);
    const y = 10 + 20 + 160 + 20 + 20;
    await driver.act(call("drag", { x: 10 + 20 + 20, y, "to-x": 10 + 20 + GAP + 20, "to-y": y }));
    await pause(400);
    expect(framed).toBeGreaterThan(0);
    expect(reports.some((report) => report.includes("ok=1"))).toBe(true);
  }, 60_000);

  it("refuses to look at a tab that holds a secret-class field", async () => {
    const server = servers[1];
    void server;
    await open(`data:text/html,<title>sign in</title><input type=password aria-label=Password>`);
    await expect(driver.look(call("look", {}), new Set())).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
  }, 60_000);

  // A shop's page often carries a sign-in or a gift card's fields the box has found but nothing of which is painted: in a menu not open, moved off the page,
  // or further down. What isn't on show is in no picture, so the page is looked at; the moment such a field is on show, it isn't.
  it("looks at a page whose secret-class fields lay out no box, sit outside the visible area or are further down, and refuses once one is on show", async () => {
    const shop = (fields: string): string =>
      `data:text/html,${encodeURIComponent(`<title>shop</title><body style="margin:0"><h1>Blue socks</h1><button>Add to bag</button>${fields}</body>`)}`;
    const hidden = [
      `<div style="display:none"><input type=password aria-label=Password></div>`,
      `<input type=password aria-label=Password style="position:absolute;left:-10000px;top:0">`,
      `<div style="margin-top:3000px"><input aria-label="Gift card number"></div>`,
    ];
    for (const fields of hidden) {
      await open(shop(fields));
      expect(String(await driver.observe({ minor: 26 } as never))).toMatch(/Password|Gift card number/);
      expect((await lookAt()).data.length, fields).toBeGreaterThan(100);
    }
    // A field under the rest of the page, or one see-through, is still on show: what paints over it is not read.
    for (const fields of [
      `<input type=password aria-label=Password style="opacity:0">`,
      `<input type=password aria-label=Password><div style="position:absolute;inset:0;background:#fff"></div>`,
    ]) {
      await open(shop(fields));
      await expect(driver.look(call("look", {}), new Set()), fields).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    }
    // The menu opens in the same document: its password field is on show, and the page isn't looked at any more.
    await open(
      shop(
        `<button onclick="document.getElementById('menu').style.display='block'">Account</button><div id=menu style="display:none"><input type=password aria-label=Password></div>`,
      ),
    );
    expect((await lookAt()).data.length).toBeGreaterThan(100);
    const read = readObservation(String(await driver.observe({ minor: 26 } as never)));
    const account = read.ok ? read.observation.nodes.find((node) => node.role === "button" && node.name === "Account") : undefined;
    await driver.act(call("click", { ref: account?.ref ?? "", role: "button", name: "Account" }));
    await pause(200);
    await expect(driver.look(call("look", {}), new Set())).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
  }, 120_000);
});
