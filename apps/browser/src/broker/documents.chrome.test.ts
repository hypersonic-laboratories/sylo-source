// The documents an errand ends with, in a real Chrome (the browser-box spec, rules 42, 136 and 137, change `printed-and-downloaded-pdfs`): a page's Print
// button becomes a PDF kept as a download of its window, and a PDF a page opens is downloaded where Chrome's viewer showed it. Chrome runs with the two
// settings the box's policies set (`PrintingEnabled` false, `AlwaysOpenPdfExternally` true) as profile preferences, which is where those policies put them;
// without them, as the last case shows, an observation of a PDF reads only the viewer. It runs only when asked, with SYLO_CHROME the path of a Chrome for
// Testing (or Chrome) binary; SYLO_HEADLESS=1 runs it headless (the box's Chrome is not).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readObservation } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import { Cdp } from "./cdp.ts";
import { Downloads } from "./downloads.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: whether Chrome runs headless.
const HEADLESS = process.env.SYLO_HEADLESS === "1";

/** A one-page PDF whose page says `text`, as a site's bill is. */
function pdf(text: string): Buffer {
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, at) => {
    offsets.push(out.length);
    out += `${at + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const PAGES: Readonly<Record<string, string>> = {
  "/receipt": `<!doctype html><title>Receipt 42</title><h1>Receipt 42</h1><p>Total 12.50</p>
<button onclick="window.print(); document.getElementById('n').textContent = 'Printed'">Print receipt</button><p id=n>Not printed</p>`,
  "/framed": `<!doctype html><title>Order</title><h1>Order 7</h1>
<button onclick="const f = document.createElement('iframe'); document.body.append(f); f.contentDocument.write('<p>Order 7</p>'); f.contentWindow.print()">Print order</button>`,
  "/account": `<!doctype html><title>Account</title><label>Password <input type=password></label>
<button onclick="window.print()">Print page</button>`,
  "/bills": `<!doctype html><title>Bills</title><a href="/bill.pdf">Your bill</a>`,
  "/statement": `<!doctype html><title>Statement</title><button onclick="window.print()">Print statement</button>
<div style="height: 3000px"></div><p>Card on file 4111 1111 1111 1111</p>`,
  "/search": `<!doctype html><title>Search</title><input aria-label=Search value="flights to Lisbon"><button onclick="window.print()">Print results</button>`,
};

let calls = 0;
const call = (op: string, args: object = {}): RunningCall =>
  ({ callId: `r${++calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 44 }) as RunningCall;

interface Box {
  readonly driver: BrowserDriver;
  readonly downloads: Downloads;
  readonly origin: string;
}

async function withChrome(boxSettings: boolean, run: (box: Box) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "documents-"));
  mkdirSync(join(dir, "profile", "Default"), { recursive: true });
  if (boxSettings) {
    writeFileSync(
      join(dir, "profile", "Default", "Preferences"),
      JSON.stringify({ printing: { enabled: false }, plugins: { always_open_pdf_externally: true } }),
    );
  }
  const server: Server = createServer((request, response) => {
    if (request.url === "/bill.pdf") {
      response.writeHead(200, { "content-type": "application/pdf" }).end(pdf("Electricity bill total 84.20"));
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end(PAGES[request.url ?? ""] ?? "<!doctype html><title>Other</title>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const chrome = spawn(
    CHROME ?? "",
    [
      ...(HEADLESS ? ["--headless=new"] : []),
      `--user-data-dir=${dir}/profile`,
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-pipe",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  try {
    const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const driver = await BrowserDriver.attach(cdp);
    const downloads = new Downloads({ folder: join(dir, "downloads") });
    await downloads.attach(cdp, (frameId) => driver.windowOfFrame(frameId));
    // As the runtime wires it: no fill, payment or checkout is pending in these pages, and no person holds the window.
    driver.keepsPrints({ pending: () => new Set(), held: async () => false, keep: (frameId, file, bytes) => downloads.made(frameId, file, bytes) });
    await run({ driver, downloads, origin: `http://localhost:${(server.address() as AddressInfo).port}` });
  } finally {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The button of the page whose name holds `name`, as a call names it. */
function button(text: string, name: string): { ref: string; role: string; name: string } {
  const read = readObservation(text);
  const found = read.ok ? read.observation.nodes.find((each) => each.role === "button" && (each.name ?? "").includes(name)) : undefined;
  if (found?.ref === undefined) {
    throw new Error(`no button "${name}" in:\n${text}`);
  }
  return { ref: found.ref, role: "button", name: found.name ?? "" };
}

const first = (text: string): string => text.split("\n")[0] ?? "";

/** The records of the call's window once none is still coming. */
async function records(box: Box): Promise<ReturnType<Downloads["list"]>> {
  for (let tries = 0; ; tries++) {
    const listed = box.downloads.list(box.driver.windowName(call("downloads")));
    if ((listed.length > 0 && listed.every((record) => record.state !== "coming")) || tries >= 40) {
      return listed;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe.skipIf(CHROME === undefined)("the documents an errand ends with, in a real Chrome", () => {
  it("makes a page's print a PDF kept as a download, and the page's script goes on past its print", async () => {
    await withChrome(true, async (box) => {
      const page = await box.driver.act(call("open", { url: `${box.origin}/receipt` }));
      const started = Date.now();
      const clicked = await box.driver.act(call("click", button(page, "Print receipt")));
      expect(Date.now() - started).toBeLessThan(5000);
      expect(first(clicked)).toContain("The page asked to print, and the browser saved the page as a PDF, d1, in place of printing it.");
      expect(clicked).toContain("Printed");
      expect(await records(box)).toEqual([expect.objectContaining({ download: "d1", file: "Receipt 42.pdf", state: "done", type: "pdf" })]);
      expect(new TextDecoder().decode((await box.downloads.part("d1", 1)).subarray(0, 5))).toBe("%PDF-");
    });
  }, 120_000);

  it("makes none of a frame's print, nor of a page with a password field, and says so", async () => {
    await withChrome(true, async (box) => {
      const framed = await box.driver.act(call("open", { url: `${box.origin}/framed` }));
      expect(first(await box.driver.act(call("click", button(framed, "Print order"))))).toContain("A frame of the page asked to print");
      const account = await box.driver.act(call("open", { url: `${box.origin}/account` }));
      expect(first(await box.driver.act(call("click", button(account, "Print page"))))).toContain("made no PDF of it: the page holds a filled field");
      expect(box.downloads.list(box.driver.windowName(call("downloads")))).toEqual([]);
    });
  }, 120_000);

  it("makes none of a page that shows a card number past its visible area, or has a filled field, which a PDF would hold uncovered", async () => {
    await withChrome(true, async (box) => {
      const statement = await box.driver.act(call("open", { url: `${box.origin}/statement` }));
      expect(first(await box.driver.act(call("click", button(statement, "Print statement"))))).toContain("made no PDF of it: the page holds a filled field");
      const search = await box.driver.act(call("open", { url: `${box.origin}/search` }));
      expect(first(await box.driver.act(call("click", button(search, "Print results"))))).toContain("made no PDF of it: the page holds a filled field");
      expect(box.downloads.list(box.driver.windowName(call("downloads")))).toEqual([]);
    });
  }, 120_000);

  it("downloads a PDF a page opens, by a link or an address, where its viewer showed it", async () => {
    await withChrome(true, async (box) => {
      const bills = await box.driver.act(call("open", { url: `${box.origin}/bills` }));
      const read = readObservation(bills);
      const link = read.ok ? read.observation.nodes.find((each) => each.role === "link") : undefined;
      await box.driver.act(call("click", { ref: link?.ref, role: "link", name: link?.name }));
      expect(await records(box)).toEqual([expect.objectContaining({ download: "d1", file: "bill.pdf", state: "done", type: "pdf" })]);
      expect(first(await box.driver.act(call("open", { url: `${box.origin}/bill.pdf` })))).toBe(
        `Opened ${box.origin}/bill.pdf, which the browser saved as a download. Outcome: no change.`,
      );
      await box.downloads.end("d1");
      expect(await records(box)).toEqual([expect.objectContaining({ download: "d2", file: "bill.pdf", state: "done", type: "pdf" })]);
    });
  }, 120_000);

  it("reads only the viewer's toolbar of a PDF Chrome shows, without the box's setting: none of the bill's words", async () => {
    await withChrome(false, async (box) => {
      await box.driver.act(call("open", { url: `${box.origin}/bill.pdf` }));
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const seen = await box.driver.observe({ minor: 44 }, call("observe"));
      expect(seen).not.toContain("Electricity bill");
      expect(box.downloads.list(box.driver.windowName(call("downloads")))).toEqual([]);
    });
  }, 120_000);
});
