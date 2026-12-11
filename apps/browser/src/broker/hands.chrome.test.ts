// A person's hands in a real Chrome (the browser-box spec, rule 200): a page a form's submission made is never sent again by a `reload` that does not say so,
// however often it was loaded again before and whoever loaded it; and a text of several lines goes into a field without a key. It runs only when asked, with
// SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own and a server on this machine's loopback.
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
const WHOLE = 42;

const FORM = (action: string): string =>
  `<!doctype html><title>Form</title><form method=post action="${action}"><input name=a value=1><button>Pay</button></form>`;
const EDITORS = `<!doctype html><title>Editors</title>
<form id=f action="/sent"><textarea id=t aria-label="Message"></textarea></form>
<div id=e contenteditable role=textbox aria-label="Chat"></div>
<p id=log></p>
<script>
const seen = [];
const say = (word) => { seen.push(word); document.getElementById("log").textContent = "log " + seen.join(" "); };
for (const id of ["t", "e"]) {
  const field = document.getElementById(id);
  field.addEventListener("keydown", (event) => say(id + ":keydown:" + event.key));
  field.addEventListener("beforeinput", (event) => say(id + ":" + event.inputType));
}
document.getElementById("f").addEventListener("submit", () => say("submitted"));
</script>`;

interface Site {
  readonly server: Server;
  readonly origin: string;
  posts(): number;
}

/** A site with a form that posts: `/pay` answers with a plain page, `/pay-self` with one that loads itself again once, as a page's own script may. */
async function site(): Promise<Site> {
  let posts = 0;
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (request.method === "POST") {
      posts += 1;
      const again = request.url === "/pay-self" ? "<script>if (!sessionStorage.again) { sessionStorage.again = 1; location.reload(); }</script>" : "";
      request.resume();
      request.on("end", () => response.end(`<!doctype html><title>Paid</title><h1>Paid ${posts}</h1><a href="/other">Other</a>${again}`));
      return;
    }
    const pages: Readonly<Record<string, string>> = { "/": FORM("/pay"), "/self": FORM("/pay-self"), "/editors": EDITORS };
    response.end(pages[request.url ?? ""] ?? "<!doctype html><title>Other</title><h1>Other</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://localhost:${(server.address() as AddressInfo).port}`, posts: () => posts };
}

let calls = 0;
const call = (op: string, args: object = {}): RunningCall =>
  ({ callId: `r${++calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: WHOLE }) as RunningCall;

async function withChrome<T>(run: (driver: BrowserDriver, web: Site, attachAgain: () => Promise<BrowserDriver>) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "hands-"));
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
    // A second driver on the same Chrome is what a broker that started again is: it finds the tabs as they are.
    return await run(await BrowserDriver.attach(cdp), web, () => BrowserDriver.attach(cdp));
  } finally {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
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

const REFUSED = { outcome: "refused", code: "wrong_kind", detail: "resends_form" };

describe.skipIf(CHROME === undefined)("reload, in a real Chrome", () => {
  it("never sends a form again unsaid: not the first time, and not after the form was sent again once and Chrome calls the entry a reload", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/` }));
      await driver.act(call("click", nodeOf(page, "button", "Pay")));
      expect(web.posts()).toBe(1);
      await expect(driver.act(call("reload"))).rejects.toMatchObject(REFUSED);
      expect((await driver.act(call("reload", { resend: true }))).split("\n")[0]).toBe("Loaded the page again, which sent its form again.");
      expect(web.posts()).toBe(2);
      for (let again = 0; again < 2; again++) {
        await expect(driver.act(call("reload"))).rejects.toMatchObject(REFUSED);
      }
      expect(web.posts()).toBe(2);
      // Away to another page, which is loaded again freely, and back: the form's page is still a form's.
      const paid = await driver.observe({ minor: WHOLE }, call("observe"));
      await driver.act(call("click", nodeOf(paid, "link", "Other")));
      expect((await driver.act(call("reload"))).split("\n")[0]).toBe("Loaded the page again.");
      await driver.act(call("back"));
      await expect(driver.act(call("reload"))).rejects.toMatchObject(REFUSED);
      expect(web.posts()).toBe(2);
    });
  }, 60_000);

  it("never sends a form again unsaid after the broker started again: a driver that attaches to the tab as it is finds an entry Chrome calls a reload", async () => {
    await withChrome(async (driver, web, attachAgain) => {
      const page = await driver.act(call("open", { url: `${web.origin}/` }));
      await driver.act(call("click", nodeOf(page, "button", "Pay")));
      await driver.act(call("reload", { resend: true }));
      expect(web.posts()).toBe(2);
      const restarted = await attachAgain();
      await expect(restarted.act(call("reload"))).rejects.toMatchObject(REFUSED);
      expect(web.posts()).toBe(2);
      expect((await restarted.act(call("reload", { resend: true }))).split("\n")[0]).toBe("Loaded the page again, which sent its form again.");
      expect(web.posts()).toBe(3);
    });
  }, 60_000);

  it("never sends a form again unsaid after the page loaded itself again, as soon as it had loaded", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/self` }));
      await driver.act(call("click", nodeOf(page, "button", "Pay")));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      // The form was sent, and sent again by the page's own script.
      expect(web.posts()).toBe(2);
      await expect(driver.act(call("reload"))).rejects.toMatchObject(REFUSED);
      expect(web.posts()).toBe(2);
    });
  }, 60_000);
});

describe.skipIf(CHROME === undefined)("a text of several lines, in a real Chrome", () => {
  const letter = "Dear Ana,\n\nThank you.\nBen";

  it("goes into a text area with its line breaks and no key, and its form is not submitted", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/editors` }));
      const after = await driver.act(call("type", { ...nodeOf(page, "textbox", "Message"), text: letter, multiline: true }));
      const log = after.split("\n").find((line) => line.includes('"log ')) ?? "";
      expect(log).not.toContain("keydown");
      expect(log).not.toContain("submitted");
      expect(log).toContain("t:insertText");
      // The field holds every word (a value is written with its line breaks taken out, rule 35).
      expect(after).toContain('= "Dear Ana,Thank you.Ben"');
    });
  }, 60_000);

  it("goes into an editable region with no key event at all; what the region is told is an insertion of text, or of a line break or paragraph", async () => {
    await withChrome(async (driver, web) => {
      const page = await driver.act(call("open", { url: `${web.origin}/editors` }));
      const after = await driver.act(call("type", { ...nodeOf(page, "textbox", "Chat"), text: letter, multiline: true }));
      const log = after.split("\n").find((line) => line.includes('"log ')) ?? "";
      expect(log).not.toContain("keydown");
      const kinds = new Set([...log.matchAll(/e:(insert[A-Za-z]+)/gu)].map((found) => found[1]));
      expect(kinds.size).toBeGreaterThan(0);
      // Pinned, so a Chrome that starts telling an editor something else is noticed: an editor that sends on `insertParagraph` would send here.
      expect([...kinds].sort()).toEqual(INSERTS_SEEN);
    });
  }, 60_000);
});

/** The `beforeinput` kinds Chrome gives an editable region for a text with line breaks inserted through DevTools. */
const INSERTS_SEEN = ["insertText"];
