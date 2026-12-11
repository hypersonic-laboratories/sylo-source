// A read's context and the box's downloads, against a real Chrome (the browser-box spec, rules 64 and 136): the broker's own `Downloads` and
// `BrowserDriver.read`, wired as the runtime wires them. Chrome says "events enabled" once for the whole DevTools session, so the call that
// confines a read's context must not switch it off for the tabs: a tab's download after a read is still recorded, capped and typed, and the read's
// own leaves nothing in the box's folder. It runs only when asked, with SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it
// starts one Chrome of its own, with a profile in a temporary directory. SYLO_DL_RUNS is the number of rounds (default 4), SYLO_HEADLESS=1 runs
// Chrome headless.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";
import { Downloads } from "./downloads.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: how many rounds to run.
const RUNS = Number(process.env.SYLO_DL_RUNS ?? 4);
// biome-ignore lint/style/noProcessEnv: whether Chrome runs headless.
const HEADLESS = process.env.SYLO_HEADLESS === "1";

const CSV = "item,price\nlamp,cheap\n";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const AUTO =
  '<!doctype html><title>Auto</title><p>A page that downloads.</p><script>const a = document.createElement("a"); a.href = "/statement.csv"; a.download = "auto.csv"; document.body.append(a); a.click();</script>';
const FILES = "<!doctype html><title>Your files</title><h1>Your files</h1>";

let dir = "";
let chrome: ChildProcess;
let cdp: Cdp;
let driver: BrowserDriver;
let downloads: Downloads;
let server: Server;
let origin = "";
let folder = "";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function call(op: string, args: Record<string, unknown>) {
  return {
    callId: `c${randomUUID()}`,
    op,
    args,
    deadline: Date.now() + 30_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: 11,
  };
}

/** The records of the window the tab is in, once none is still coming. */
async function settled(wanted: number): Promise<ReturnType<Downloads["list"]>> {
  const window = driver.windowName(call("downloads", {}));
  for (let tries = 0; ; tries++) {
    await downloads.sweep();
    const records = downloads.list(window);
    if ((records.length >= wanted && records.every((record) => record.state !== "coming")) || tries >= 40) {
      return records;
    }
    await sleep(250);
  }
}

/** A download the page in the tab begins by a script, as a click on a link of it does. */
async function download(session: string, path: string): Promise<void> {
  const expression = `const a = document.createElement("a"); a.href = "${path}"; a.download = ""; document.body.append(a); a.click();`;
  await cdp.send("Runtime.evaluate", { expression }, { sessionId: session });
}

describe.skipIf(CHROME === undefined)("a read's context against the box's downloads", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "downloads-chrome-"));
    folder = join(dir, "box-downloads");
    mkdirSync(folder, { recursive: true });
    server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path === "/statement.csv") {
        res.writeHead(200, { "content-type": "text/csv" }).end(CSV);
      } else if (path === "/photo.png") {
        res.writeHead(200, { "content-type": "image/png" }).end(PNG);
      } else {
        res.writeHead(200, { "content-type": "text/html" }).end(path === "/auto" ? AUTO : FILES);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // A read refuses a page on the loopback by its name, so the page has a public one that Chrome maps to it.
    origin = `http://shop.example.com:${(server.address() as { port: number }).port}`;
    chrome = spawn(
      CHROME ?? "",
      [
        ...(HEADLESS ? ["--headless=new"] : []),
        `--user-data-dir=${dir}/profile`,
        "--use-mock-keychain",
        "--password-store=basic",
        "--no-first-run",
        "--no-sandbox",
        "--host-resolver-rules=MAP shop.example.com 127.0.0.1",
        "--remote-debugging-pipe",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await sleep(2000);
    driver = await BrowserDriver.attach(cdp);
    downloads = new Downloads({ folder, reads: `${folder}-reads` });
    await downloads.attach(cdp, (frameId) => driver.windowOfFrame(frameId));
  }, 60_000);

  afterAll(async () => {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("keeps recording, typing and removing a tab's downloads after each read, and a read leaves nothing of its own", async () => {
    await driver.act(call("open", { url: `${origin}/files` }) as never);
    const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: Array<{ targetId: string; type: string; url: string }> };
    const target = targetInfos.find((each) => each.type === "page" && each.url.startsWith(origin))?.targetId ?? "";
    const session = ((await cdp.send("Target.attachToTarget", { targetId: target, flatten: true })) as { sessionId: string }).sessionId;
    const window = driver.windowName(call("downloads", {}));
    for (let round = 1; round <= RUNS; round++) {
      let text = "";
      try {
        text = (JSON.parse(await driver.read(call("read", { url: `${origin}/auto` }) as never, "hidden", (id) => downloads.keepOutOf(id))) as { text: string })
          .text;
      } finally {
        await downloads.sweep();
      }
      expect(text, `round ${round}`).toContain("A page that downloads.");
      await sleep(1500);
      await downloads.sweep();
      expect(downloads.list(window), `round ${round}: a read's download is no record`).toEqual([]);
      expect(readdirSync(folder), `round ${round}: a read's download is not in the box's folder`).toEqual([]);

      // One per page: Chrome asks before a page's second download that no click began.
      await cdp.send("Page.navigate", { url: `${origin}/files` }, { sessionId: session });
      await sleep(500);
      await download(session, round % 2 === 0 ? "/photo.png" : "/statement.csv");
      const records = await settled(1);
      expect(
        records.map((record) => `${record.file}:${record.state}`),
        `round ${round}: a tab's downloads after a read`,
      ).toEqual([round % 2 === 0 ? "photo.png:refused" : "statement.csv:done"]);
      for (const record of records) {
        await downloads.end(record.download);
      }
      expect(readdirSync(folder), `round ${round}: nothing left once they end`).toEqual([]);
    }
  }, 600_000);
});
