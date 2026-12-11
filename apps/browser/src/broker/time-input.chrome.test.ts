// A date or time input's segments (spinbuttons) in a real Chrome: `type` sets the value, reads it back and posts it with the form, also on a page
// that swallows every key (as the box's headed Chrome left the segments unchanged by keys). It runs only when asked, with SYLO_CHROME the path of a
// Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own, with a profile in a temporary directory.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;

const PAGE = (swallow: boolean): string => `<!doctype html><title>start</title>
<form action="result.html"><label>Delivery <input type=time min="11:00" max="21:00" step="900" name=d id=d></label><button id=go>Send</button></form>
<script>
const d = document.getElementById('d');
${swallow ? "d.addEventListener('keydown', (event) => event.preventDefault(), true);" : ""}
for (const kind of ['input', 'change']) d.addEventListener(kind, () => { document.title = kind + '=' + d.value; });
</script>`;

async function withPage<T>(swallow: boolean, run: (driver: BrowserDriver, call: (op: string, args: object) => never) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "time-input-"));
  writeFileSync(join(dir, "page.html"), PAGE(swallow));
  writeFileSync(join(dir, "result.html"), "<!doctype html><title>posted</title>");
  const chrome = spawn(
    CHROME ?? "",
    [
      "--headless=new",
      `--user-data-dir=${dir}/profile`,
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--remote-debugging-pipe",
      `file://${dir}/page.html`,
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  try {
    const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const driver = await BrowserDriver.attach(cdp);
    const call = (op: string, args: object): never =>
      ({ callId: "c1", op, args, deadline: Date.now() + 15000, cancelled: new AbortController().signal, connection: 1, minor: 2 }) as never;
    return await run(driver, call);
  } finally {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const HOURS = { role: "spinbutton", name: "Hours Hours" };

describe.skipIf(CHROME === undefined)("a time input, in a real Chrome", () => {
  for (const swallow of [false, true]) {
    it(`sets the value and posts it, 10 times each, ${swallow ? "on a page that swallows every key" : "on a plain page"}`, async () => {
      await withPage(swallow, async (driver, call) => {
        const seen = String(await driver.observe({ minor: 2 } as never));
        const ref = seen.match(/(e\d+) spinbutton "Hours Hours"/)?.[1];
        expect(ref).toBeDefined();
        for (const text of ["19:30", "07:30 PM"]) {
          for (let round = 0; round < 10; round++) {
            const result = await driver.act(call("type", { ref, ...HOURS, text }));
            expect(result).toContain("the field holds 19:30 now");
            expect(result).toContain('Page: "change=19:30"');
          }
        }
        const buttons = String(await driver.observe({ minor: 2 } as never));
        const go = buttons.match(/(e\d+) button "Send"/)?.[1];
        const posted = await driver.act(call("click", { ref: go, role: "button", name: "Send" }));
        expect(decodeURIComponent(posted)).toContain("result.html?d=19:30");
      });
    }, 90000);
  }

  it("refuses text that is no time, and leaves the field as it was", async () => {
    await withPage(false, async (driver, call) => {
      const seen = String(await driver.observe({ minor: 2 } as never));
      const ref = seen.match(/(e\d+) spinbutton "Hours Hours"/)?.[1];
      for (const text of ["noon", "25:00", "7:3"]) {
        await expect(driver.act(call("type", { ref, ...HOURS, text }))).rejects.toMatchObject({ outcome: "refused", code: "invalid_args" });
      }
      expect(String(await driver.observe({ minor: 2 } as never))).toContain('Page: "start"');
    });
  }, 60000);
});
