// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: one scenario of a real Chrome, read top to bottom
// biome-ignore-all lint/security/noSecrets: a test page's text
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: values read back from Chrome
// Window views against a real Chrome and the real runtime (the browser-box spec, change `window-views`): two windows streamed at once, the one behind
// the front window delivering its own pictures, and the person's input into it landing in its own page alone. It runs only when asked, with SYLO_CHROME the
// path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own, with the box's scale (1.5) and a profile in a temporary
// directory, and SYLO_EVIDENCE (optional) a folder for the first pictures of each window.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { jpegSize } from "@sylo/protocol/box/jpeg";
import { describe, expect, it, vi } from "vitest";
import type { RunningCall } from "./calls.ts";
import { Cdp } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import type { Neko } from "./neko.ts";
import { BoxRuntime } from "./runtime.ts";
import type { ServerWebSocket } from "./websocket.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, the Chrome it starts and where its evidence goes.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: where the evidence goes.
const EVIDENCE = process.env.SYLO_EVIDENCE;

/** A page whose colour changes all the time, so a window that shows it delivers frames whether or not it is in front; its words tell which page it is. */
const animated = (name: string, hue: number): string =>
  `<!doctype html><title>${name}</title><body style="margin:0;font:48px sans-serif;color:white"><h1 id=h>${name}</h1>` +
  `<script>let n=0;setInterval(()=>{n++;document.body.style.background='hsl('+((${hue}+n*7)%360)+',80%,45%)';document.getElementById('h').textContent='${name} '+n},60)</script>`;

/** A page of a field over a button, each half the window: a click in the top half focuses the field, one in the bottom half presses the button. */
const form = (name: string): string =>
  `<!doctype html><title>${name}</title><body style="margin:0"><input id=f style="position:fixed;left:0;top:0;width:100%;height:50%;font-size:40px;box-sizing:border-box" ` +
  `oninput="document.title='typed:'+this.value"><button id=b style="position:fixed;left:0;top:50%;width:100%;height:50%" onclick="document.title='clicked'">Press</button>` +
  `<script>setInterval(()=>{document.body.style.outline=(Date.now()%2000<1000?'4px solid red':'4px solid blue')},60)</script>`;

class Connection {
  readonly sent: (string | Uint8Array)[] = [];
  open = true;
  buffered = 0;
  #message: ((data: string | Uint8Array) => void) | undefined;
  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }
  close(): void {
    this.open = false;
  }
  listen(handlers: { message: (data: string | Uint8Array) => void; close: () => void }): void {
    this.#message = handlers.message;
  }
  say(event: string, payload?: unknown): void {
    this.#message?.(JSON.stringify({ event, payload }));
  }
  get pictures(): Uint8Array[] {
    return this.sent.filter((each): each is Uint8Array => typeof each !== "string");
  }
}

const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;

describe.skipIf(CHROME === undefined)("window views, in a real Chrome", () => {
  it("streams two windows at once, the one behind with its own pictures, and puts the holder's input in its page alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "window-views-"));
    const server = createServer((req, res) => {
      const path = req.url ?? "/";
      const body = path.startsWith("/behind") ? form("behind") : animated("front", 10);
      res.writeHead(200, { "content-type": "text/html" }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const chrome = spawn(
      CHROME ?? "",
      [
        "--headless=new",
        `--user-data-dir=${dir}/profile`,
        "--use-mock-keychain",
        "--password-store=basic",
        "--no-first-run",
        "--no-sandbox",
        "--force-device-scale-factor=1.5",
        "--window-size=1100,700",
        "--remote-debugging-pipe",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    try {
      const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const runtime = new BoxRuntime({
        chrome: {
          start: async () => cdp,
          stop: async () => undefined,
          running: true,
          version: "150.0",
          sandboxed: async () => true,
        } as unknown as ChromeProcess,
        neko: { start: async () => undefined, stop: async () => undefined } as unknown as Neko,
        profile: join(dir, "profile"),
        start: "AAAAAAAAAAAAAAAAAAAAAA",
      });
      await runtime.start();
      let n = 0;
      const run = (op: string, args: Record<string, unknown> = {}): Promise<string> => {
        n += 1;
        const call: RunningCall = {
          callId: `c${n}`,
          op,
          args,
          deadline: Date.now() + 30_000,
          cancelled: new AbortController().signal,
          connection: 1,
          minor: BOX_MINOR,
        };
        return runtime.run(call);
      };
      await run("open", { url: `http://127.0.0.1:${port}/front` });
      const opened = JSON.parse(await run("window_new", { url: `http://127.0.0.1:${port}/behind` })) as { window: string };
      expect(opened.window).toBe("w2");
      // w2 is behind: nothing brought it forward, and none of the views below does
      const front = await run("tabs_list", { window: "w1" });
      expect(front).toContain("front");
      for (const [view, window] of [
        ["va", "w1"],
        ["vb", "w2"],
      ] as const) {
        await run("view_open", { view, window, screencast: true });
      }
      const a = new Connection();
      const b = new Connection();
      runtime.views.join("va", a as unknown as ServerWebSocket);
      runtime.views.join("vb", b as unknown as ServerWebSocket);
      a.say("sylo/pictures", { on: true });
      b.say("sylo/pictures", { on: true });
      await vi.waitFor(() => expect(Math.min(a.pictures.length, b.pictures.length)).toBeGreaterThanOrEqual(4), { timeout: 20_000, interval: 100 });
      // both windows deliver at once; the window behind delivers its own, and keeps delivering (its page keeps changing)
      const [firstA, firstB] = [a.pictures[0], b.pictures[0]] as [Uint8Array, Uint8Array];
      expect(same(firstA, firstB)).toBe(false);
      expect(new Set(b.pictures.map((each) => Buffer.from(each).toString("base64"))).size).toBeGreaterThan(1);
      const sizeB = jpegSize(firstB);
      expect(sizeB).toBeDefined();
      // 1100 CSS pixels at the box's scale are wider than the pictures' limit: they are 1280 wide
      expect(sizeB?.w).toBeLessThanOrEqual(1280);
      if (EVIDENCE !== undefined) {
        mkdirSync(EVIDENCE, { recursive: true });
        writeFileSync(`${EVIDENCE}/window-view-w1.jpg`, firstA);
        writeFileSync(`${EVIDENCE}/window-view-w2.jpg`, firstB);
      }

      // vb holds w2: a click in the top half of its picture focuses the field, the keys type into it, a click in the bottom half presses the button
      await run("view_control", { view: "vb", control: "person" });
      const size = jpegSize(b.pictures.at(-1) as Uint8Array) as { w: number; h: number };
      const title = async (word: string): Promise<string> => {
        const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { type: string; url: string; title: string }[] };
        return targetInfos.find((each) => each.type === "page" && each.url.endsWith(word))?.title ?? "";
      };
      const click = (x: number, y: number): void => {
        b.say("control/move", { x: Math.round(x), y: Math.round(y) });
        b.say("control/buttondown", { code: 1 });
        b.say("control/buttonup", { code: 1 });
      };
      click(size.w / 2, size.h / 4);
      for (const keysym of [0x68, 0x69]) {
        b.say("control/keydown", { keysym });
        b.say("control/keyup", { keysym });
      }
      await vi.waitFor(async () => expect(await title("/behind")).toBe("typed:hi"), { timeout: 5000, interval: 100 });
      click(size.w / 2, (size.h * 3) / 4);
      await vi.waitFor(async () => expect(await title("/behind")).toBe("clicked"), { timeout: 5000, interval: 100 });
      // the front window's page took none of it
      expect(await title("/front")).toBe("front");

      await run("view_close", { view: "va" });
      await run("view_close", { view: "vb" });
      await runtime.stop();
    } finally {
      chrome.kill("SIGKILL");
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
