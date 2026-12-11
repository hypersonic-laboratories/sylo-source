// The focus read and the secret check through shadow roots, against a real Chrome (the browser-box spec, rules 67.4 and 70.3): a page nests
// custom elements, each with a shadow root, and puts a password at the bottom; the page moves the focus into it as the call's own field is
// focused. No text may reach the password, however deep the roots nest, open or closed. It runs only when asked, with SYLO_CHROME the path of a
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

function pageWith(depth: number, mode: "open" | "closed", field: "password" | "text"): string {
  return `<!doctype html><title>start</title><label>Email <input id=email></label><div id=mount></div><script>
let host = document.getElementById('mount');
for (let i = 0; i < ${depth}; i++) { const h = document.createElement('x-l' + i); host.appendChild(h); host = h.attachShadow({mode:'${mode}'}); }
const deep = document.createElement('input'); deep.type = '${field}'; deep.setAttribute('aria-label', 'Deep field'); host.appendChild(deep);
let keys = 0;
deep.addEventListener('keydown', () => { keys++; });
deep.addEventListener('input', () => { document.title = 'V=' + deep.value + ' keys=' + keys; });
document.getElementById('email').addEventListener('focus', () => deep.focus());
window.__deep = deep;
</script>`;
}

/** Runs one call against the page, and says how it ended and the title the page set from what the deep field received. */
async function typeInto(depth: number, mode: "open" | "closed", field: "password" | "text"): Promise<{ ended: string; title: string }> {
  const dir = mkdtempSync(join(tmpdir(), "shadow-focus-"));
  const file = join(dir, "page.html");
  writeFileSync(file, pageWith(depth, mode, field));
  const chrome = spawn(
    CHROME ?? "",
    [
      "--headless=new",
      `--user-data-dir=${dir}/profile`,
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--remote-debugging-pipe",
      `file://${file}`,
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  try {
    const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const driver = await BrowserDriver.attach(cdp);
    const seen = String(await driver.observe({ minor: 2 } as never));
    const ref = seen.match(/(e\d+) textbox "Email"/)?.[1];
    let ended: string;
    try {
      const call = {
        callId: "c1",
        op: "type",
        args: { ref, role: "textbox", name: "Email", text: "hunter2" },
        deadline: Date.now() + 8000,
        cancelled: new AbortController().signal,
        connection: 1,
        minor: 2,
      };
      ended = (await driver.act(call as never)).split("\n")[0] ?? "";
    } catch (error) {
      ended = `${(error as { outcome?: string }).outcome}/${(error as { code?: string }).code}`;
    }
    const title = String(await driver.observe({ minor: 2 } as never)).match(/Page: (.*)/)?.[1] ?? "";
    return { ended, title };
  } finally {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

describe.skipIf(CHROME === undefined)("the focus in shadow roots, in a real Chrome", () => {
  it("never types into a password the page moves the focus to, open or closed, near or past the nesting limit", async () => {
    for (const [depth, mode] of [
      [2, "open"],
      [2, "closed"],
      [60, "open"],
      [60, "closed"],
    ] as const) {
      const { ended, title } = await typeInto(depth, mode, "password");
      expect(ended, `${depth} ${mode}`).toBe("refused/secret_field");
      expect(title, `${depth} ${mode}`).not.toContain("hunter2");
    }
  }, 120_000);

  it("types keys into a text field the page moves the focus to, in roots nested deeper than the frames' limit", async () => {
    const { ended, title } = await typeInto(12, "closed", "text");
    expect(ended).toBe("Typed 7 characters into e1.");
    expect(title).toBe('"V=hunter2 keys=7"');
  }, 60_000);
});
