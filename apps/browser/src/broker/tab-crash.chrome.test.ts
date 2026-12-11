// A tab whose renderer dies, against a real Chrome (the browser-box spec, rule 32): the renderer is killed through DevTools (`Page.crash`, which
// ends the page's process as a crash does), and the box must load the tab again at its address, tell the next observation so, and carry on from the
// page it loaded: no call fails for the crash that is not a call the crash cut off, and the third crash in a few minutes is left and said. It runs
// only when asked, with SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own, with a profile
// in a temporary directory, and a server of its own on a port Linux chooses.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;

const PAGE = "<!doctype html><title>Fares</title><h1>Nonstop fares</h1><a href=/done>Search flights</a>";
const DONE = "<!doctype html><title>Searched</title><h1>Results</h1>";

function call(op: string, args: Record<string, unknown>): never {
  return { callId: `c-${op}`, op, args, deadline: Date.now() + 15_000, cancelled: new AbortController().signal, connection: 1, minor: 2 } as never;
}

describe.skipIf(CHROME === undefined)("a tab whose renderer died, in a real Chrome", () => {
  it("is loaded again, said once, and the task carries on in it; a third crash in a row is left and said", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tab-crash-"));
    const server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(req.url === "/done" ? DONE : PAGE));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/fares`;
    const chrome = spawn(
      CHROME ?? "",
      [
        "--headless=new",
        `--user-data-dir=${dir}/profile`,
        "--use-mock-keychain",
        "--password-store=basic",
        "--no-first-run",
        "--no-sandbox",
        "--remote-debugging-pipe",
        url,
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    try {
      const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const driver = await BrowserDriver.attach(cdp);
      const before = String(await driver.observe());
      expect(before.split("\n")[0]).toBe('Page: "Fares"');

      const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: Array<{ targetId: string; type: string }> };
      const target = targetInfos.find((each) => each.type === "page")?.targetId ?? "";
      const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target, flatten: true })) as { sessionId: string };
      const kill = (): Promise<unknown> => cdp.send("Page.crash", {}, { sessionId, timeoutMs: 3000 }).catch(() => undefined);

      await kill();
      const after = String(await driver.observe());
      expect(after.split("\n")[0]).toBe("The page of t1 crashed and was loaded again.");
      expect(after).toContain('Page: "Fares"');
      expect(after).toContain('link "Search flights"');

      // the task carries on from the page that was loaded: a click works and nothing says the crash again
      const ref = after.match(/(e\d+) link "Search flights"/)?.[1];
      const clicked = String(await driver.act(call("click", { ref, role: "link", name: "Search flights" })));
      expect(clicked.split("\n")[0]).toBe(`Clicked ${ref}.`);
      expect(clicked).toContain('Page: "Searched"');

      await kill();
      expect((await driver.observe()).split("\n")[0]).toBe("The page of t1 crashed and was loaded again.");
      await kill();
      const left = String(await driver.observe());
      expect(left.split("\n")[0]).toBe("The page of t1 crashed again after being loaded again 2 times, and was left as it is.");
    } finally {
      const exited = new Promise((resolve) => chrome.once("exit", resolve));
      chrome.kill();
      await exited;
      server.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 120_000);
});
