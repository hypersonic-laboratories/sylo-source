// The box's eyes and hands in a real Chrome (the browser-box spec, change `eyes-and-hands`): a page settles on its own signals, a long poll holds nothing,
// every action says what it did, a cover is named, a typed field is read back (one drawn as dots only by its length), a list is chosen from by the start of
// an option, a combobox that opens a field of its own takes the text there, words drawn transparent are not read, a new ref is marked, a long page keeps its
// end, and a page another connection changed says so. It runs only when asked, with SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it
// starts one headless Chrome of its own and a server on this machine's loopback. `SYLO_SETTLE_TIMES=1` also prints the median time an action took.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readObservation } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: the switch that prints the times an action took.
const TIMES = process.env.SYLO_SETTLE_TIMES === "1";
const EYES = 44;

const PAGES: Readonly<Record<string, string>> = {
  "/banner": `<!doctype html><title>Banner</title><h1>Checkout</h1>
<div style="opacity:0"><p>Payment successful</p><h2>Thank you</h2></div>
<p>Review your order</p><button onclick="document.getElementById('n').textContent='Saved'">Save</button><p id=n>Not saved</p>
<button>Nothing</button><a href="/other">Other</a>`,
  "/cover": `<!doctype html><title>Cover</title><button id=buy style="position:absolute;left:40px;top:200px;width:200px;height:40px">Buy</button>
<div role=dialog aria-label="Cookie settings" style="position:fixed;left:0;top:0;width:100%;height:100%;background:rgba(0,0,0,.3)">
<button style="position:absolute;left:500px;top:20px">Accept all</button></div>`,
  "/select": `<!doctype html><title>Select</title><select aria-label="Country"><option>Canada</option><option>Mexico</option><option value=us>United States</option>
<option>United Kingdom</option></select><input type=date aria-label="Arrival">`,
  "/combo": `<!doctype html><title>Combo</title><div role=combobox aria-label="City" aria-expanded=false tabindex=0 id=c style="width:200px;height:30px;border:1px solid">Pick a city</div>
<div id=pop hidden><input aria-label="City search" id=s></div>
<script>c.addEventListener("click", () => { pop.hidden = false; c.setAttribute("aria-expanded", "true"); s.focus(); });</script>`,
  "/poll": `<!doctype html><title>Poll</title><button onclick="document.getElementById('n').textContent='Clicked'">Go</button><p id=n>Waiting</p>
<script>fetch("/hold").catch(() => {});</script>`,
  "/fields": `<!doctype html><title>Fields</title><input aria-label="Door number" style="-webkit-text-security:disc"><input aria-label="Note" maxlength=5>
<input aria-label="Long" id=l><p id=log></p>
<script>l.addEventListener("keydown", (e) => { log.textContent = "keydown " + e.key; });</script>`,
  "/crowded": `<!doctype html><title>Crowded</title>${Array.from({ length: 80 }, (_, at) => `<span style="opacity:0">faded ${at}</span>`).join("")}
<input aria-label="Door number" value="8642" style="-webkit-text-security:disc">
<div style="opacity:0"><input aria-label="Locker" value="1357" style="-webkit-text-security:square"></div>`,
  "/motion": `<!doctype html><title>Motion</title><style>#menu{display:none} #m:hover #menu{display:block}</style>
<div id=m><button>Menu</button><div id=menu><a href="/a">Account</a></div></div><p>Calm</p>
<div style="height:3000px">Tall</div><p>Bottom words</p>`,
  "/grow": `<!doctype html><title>Grow</title><button onclick="const b=document.createElement('button');b.textContent='Added';document.body.append(b)">Add</button>`,
  "/long": `<!doctype html><title>Long</title>${Array.from({ length: 1500 }, (_, at) => `<a href="/p${at}">Product number ${at} with a long name to fill the page</a>`).join("")}
<div role=dialog aria-label="Basket"><button>Done</button></div>`,
};

interface Site {
  readonly server: Server;
  readonly origin: string;
}

async function site(): Promise<Site> {
  const server = createServer((request, response) => {
    if (request.url === "/hold") {
      // A long poll: answered never while the test runs.
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end(PAGES[request.url ?? ""] ?? "<!doctype html><title>Other</title><h1>Other</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://localhost:${(server.address() as AddressInfo).port}` };
}

let calls = 0;
const call = (op: string, args: object = {}, connection = 1): RunningCall =>
  ({ callId: `r${++calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection, minor: EYES }) as RunningCall;

async function withChrome<T>(run: (driver: BrowserDriver, web: Site) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "eyes-"));
  const web = await site();
  const chrome = spawn(
    CHROME ?? "",
    [
      "--headless=new",
      `--user-data-dir=${dir}/profile`,
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--remote-debugging-pipe",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  try {
    const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return await run(await BrowserDriver.attach(cdp), web);
  } finally {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    web.server.closeAllConnections();
    web.server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The node of a page with this role whose name holds `name`, as a call names it. */
function nodeOf(text: string, role: string, name: string): { ref: string; role: string; name: string } {
  const read = readObservation(text);
  const found = read.ok ? read.observation.nodes.find((each) => each.role === role && (each.name ?? "").includes(name)) : undefined;
  if (found?.ref === undefined) {
    throw new Error(`no ${role} "${name}" in:\n${text}`);
  }
  return { ref: found.ref, role, name: found.name ?? "" };
}

const first = (text: string): string => text.split("\n")[0] ?? "";
const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

describe.skipIf(CHROME === undefined)("the box's eyes and hands, in a real Chrome", () => {
  it("reads no words drawn transparent, says what each action did, and marks a ref new to the look", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/banner` }));
      expect(readObservation(page).ok).toBe(true);
      expect(page).not.toContain("Payment successful");
      expect(page).not.toContain("Thank you");
      expect(page).toContain("Review your order");
      expect(first(page)).toContain(`Outcome: navigated to "${web.origin}/banner".`);
      expect(first(await driver.act(call("click", nodeOf(page, "button", "Save"))))).toBe(
        `Clicked ${nodeOf(page, "button", "Save").ref}. Outcome: page changed.`,
      );
      expect(first(await driver.act(call("click", nodeOf(page, "button", "Nothing"))))).toBe(
        `Clicked ${nodeOf(page, "button", "Nothing").ref}. Outcome: no change.`,
      );
      expect(first(await driver.act(call("click", nodeOf(page, "link", "Other"))))).toContain(`Outcome: navigated to "${web.origin}/other".`);

      const grow = await driver.act(call("open", { url: `${web.origin}/grow` }));
      const added = await driver.act(call("click", nodeOf(grow, "button", "Add")));
      const read = readObservation(added);
      expect(read.ok && read.observation.nodes.find((node) => node.name === "Added")?.fresh).toBe(true);
      expect(read.ok && read.observation.nodes.find((node) => node.name === "Add")?.fresh).toBeUndefined();
      expect(added).toMatch(/\n {2}\*e\d+ button "Added"/u);
    });
  }, 60_000);

  it("names the dialog that covers a button, and settles past a long poll", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/cover` }));
      const refused = await driver.act(call("click", nodeOf(page, "button", "Buy"))).catch((error: unknown) => error);
      expect(refused).toMatchObject({ outcome: "refused", code: "obscured" });
      const [, x = "0", y = "0"] = String((refused as { detail?: string }).detail).match(/^at_(\d+)_(\d+)$/u) ?? [];
      expect(first(await driver.act(call("click_at", { x: Number(x), y: Number(y), probe: true })))).toBe(
        `No control at ${x},${y}, inside dialog "Cookie settings". Outcome: no change.`,
      );

      const poll = await driver.act(call("open", { url: `${web.origin}/poll` }));
      const started = Date.now();
      const clicked = await driver.act(call("click", nodeOf(poll, "button", "Go")));
      expect(Date.now() - started).toBeLessThan(1500);
      expect(first(clicked)).not.toContain("still loading");
      expect(clicked).toContain('"Clicked"');
    });
  }, 60_000);

  it("chooses an option by the start of its name, reads a typed field back, and types into the field a combobox opens", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/select` }));
      const country = nodeOf(page, "combobox", "Country");
      expect(await driver.act(call("select", { ...country, option: "mex" }))).toContain('combobox "Country" = "Mexico"');
      // Two options start with "united": neither is chosen.
      await expect(driver.act(call("select", { ...country, option: "united" }))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await driver.act(call("select", { ...country, option: "united s" }))).toContain('= "United States"');
      expect(first(await driver.act(call("type", { ...nodeOf(page, "spinbutton", "Year"), text: "2026-12-24" })))).toContain("holds 2026-12-24");

      const fields = await driver.act(call("open", { url: `${web.origin}/fields` }));
      const door = await driver.act(call("type", { ...nodeOf(fields, "textbox", "Door number"), text: "4711" }));
      expect(first(door)).toContain("The field now holds 4 characters, hidden.");
      expect(door).not.toContain("4711");
      expect(door).toMatch(/textbox "Door number" \[[^\]]*filled/u);
      // The page cut the text to its five characters: the read-back says what the field holds.
      expect(first(await driver.act(call("type", { ...nodeOf(fields, "textbox", "Note"), text: "abcdefgh" })))).toContain('The field now shows "abcde".');
      // A text too long for keys is inserted, and its last character still comes as a key.
      const long = await driver.act(call("type", { ...nodeOf(fields, "textbox", "Long"), text: "a text of more than forty characters, ending in z" }));
      expect(long).toContain('"keydown z"');

      const combo = await driver.act(call("open", { url: `${web.origin}/combo` }));
      const typed = await driver.act(call("type", { ...nodeOf(combo, "combobox", "City"), text: "Paris" }));
      expect(typed).toContain('textbox "City search" = "Paris"');
    });
  }, 60_000);

  it("hides a dotted field's value however many transparent elements come first, or inside one, and says a scroll or a hover changed the page", async () => {
    await withChrome(async (driver, web) => {
      const crowded = await driver.act(call("open", { url: `${web.origin}/crowded` }));
      expect(crowded).not.toContain("8642");
      expect(crowded).not.toContain("1357");
      expect(crowded).toMatch(/textbox "Door number" \[[^\]]*filled/u);
      // The transparent scan stops at its bound (the first 64 are left out, the rest listed as before); the dotted scan has none.
      expect(crowded).not.toContain('"faded 0"');
      expect(crowded).toContain('"faded 79"');

      const motion = await driver.act(call("open", { url: `${web.origin}/motion` }));
      expect(first(await driver.act(call("hover", nodeOf(motion, "button", "Menu"))))).toBe(
        `Moved the pointer over ${nodeOf(motion, "button", "Menu").ref}. Outcome: page changed.`,
      );
      expect(first(await driver.act(call("scroll", { direction: "down", amount: 10 })))).toBe("Scrolled down 10 screens. Outcome: page changed.");
      // At the page's end, a scroll moves nothing and says so.
      expect(first(await driver.act(call("scroll", { direction: "down", amount: 10 })))).toBe("Scrolled down 10 screens. Outcome: no change.");
    });
  }, 60_000);

  it("keeps a long page's end, and tells a connection that another one changed its window's page", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/long` }));
      const read = readObservation(page);
      expect(read.ok && read.observation.gap).toBeGreaterThan(0);
      expect(page).toMatch(/\n\[more not shown here: \d+ more lines\]\n/u);
      expect(page).toContain('button "Done"');
      expect([...page].length).toBeLessThanOrEqual(20_000);

      const banner = await driver.act(call("open", { url: `${web.origin}/banner` }));
      await driver.act(call("click", nodeOf(banner, "button", "Save"), 2));
      expect(first(await driver.observe({ minor: EYES }, call("observe")))).toBe(
        "The page changed since your last look: another call acted in this window. The page below is as it is now.",
      );
      expect(first(await driver.observe({ minor: EYES }, call("observe")))).toBe('Page: "Banner"');
    });
  }, 60_000);

  it.skipIf(!TIMES)(
    "times each action on the fixtures",
    async () => {
      await withChrome(async (driver, web) => {
        const times: number[] = [];
        const timed = async (made: RunningCall): Promise<string> => {
          const started = Date.now();
          const text = await driver.act(made);
          times.push(Date.now() - started);
          return text;
        };
        for (let round = 0; round < 3; round++) {
          const page = await timed(call("open", { url: `${web.origin}/banner` }));
          await timed(call("click", nodeOf(page, "button", "Save")));
          await timed(call("click", nodeOf(page, "button", "Nothing")));
          await timed(call("scroll", { direction: "down" }));
          await timed(call("click", nodeOf(page, "link", "Other")));
          const poll = await timed(call("open", { url: `${web.origin}/poll` }));
          await timed(call("click", nodeOf(poll, "button", "Go")));
          const select = await timed(call("open", { url: `${web.origin}/select` }));
          await timed(call("select", { ...nodeOf(select, "combobox", "Country"), option: "Mexico" }));
          const fields = await timed(call("open", { url: `${web.origin}/fields` }));
          await timed(call("type", { ...nodeOf(fields, "textbox", "Note"), text: "abc" }));
        }
        process.stderr.write(`settle: ${times.length} actions, median ${median(times)} ms, all ${JSON.stringify(times)}\n`);
      });
    },
    120_000,
  );
});
