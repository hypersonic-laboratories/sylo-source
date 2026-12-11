// The hands on a page's own widgets in a real Chrome (change `hard-widgets`): a file given through the button that opens a hidden field's picker, several
// files to a field that takes several, a list drawn in a layer of its own opened before its option is picked, and a wheel turned inside a pane. It runs only
// when asked, with SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own, with the box's policy that
// turns the computer's own file dialogs off, and a server on this machine's loopback.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readObservation } from "@sylo/protocol/box/observation";
import { HARD_WIDGETS_MINOR, LIST_OPEN, ONE_FILE, UPLOAD_PRESSES } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;

const PAGES: Readonly<Record<string, string>> = {
  // A field the page hides, opened by its own button, as a photo or document upload is; and one made by a script and never put in the document.
  "/upload": `<!doctype html><title>Upload</title>
<button id=add onclick="document.getElementById('photos').click()">Add photos</button>
<input type=file id=photos multiple style="display:none" onchange="say('photos', this.files)">
<button onclick="const i = document.createElement('input'); i.type = 'file'; i.onchange = () => say('cv', i.files); i.click()">Upload CV</button>
<button onclick="say('nothing', [])">Not a picker</button>
<button onclick="document.getElementById('inner').contentDocument.getElementById('other').click()">Frame's picker</button>
<iframe id=inner srcdoc="<input type=file id=other onchange=&quot;parent.say('frame', this.files)&quot;>"></iframe>
<p id=log>log</p>
<script>function say(field, files) { document.getElementById("log").textContent = "log " + field + ": " + Array.from(files, (f) => f.name + "=" + f.size).join(", "); }</script>`,
  // A combobox whose options are drawn only when it is opened, at the end of the body; one names its list, one doesn't.
  "/dropdown": `<!doctype html><title>Dropdown</title>
<div id=country role=combobox tabindex=0 aria-label="Country" aria-expanded=false style="width:200px;border:1px solid">Pick one</div>
<div id=city role=combobox tabindex=0 aria-label="City" aria-controls="city-list" aria-expanded=false style="width:200px;border:1px solid;margin-top:20px">Pick one</div>
<div id=actions role=combobox tabindex=0 aria-label="Actions" style="width:200px;border:1px solid;margin-top:20px">More</div>
<p id=log>log</p>
<script>
function open(box, names, id, role = "option") {
  if (document.getElementById(box.id + "-layer")) { document.getElementById(box.id + "-layer").remove(); return; }
  const layer = document.createElement("div");
  layer.id = box.id + "-layer";
  layer.style.cssText = "position:absolute;top:200px;left:300px;background:white";
  const list = document.createElement("ul");
  list.setAttribute("role", "listbox");
  if (id) list.id = id;
  for (const name of names) {
    const item = document.createElement("li");
    item.setAttribute("role", role);
    item.textContent = name;
    item.onclick = () => { box.textContent = name; document.getElementById("log").textContent = "log " + box.id + "=" + name; layer.remove(); };
    list.append(item);
  }
  layer.append(list);
  document.body.append(layer);
}
document.getElementById("country").onclick = (e) => open(e.currentTarget, ["Brazil", "Canada (CA)", "Chile"]);
document.getElementById("city").onclick = (e) => open(e.currentTarget, ["Lisbon", "Porto"], "city-list");
document.getElementById("actions").onclick = (e) => open(e.currentTarget, ["Place order", "Delete"], undefined, "menuitem");
</script>`,
  // A pane of times inside a page that is itself long: a wheel at the page's middle turns the page, not the pane.
  "/pane": `<!doctype html><title>Pane</title>
<p id=log>log</p>
<div id=pane style="height:200px;width:300px;overflow-y:auto;border:1px solid">${Array.from({ length: 40 }, (_, at) => `<button style="display:block;height:30px">Slot ${at + 1}</button>`).join("")}</div>
<div style="height:3000px"></div>
<script>
const tell = () => { document.getElementById("log").textContent = "log pane " + document.getElementById("pane").scrollTop + " page " + Math.round(scrollY); };
document.getElementById("pane").addEventListener("scroll", tell);
addEventListener("scroll", tell);
</script>`,
};

async function site(): Promise<{ readonly server: Server; readonly origin: string }> {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(PAGES[request.url ?? ""] ?? "<!doctype html><title>None</title>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://localhost:${(server.address() as AddressInfo).port}` };
}

let calls = 0;
const call = (op: string, args: object = {}): RunningCall =>
  ({
    callId: `w${++calls}`,
    op,
    args,
    deadline: Date.now() + 20_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: HARD_WIDGETS_MINOR,
  }) as RunningCall;

async function withChrome<T>(run: (driver: BrowserDriver, origin: string, files: (...names: string[]) => string[]) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "widgets-"));
  mkdirSync(join(dir, "profile"));
  // The box's `AllowFileSelectionDialogs: false` (apps/browser/image/policies.json) is this pref of Chrome's local state: the test holds Chrome to it.
  writeFileSync(join(dir, "profile", "Local State"), JSON.stringify({ select_file_dialogs: { allowed: false } }));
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
  const files = (...names: string[]): string[] =>
    names.map((name) => {
      const path = join(dir, name);
      writeFileSync(path, `bytes of ${name}`);
      return path;
    });
  try {
    const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return await run(await BrowserDriver.attach(cdp), web.origin, files);
  } finally {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    web.server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function nodeOf(text: string, role: string, name: string): { ref: string; role: string; name: string } {
  const read = readObservation(text);
  const found = read.ok ? read.observation.nodes.find((each) => each.role === role && (each.name ?? "").includes(name)) : undefined;
  if (found?.ref === undefined) {
    throw new Error(`no ${role} "${name}" in:\n${text}`);
  }
  return { ref: found.ref, role, name: found.name ?? "" };
}

const logOf = (text: string): string => text.split("\n").find((line) => line.includes('"log')) ?? "";

describe.skipIf(CHROME === undefined)("upload through the page's own button, in a real Chrome", () => {
  it("gives a hidden field the files through the button that opens its picker, several where it takes several", async () => {
    await withChrome(async (driver, origin, files) => {
      const page = await driver.act(call("open", { url: `${origin}/upload` }));
      await driver.upload(call("upload", { ...nodeOf(page, "button", "Add photos"), press: true }), 2, async () => files("a.jpg", "b.jpg"));
      expect(logOf(await driver.observe({ minor: HARD_WIDGETS_MINOR }, call("observe")))).toContain("log photos: a.jpg=14, b.jpg=14");
    });
  }, 60_000);

  it("gives one file to a field a script made and never put in the page, and refuses several there", async () => {
    await withChrome(async (driver, origin, files) => {
      const page = await driver.act(call("open", { url: `${origin}/upload` }));
      const button = { ...nodeOf(page, "button", "Upload CV"), press: true };
      await expect(driver.upload(call("upload", button), 2, async () => files("a.pdf", "b.pdf"))).rejects.toMatchObject({
        outcome: "refused",
        code: "wrong_kind",
        detail: ONE_FILE,
      });
      await driver.upload(call("upload", button), 1, async () => files("cv.pdf"));
      expect(logOf(await driver.observe({ minor: HARD_WIDGETS_MINOR }, call("observe")))).toContain("log cv: cv.pdf=15");
    });
  }, 60_000);

  it("presses nothing your Sylo didn't judge: a button that is no file field, without press, is wrong_kind and the page keeps its field as it was", async () => {
    await withChrome(async (driver, origin, files) => {
      const page = await driver.act(call("open", { url: `${origin}/upload` }));
      const button = nodeOf(page, "button", "Add photos");
      await expect(driver.uploadMayGo(call("upload", button))).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind", detail: UPLOAD_PRESSES });
      await expect(driver.upload(call("upload", button), 1, async () => files("a.jpg"))).rejects.toMatchObject({ detail: UPLOAD_PRESSES });
      expect(logOf(await driver.observe({ minor: HARD_WIDGETS_MINOR }, call("observe")))).toContain('"log"');
    });
  }, 60_000);

  it("gives no file to a picker another frame opens in the press's moment", async () => {
    await withChrome(async (driver, origin, files) => {
      const page = await driver.act(call("open", { url: `${origin}/upload` }));
      await expect(
        driver.upload(call("upload", { ...nodeOf(page, "button", "Frame's picker"), press: true }), 1, async () => files("x.txt")),
      ).rejects.toMatchObject({ outcome: "refused", code: "wrong_kind" });
      expect(logOf(await driver.observe({ minor: HARD_WIDGETS_MINOR }, call("observe")))).toContain('"log"');
    });
  }, 60_000);

  it("is wrong_kind for a press that opens no picker, and the next button's picker still works", async () => {
    await withChrome(async (driver, origin, files) => {
      const page = await driver.act(call("open", { url: `${origin}/upload` }));
      await expect(
        driver.upload(call("upload", { ...nodeOf(page, "button", "Not a picker"), press: true }), 1, async () => files("x.txt")),
      ).rejects.toMatchObject({
        outcome: "refused",
        code: "wrong_kind",
      });
      await driver.upload(call("upload", { ...nodeOf(page, "button", "Add photos"), press: true }), 1, async () => files("c.jpg"));
      expect(logOf(await driver.observe({ minor: HARD_WIDGETS_MINOR }, call("observe")))).toContain("log photos: c.jpg=14");
    });
  }, 60_000);
});

describe.skipIf(CHROME === undefined)("select on a list the page draws, in a real Chrome", () => {
  it("opens a list drawn in a layer of its own at the end of the page, and picks its option by the name it starts with", async () => {
    await withChrome(async (driver, origin) => {
      const page = await driver.act(call("open", { url: `${origin}/dropdown` }));
      const after = await driver.act(call("select", { ...nodeOf(page, "combobox", "Country"), option: "Canada" }));
      expect(after.split("\n")[0]).toContain('Selected "Canada"');
      expect(logOf(after)).toContain("log country=Canada (CA)");
    });
  }, 60_000);

  it("opens a list the combobox names as the one it controls, and leaves it open with LIST_OPEN when no option has the name", async () => {
    await withChrome(async (driver, origin) => {
      const page = await driver.act(call("open", { url: `${origin}/dropdown` }));
      const city = nodeOf(page, "combobox", "City");
      await expect(driver.act(call("select", { ...city, option: "Faro" }))).rejects.toMatchObject({ outcome: "refused", code: "not_found", detail: LIST_OPEN });
      const open = await driver.observe({ minor: HARD_WIDGETS_MINOR }, call("observe"));
      expect(nodeOf(open, "option", "Porto").name).toBe("Porto");
      // The list is open already: it is not pressed shut again, and its option is picked.
      const after = await driver.act(call("select", { ...city, option: "Porto" }));
      expect(logOf(after)).toContain("log city=Porto");
    });
  }, 60_000);
});

describe.skipIf(CHROME === undefined)("select presses no menu item, in a real Chrome", () => {
  it("finds no option in a drawn list of menu items, presses none of them, and leaves them to a click, which is judged", async () => {
    await withChrome(async (driver, origin) => {
      const page = await driver.act(call("open", { url: `${origin}/dropdown` }));
      await expect(driver.act(call("select", { ...nodeOf(page, "combobox", "Actions"), option: "Place order" }))).rejects.toMatchObject({
        outcome: "refused",
        code: "not_found",
      });
      const after = await driver.observe({ minor: HARD_WIDGETS_MINOR }, call("observe"));
      expect(logOf(after)).toContain('"log"');
      expect(nodeOf(after, "menuitem", "Place order").name).toBe("Place order");
    });
  }, 60_000);
});

describe.skipIf(CHROME === undefined)("scroll inside a pane, in a real Chrome", () => {
  it("turns the wheel over the element by its pane's height, and the page stays where it was", async () => {
    await withChrome(async (driver, origin) => {
      const page = await driver.act(call("open", { url: `${origin}/pane` }));
      const after = await driver.act(call("scroll", { ...nodeOf(page, "button", "Slot 2"), direction: "down" }));
      expect(after.split("\n")[0]).toContain("in the panel around");
      const log = logOf(after);
      expect(log).toMatch(/log pane \d+ page 0"/u);
      expect(Number(log.replace(/^.*log pane (\d+) .*$/u, "$1"))).toBeGreaterThanOrEqual(150);
    });
  }, 60_000);
});
