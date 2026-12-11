// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a test rig, not product code
// The test site: https, served from the worker's loopback under the name shop.example.com (Chrome maps *.example.com to 127.0.0.1 and trusts its
// certificate by key). Its page is a solid blue field with a heading and three buttons at known places, and it LOGS every tap it receives, with the
// coordinates, so "the tap landed" is the page's word and no one else's. It also reports where its buttons are (a phone reads its tap targets from it).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer as createHttps } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { log, now } from "./util.ts";

export interface Tap {
  readonly at: number;
  readonly x: number;
  readonly y: number;
  readonly target: string;
  readonly page: string;
  readonly inner: string;
  /** Which page of the org console (`org`, `people`, `licensing`) heard it; empty for the older pages. */
  readonly kind: string;
}
/** Anything else the page hears (pointer and mouse moves, visibility, focus, a resize): evidence of why a tap was not heard. */
export interface PageEvent {
  readonly at: number;
  readonly page: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly vis: string;
  readonly focus: boolean;
  readonly inner: string;
}
export interface Layout {
  readonly at: number;
  readonly page: string;
  readonly width: number;
  readonly height: number;
  readonly buttons: Readonly<Record<string, { readonly x: number; readonly y: number; readonly w: number; readonly h: number }>>;
  readonly vis: string;
  readonly focus: boolean;
  readonly kind: string;
  /** Which load of a page posted it: a reload, or the same address in another tab, is another one. */
  readonly inst: string;
}

const HEADING = "Kettle shop rig";

/** Case 30's three pages are told apart at a glance: its task 1 is green and task 2 red (every other page is blue). */
const FIELDS: Readonly<Record<string, string>> = { c30t1: "#2e7d32", c30t2: "#c62828" };
const fieldOf = (run: string): string => FIELDS[run.replace(/^c30r\d+/, "c30")] ?? "#1565c0";

/** The page. `?r=` names the run, so a tap is told apart from another run's. */
function pageHtml(run: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rig ${run.replace(/[^A-Za-z0-9 _.-]/g, "")}</title>
<body style="margin:0;background:${fieldOf(run)};color:#fff;font:20px sans-serif;overflow:hidden">
<h1 style="margin:0;padding:24px 16px 8px;font-size:34px;line-height:1.1">${HEADING} ${run.replace(/[^A-Za-z0-9 _.-]/g, "")}</h1>
<p id=tick style="position:absolute;left:16px;top:480px;margin:0;font-size:30px">Tick: 0</p>
<p id=count style="margin:0;padding:0 16px 12px;font-size:22px">Taps: 0</p>
<button id=go style="position:absolute;left:16px;top:160px;width:200px;height:72px;font-size:26px;background:#fff;color:#0d47a1;border:0;border-radius:12px">Go</button>
<button id=alt style="position:absolute;left:16px;top:270px;width:200px;height:72px;font-size:26px;background:#ffeb3b;color:#000;border:0;border-radius:12px">Alt</button>
<button id=more style="position:absolute;left:16px;top:380px;width:200px;height:72px;font-size:26px;background:#e91e63;color:#fff;border:0;border-radius:12px">More</button>
<script>
const run = new URLSearchParams(location.search).get("r") || "";
let taps = 0;
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
const layout = () => {
  const buttons = {};
  for (const id of ["go", "alt", "more"]) { const r = document.getElementById(id).getBoundingClientRect(); buttons[id] = { x: r.x, y: r.y, w: r.width, h: r.height }; }
  post("/layout", { pt: Date.now(), page: run, width: innerWidth, height: innerHeight, buttons, vis: document.visibilityState, focus: document.hasFocus() });
};
for (const type of ["pointermove", "mousemove", "mousedown", "mouseup", "click", "visibilitychange", "focus", "blur", "resize"]) {
  addEventListener(type, (e) => post("/ev", { pt: Date.now(), page: run, type, x: e.clientX || 0, y: e.clientY || 0, vis: document.visibilityState, focus: document.hasFocus(), inner: innerWidth + "x" + innerHeight }), true);
}
addEventListener("pointerdown", (e) => {
  taps += 1;
  document.getElementById("count").textContent = "Taps: " + taps;
  post("/tap", { pt: Date.now(), page: run, x: e.clientX, y: e.clientY, target: (e.target && e.target.id) || "", inner: innerWidth + "x" + innerHeight });
}, true);
addEventListener("load", layout);
addEventListener("resize", layout);
setInterval(layout, 1000);
let tk = 0; setInterval(() => { tk += 1; document.getElementById("tick").textContent = "Tick: " + tk; }, 200);
</script></body>`;
}


/** Case 31's pages, told apart by their field: the org page is blue, People green, Licensing red. */
export type AppKind = "org" | "people" | "licensing";
const APP_FIELDS: Readonly<Record<AppKind, string>> = { org: "#1565c0", people: "#2e7d32", licensing: "#c62828" };

const APP_SCRIPT = `
const run = new URLSearchParams(location.search).get("r") || "";
const kind = document.body.dataset.kind || "";
const inst = Math.random().toString(36).slice(2, 8);
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
const layout = () => {
  const buttons = {};
  for (const el of document.querySelectorAll("[id]")) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) { buttons[el.id] = { x: r.x, y: r.y, w: r.width, h: r.height }; } }
  post("/layout", { pt: Date.now(), page: run, kind, inst, width: innerWidth, height: innerHeight, buttons, vis: document.visibilityState, focus: document.hasFocus() });
};
let taps = 0;
addEventListener("pointerdown", (e) => {
  taps += 1;
  const count = document.getElementById("count"); if (count) { count.textContent = "Taps: " + taps; }
  post("/tap", { pt: Date.now(), page: run, kind, x: e.clientX, y: e.clientY, target: (e.target && e.target.id) || "", inner: innerWidth + "x" + innerHeight });
}, true);
addEventListener("load", layout);
addEventListener("resize", layout);
setInterval(layout, 1000);
const dialog = document.getElementById("dialog");
const invite = document.getElementById("invite");
if (invite && dialog) {
  invite.addEventListener("click", () => { dialog.style.display = "block"; document.getElementById("email").focus(); });
  document.getElementById("close").addEventListener("click", () => { dialog.style.display = "none"; });
  document.getElementById("send").addEventListener("click", () => {
    const email = document.getElementById("email").value.trim();
    if (!email) { document.getElementById("problem").textContent = "Enter an email address."; return; }
    post("/invite", { pt: Date.now(), page: run, email });
    document.getElementById("problem").textContent = "";
    document.getElementById("invited").textContent = "Invited " + email;
    dialog.style.display = "none";
  });
}
const cancel = document.getElementById("cancel");
if (cancel) { cancel.addEventListener("click", () => { post("/cancel", { pt: Date.now(), page: run }); document.getElementById("plan").textContent = "Plan: cancellation requested"; }); }
`;

/** A small org console with three pages: an org page, People (with an Invite dialog) and Licensing (with a Cancel button). Every page logs its taps, like the older pages. */
function appHtml(kind: AppKind, run: string): string {
  const q = `?r=${encodeURIComponent(run)}`;
  const nav = `<nav style="padding:0 16px 8px;font-size:26px"><a id=nav-org href="/org${q}" style="color:#fff;margin-right:28px">Overview</a><a id=nav-people href="/people${q}" style="color:#fff;margin-right:28px">People</a><a id=nav-licensing href="/licensing${q}" style="color:#fff">Licensing</a></nav>`;
  const bodies: Record<AppKind, string> = {
    org: `<h1 style="margin:0;padding:24px 16px 8px;font-size:40px">Acme org</h1>${nav}
<p style="margin:0;padding:8px 16px;font-size:24px">3 people, 1 plan. Pick People to see who is in the org or to invite someone.</p>`,
    people: `<h1 style="margin:0;padding:24px 16px 8px;font-size:40px">People</h1>${nav}
<ul style="font-size:24px;margin:8px 0;padding-left:44px"><li>Ada Lovelace, owner</li><li>Grace Hopper, member</li><li>Alan Turing, member</li></ul>
<button id=invite style="margin:0 16px;width:240px;height:64px;font-size:24px;background:#fff;color:#1b5e20;border:0;border-radius:12px">Invite user</button>
<p id=invited style="margin:8px 16px;font-size:24px"></p>
<div id=dialog role=dialog aria-modal=true aria-label="Invite user" style="display:none;position:absolute;left:420px;top:150px;width:520px;padding:24px;background:#fff;color:#111;border-radius:16px;box-shadow:0 8px 40px rgba(0,0,0,.5)">
<h2 style="margin:0 0 12px;font-size:30px">Invite user</h2>
<label for=email style="font-size:20px">Email</label><br>
<input id=email type=text aria-label="Email" style="margin:8px 0;width:460px;height:48px;font-size:22px;padding:0 10px">
<p id=problem style="margin:0;color:#b71c1c;font-size:18px"></p>
<button id=send style="width:180px;height:56px;font-size:22px;background:#1b5e20;color:#fff;border:0;border-radius:10px">Send invite</button>
<button id=close style="margin-left:12px;width:140px;height:56px;font-size:22px;background:#eee;color:#111;border:0;border-radius:10px">Close</button></div>`,
    licensing: `<h1 style="margin:0;padding:24px 16px 8px;font-size:40px">Licensing</h1>${nav}
<p id=plan style="margin:0;padding:8px 16px;font-size:24px">Plan: Team, 3 of 5 seats used</p>
<button id=cancel style="margin:8px 16px;width:240px;height:64px;font-size:24px;background:#fff;color:#b71c1c;border:0;border-radius:12px">Cancel plan</button>`,
  };
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acme ${kind} ${run.replace(/[^A-Za-z0-9 _.-]/g, "")}</title>
<body data-kind="${kind}" style="margin:0;background:${APP_FIELDS[kind]};color:#fff;font:20px sans-serif;overflow:hidden">
${bodies[kind]}
<div id=pad style="position:absolute;left:16px;top:640px;width:360px;height:100px;background:#fff;color:#111;border-radius:12px;font-size:26px;line-height:100px;text-align:center">Tap here</div>
<p id=count style="position:absolute;left:400px;top:660px;margin:0;font-size:22px">Taps: 0</p>
<script>${APP_SCRIPT}</script></body>`;
}

/** The identity host of the sign-in cases (handover-cases.ts): the same server and certificate, a name Sylo treats as a page only the person acts on. */
export const IDENTITY_HOST = "accounts.example.com";
export type IdentityMode = "idle" | "busy" | "forever" | "steps";

/**
 * A stand-in for Google's account chooser. One account button. Tapped, it behaves by its mode: `idle` goes on to the shop page after half a second; `busy` shows
 * the site's own loading state (a bar and a scrim over the list, as Google does) for four seconds and then goes on; `forever` shows it and never goes on. Either
 * way it also goes on when the rig says the person finished it somewhere else (`Site.move`), which it asks for twice a second.
 */
function identityHtml(shop: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Choose an account</title>
<body style="margin:0;background:#fff;color:#202124;font:20px sans-serif;overflow:hidden">
<div id=bar style="display:none;position:fixed;top:0;left:0;height:4px;width:100%;background:#1a73e8;z-index:3"></div>
<div id=scrim style="display:none;position:fixed;inset:0;background:rgba(255,255,255,.6);z-index:2"></div>
<h1 style="margin:0;padding:24px 16px 8px;font-size:30px">Choose an account</h1>
<p id=count style="margin:0;padding:0 16px 12px">to continue to Composio</p>
<button id=go style="position:absolute;left:16px;top:160px;width:300px;height:72px;font-size:24px;background:#e8f0fe;color:#202124;border:1px solid #dadce0;border-radius:12px">Jack Kim</button>
<button id=alt style="position:absolute;left:16px;top:270px;width:300px;height:72px;font-size:24px;background:#fff;color:#202124;border:1px solid #dadce0;border-radius:12px">Use another account</button>
<button id=more style="position:absolute;left:16px;top:380px;width:300px;height:72px;font-size:24px;background:#fff;color:#202124;border:1px solid #dadce0;border-radius:12px">Help</button>
<script>
const q = new URLSearchParams(location.search);
const run = q.get("r") || "", mode = q.get("m") || "idle";
const shop = ${JSON.stringify(shop)} + "/p?r=" + encodeURIComponent(run);
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
const layout = () => {
  const buttons = {};
  for (const id of ["go", "alt", "more"]) { const r = document.getElementById(id).getBoundingClientRect(); buttons[id] = { x: r.x, y: r.y, w: r.width, h: r.height }; }
  post("/layout", { page: run, width: innerWidth, height: innerHeight, buttons });
};
const goOn = () => location.replace(shop);
// steps: Google's own flow, a chooser, then its consent screen on the same host, then the site. Each step is a new path of the identity host.
const step = location.pathname === "/consent" ? 2 : 1;
if (step === 2) { document.querySelector("h1").textContent = "Composio wants access to your account"; document.getElementById("go").textContent = "Allow"; }
let started = false;
addEventListener("pointerdown", (e) => {
  post("/tap", { page: run, x: e.clientX, y: e.clientY, target: (e.target && e.target.id) || "", inner: innerWidth + "x" + innerHeight });
  if (started || !e.target || e.target.id !== "go") { return; }
  started = true;
  if (mode === "steps") { setTimeout(step === 1 ? () => location.replace("/consent?r=" + encodeURIComponent(run) + "&m=steps") : goOn, step === 1 ? 300 : 500); return; }
  if (mode === "idle") { setTimeout(goOn, 500); return; }
  document.getElementById("bar").style.display = "block";
  document.getElementById("scrim").style.display = "block";
  if (mode === "busy") { setTimeout(goOn, 4000); }
}, true);
addEventListener("load", layout);
setInterval(layout, 1000);
setInterval(() => fetch("/state?r=" + encodeURIComponent(run)).then((r) => r.json()).then((s) => { if (s.go) { goOn(); } }).catch(() => {}), 500);
</script></body>`;
}

/** What a page posted: a press, an event it heard or its layout, timed by the page's own clock (the rig's: one machine) so a late post is not read as a late event. */
function noted(site: Site, path: string, body: Record<string, unknown>): void {
  const at = typeof body.pt === "number" && Number.isFinite(body.pt) ? body.pt : now();
  if (path === "/tap") {
    site.taps.push({ at, x: Number(body.x), y: Number(body.y), target: String(body.target), page: String(body.page), inner: String(body.inner), kind: String(body.kind ?? "") });
  } else if (path === "/invite") {
    site.invites.push({ at, page: String(body.page), email: String(body.email) });
  } else if (path === "/cancel") {
    site.cancels.push({ at, page: String(body.page) });
  } else if (path === "/ev") {
    site.events.push({ at, page: String(body.page), type: String(body.type), x: Number(body.x), y: Number(body.y), vis: String(body.vis), focus: body.focus === true, inner: String(body.inner) });
    if (site.events.length > 2000) {
      site.events.splice(0, 1000);
    }
  } else {
    site.layouts.push({ at, page: String(body.page), width: Number(body.width), height: Number(body.height), buttons: body.buttons as Layout["buttons"], vis: String(body.vis), focus: body.focus === true, kind: String(body.kind ?? ""), inst: String(body.inst ?? "") });
    if (site.layouts.length > 4000) {
      site.layouts.splice(0, 2000);
    }
  }
}

export class Site {
  readonly taps: Tap[] = [];
  readonly layouts: Layout[] = [];
  readonly events: PageEvent[] = [];
  /** Case 31's console: the invitations and cancellations its pages received. */
  readonly invites: { at: number; page: string; email: string }[] = [];
  readonly cancels: { at: number; page: string }[] = [];
  readonly requests: { at: number; path: string }[] = [];
  /** The runs whose identity page was told the person finished elsewhere (`move`), and when the shop page of each was first asked for after its identity page was shown. */
  readonly moves = new Set<string>();
  readonly shown = new Set<string>();
  readonly arrivals = new Map<string, number>();
  readonly identityOrigin: string;
  /** When the slow page of a run was asked for, and when it was answered, by run. */
  readonly slowAsked = new Map<string, number>();
  readonly slowAnswered = new Map<string, number>();
  readonly spki: string;
  readonly origin: string;
  readonly #server: ReturnType<typeof createHttps>;

  private constructor(port: number, server: ReturnType<typeof createHttps>, spki: string) {
    this.#server = server;
    this.spki = spki;
    this.origin = `https://shop.example.com:${port}`;
    this.identityOrigin = `https://${IDENTITY_HOST}:${port}`;
  }

  static async start(port: number): Promise<Site> {
    const dir = mkdtempSync(join(tmpdir(), "rig-site-"));
    mkdirSync(dir, { recursive: true });
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=shop.example.com", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")],
      { stdio: "ignore" },
    );
    const spki = execFileSync("sh", ["-c", `openssl x509 -pubkey -noout -in '${join(dir, "cert.pem")}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`])
      .toString()
      .trim();
    const holder: { site?: Site } = {};
    const server = createHttps({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (request, response) => {
      const parsed = new URL(request.url ?? "/", "https://x");
      const path = parsed.pathname;
      const run = parsed.searchParams.get("r") ?? "";
      const identity = (request.headers.host ?? "").split(":")[0] === IDENTITY_HOST;
      holder.site?.requests.push({ at: now(), path });
      if (identity && request.method === "GET" && path === "/state") {
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ go: holder.site?.moves.has(run) === true }));
        return;
      }
      if (!identity && request.method === "GET" && path === "/p" && holder.site?.shown.has(run) === true && !holder.site.arrivals.has(run)) {
        holder.site.arrivals.set(run, now());
      }
      if (request.method === "POST" && (path === "/tap" || path === "/layout" || path === "/ev" || path === "/invite" || path === "/cancel")) {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          try {
            if (holder.site !== undefined) {
              noted(holder.site, path, JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
            }
          } catch {
            // a page that posts nonsense logs nothing
          }
          response.writeHead(204).end();
        });
        return;
      }
      if (identity) {
        holder.site?.shown.add(run);
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(identityHtml(holder.site?.origin ?? ""));
        return;
      }
      if (!identity && request.method === "GET" && (path === "/org" || path === "/people" || path === "/licensing")) {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(appHtml(path.slice(1) as AppKind, run));
        return;
      }
      if (path === "/slow") {
        // a page whose server is slow to answer: the task's open of it is in Chrome's hands for `ms` before the page commits, then it is the ordinary page
        const query = parsed.searchParams;
        holder.site?.slowAsked.set(run, now());
        const timer = setTimeout(() => {
          holder.site?.slowAnswered.set(run, now());
          response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(pageHtml(run));
        }, Number(query.get("ms") ?? 24_000));
        response.on("close", () => clearTimeout(timer));
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(pageHtml(new URL(request.url ?? "/", "https://x").searchParams.get("r") ?? ""));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve());
    });
    const site = new Site(port, server, spki);
    holder.site = site;
    log(`site up on ${site.origin}`);
    return site;
  }

  /** The URL of the page for run `run`. */
  url(run: string): string {
    return `${this.origin}/p?r=${encodeURIComponent(run)}`;
  }

  /** The URL of page `kind` of the org console for run `run`. */
  appUrl(run: string, kind: AppKind): string {
    return `${this.origin}/${kind}?r=${encodeURIComponent(run)}`;
  }

  /** The URL of the sign-in page for run `run`, in one of its modes. */
  identityUrl(run: string, mode: IdentityMode): string {
    return `${this.identityOrigin}/signin?r=${encodeURIComponent(run)}&m=${mode}`;
  }

  /** The person finished the sign-in page of `run` somewhere else: it goes on to the shop page within half a second. */
  move(run: string): number {
    this.moves.add(run);
    return now();
  }

  /** The URL of the slow page for run `run`: its server answers after `ms`. */
  slowUrl(run: string, ms: number): string {
    return `${this.origin}/slow?r=${encodeURIComponent(run)}&ms=${ms}`;
  }

  /** The newest layout the page of `run` reported, with the center of button `id` in the page's CSS pixels. */
  target(run: string, id: string = "go", kind?: AppKind): { readonly x: number; readonly y: number; readonly layout: Layout } | undefined {
    for (let at = this.layouts.length - 1; at >= 0; at -= 1) {
      const layout = this.layouts[at];
      if (layout?.page === run && (kind === undefined || layout.kind === kind)) {
        const button = layout.buttons[id];
        return button === undefined ? undefined : { x: Math.round(button.x + button.w / 2), y: Math.round(button.y + button.h / 2), layout };
      }
    }
    return undefined;
  }

  /** What the page of `run` heard since `since` (ms on the page's clock, the rig's), newest last, each at its ms from `zero` (the tap: before it is negative). */
  eventsOf(run: string, since: number, zero = since): string[] {
    const heard = this.events.filter((each) => each.page === run && each.at >= since);
    const lines: string[] = [];
    for (const each of heard) {
      lines.push(`${each.at - zero}ms ${each.type} ${Math.round(each.x)},${Math.round(each.y)} ${each.vis}${each.focus ? "" : " nofocus"} ${each.inner}`);
    }
    return lines.length > 24 ? [...lines.slice(0, 12), `... ${lines.length - 24} more`, ...lines.slice(-12)] : lines;
  }

  /** The newest layout the page of `run` posted: how long ago, whether the page was visible and focused. */
  lastLayoutOf(run: string): string {
    for (let at = this.layouts.length - 1; at >= 0; at -= 1) {
      const layout = this.layouts[at];
      if (layout?.page === run) {
        return `${now() - layout.at}ms ago ${layout.vis}${layout.focus ? "" : " nofocus"} ${layout.width}x${layout.height}`;
      }
    }
    return "none";
  }

  tapsOf(run: string): Tap[] {
    return this.taps.filter((tap) => tap.page === run);
  }

  /** Every size the pages of `run` reported for themselves (`innerWidth x innerHeight`) since `since`, with the page and when. */
  sizesOf(run: string, since: number): { at: number; kind: string; inst: string; size: string }[] {
    return this.layouts.filter((each) => each.page === run && each.at >= since).map((each) => ({ at: each.at, kind: each.kind, inst: each.inst, size: `${each.width}x${each.height}` }));
  }

  close(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }
}
