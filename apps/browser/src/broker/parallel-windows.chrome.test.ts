// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: one scenario of a real Chrome, read top to bottom
// biome-ignore-all lint/security/noSecrets: a test page's text
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: values read back from Chrome and from the call's answer
// Calls in different windows at once, against a real Chrome and the real driver (the browser-box spec, rule 17, minor 28): the scheduler of `Calls` in front of
// `BrowserDriver`, three windows of a headless Chrome, the pages on a server of this test's own. The same run on a connection of minor 27 shows what it was before:
// the task's calls one at a time, so a window's `wait` held every other window up, and a window closed only after it. It runs only when asked, with SYLO_CHROME
// the path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own with a profile in a temporary directory, and SYLO_EVIDENCE
// (optional) a folder for the pictures it takes of each window and a timeline of every call.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFromBox, encodeFromSylo, type FromBoxFrame } from "@sylo/protocol/box/frames";
import { BOX_WINDOW_LINES_MINOR } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { type BoxOps, Calls, type RunningCall } from "./calls.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, the Chrome it starts and where its evidence goes.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: where the evidence goes.
const EVIDENCE = process.env.SYLO_EVIDENCE;

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const HOSTS = ["a.example.com", "b.example.com", "c.example.com"];

/**
 * A page with a field and a button, and a clock that counts every 100 ms in a variable of the page (not in what the page shows, or the box would never find it
 * settled), so a window that is not worked in shows whether its page is alive.
 */
const page = (name: string): string =>
  `<!doctype html><title>${name}</title><h1>${name}</h1><label>Note <input id="note"></label><button onclick="this.textContent='Pressed in ${name}'">Press</button>` +
  `<script>window.__n=0;setInterval(()=>{window.__n++},100)</script>`;

interface Timed {
  readonly op: string;
  readonly window: string;
  readonly start: number;
  readonly end: number;
}

describe.skipIf(CHROME === undefined)("calls in different windows at once, in a real Chrome", () => {
  for (const minor of [BOX_WINDOW_LINES_MINOR - 1, BOX_WINDOW_LINES_MINOR]) {
    it(`runs them ${minor >= BOX_WINDOW_LINES_MINOR ? "beside each other" : "one at a time"} on a connection of minor ${minor}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "parallel-windows-"));
      execFileSync(
        "openssl",
        ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${dir}/key.pem`, "-out", `${dir}/cert.pem`, "-subj", "/CN=example.com", "-days", "1"],
        {
          stdio: "ignore",
        },
      );
      const { readFileSync } = await import("node:fs");
      const server = createServer({ key: readFileSync(`${dir}/key.pem`), cert: readFileSync(`${dir}/cert.pem`) }, (req, res) => {
        const host = String(req.headers.host ?? "").split(":")[0] ?? "";
        const slow = req.url?.startsWith("/slow") === true;
        setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end(page(host.split(".")[0] ?? "page")), slow ? 3000 : 0);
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
          "--ignore-certificate-errors",
          `--host-resolver-rules=MAP *.example.com 127.0.0.1`,
          "--window-size=1100,700",
          "--remote-debugging-pipe",
          "about:blank",
        ],
        { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
      );
      try {
        const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const driver = await BrowserDriver.attach(cdp);
        const made = (text: string): string => (JSON.parse(text) as { window: string }).window;
        const raw = (op: string, args: Record<string, unknown>): RunningCall =>
          ({ callId: `raw-${op}`, op, args, deadline: Date.now() + 30_000, cancelled: new AbortController().signal, connection: 1, minor: 27 }) as never;
        const windows = [
          made(await driver.windowNew(raw("window_new", {}))),
          made(await driver.windowNew(raw("window_new", {}))),
          made(await driver.windowNew(raw("window_new", {}))),
        ];

        const timeline: Timed[] = [];
        const ops: BoxOps = {
          ops: ["open", "observe", "click", "type", "wait", "window_close", "window_new"],
          run: async (call) => {
            const start = Date.now();
            const window = String(call.args.window ?? "w1");
            try {
              switch (call.op) {
                case "wait":
                  return await driver.wait(call);
                case "observe":
                  return await driver.observe({ minor: call.minor }, call);
                case "window_close":
                  return await driver.windowClose(call);
                default:
                  return await driver.act(call);
              }
            } finally {
              timeline.push({ op: call.op, window, start, end: Date.now() });
            }
          },
        };
        const calls = new Calls({ start: START, ops, log: () => undefined });
        const results = new Map<string, Extract<FromBoxFrame, { type: "host_result" }>>();
        const waiters = new Map<string, () => void>();
        const id = calls.opened({
          send: (text) => {
            const decoded = decodeFromBox(text);
            if (decoded.ok && decoded.frame.type === "host_result") {
              results.set(decoded.frame.callId, decoded.frame);
              waiters.get(decoded.frame.callId)?.();
            }
          },
          close: () => undefined,
        });
        calls.receive(id, encodeFromSylo({ type: "welcome", minor }));
        let n = 0;
        const send = async (op: string, args: Record<string, string | number | boolean>, budgetMs = 40_000): Promise<string> => {
          const callId = `c${++n}`;
          const done = new Promise<void>((resolve) => waiters.set(callId, resolve));
          calls.receive(id, encodeFromSylo({ type: "host_call", callId, op, args, budgetMs, origin: "task", work: "run1" }));
          await done;
          const result = results.get(callId);
          if (result?.outcome !== "done") {
            throw new Error(`${op} ended ${result?.outcome} ${result?.code ?? ""}`);
          }
          return result.text ?? "";
        };
        const url = (host: string, path = "/"): string => `https://${host}:${port}${path}`;
        const [wA, wB, wC] = windows as [string, string, string];
        const t0 = Date.now();
        const at = (): number => Date.now() - t0;
        const marks: Record<string, number> = {};

        // Window B holds for 8 s; beside it window A loads a page that answers after 3 s, and window C opens a page, types in its field and presses its button.
        const waitB = send("wait", { window: wB, seconds: 8 }, 60_000).then(() => {
          marks.waitEnd = at();
        });
        const loadA = send("open", { window: wA, url: url(HOSTS[0] ?? "", "/slow") }, 60_000).then(() => {
          marks.loadEnd = at();
        });
        const workC = (async () => {
          await send("open", { window: wC, url: url(HOSTS[2] ?? "") });
          marks.openC = at();
          const seen = await send("observe", { window: wC });
          const field = seen.match(/(e\d+) textbox "Note"/)?.[1];
          const button = seen.match(/(e\d+) button "Press"/)?.[1];
          expect(field).toBeDefined();
          await send("type", { window: wC, ref: field ?? "", role: "textbox", name: "Note", text: "typed while behind" });
          marks.typedC = at();
          await send("click", { window: wC, ref: button ?? "", role: "button", name: "Press" });
          marks.clickedC = at();
        })();
        await Promise.all([waitB, loadA, workC]);
        marks.allEnd = at();

        // Every window's page is alive and was worked in whether or not it is the front one: its clock ran, its field holds what was typed.
        const targets = (
          (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string; title: string }[] }
        ).targetInfos.filter((each) => each.type === "page" && each.url.startsWith("https://"));
        const pictures: Record<string, number> = {};
        const states: Record<string, string> = {};
        for (const target of targets) {
          const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as { sessionId: string };
          const shot = (await cdp.send("Page.captureScreenshot", { format: "png" }, { sessionId })) as { data: string };
          const host = new URL(target.url).hostname.split(".")[0] ?? "page";
          pictures[host] = Math.floor((shot.data.length * 3) / 4);
          const read = (await cdp.send(
            "Runtime.evaluate",
            {
              expression: "document.visibilityState + '|' + document.hasFocus() + '|' + (document.getElementById('note')?.value ?? '') + '|x ' + window.__n",
              returnByValue: true,
            },
            { sessionId },
          )) as {
            result: { value: string };
          };
          states[host] = read.result.value;
          if (EVIDENCE !== undefined) {
            mkdirSync(`${EVIDENCE}/shots`, { recursive: true });
            writeFileSync(`${EVIDENCE}/shots/minor${minor}-${host}.png`, Buffer.from(shot.data, "base64"));
          }
        }

        // A window closes beside another window's wait: asked 1 s into a 5 s hold in another window.
        const holdC = send("wait", { window: wC, seconds: 5 }, 60_000);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const closeAt = at();
        await send("window_close", { window: wA });
        marks.closeTook = at() - closeAt;
        await holdC;
        marks.holdEnd = at();

        const line = JSON.stringify({
          minor,
          marks,
          pictures,
          states,
          timeline: timeline.map((each) => ({ ...each, start: each.start - t0, end: each.end - t0 })),
        });
        process.stdout.write(`PARALLEL-WINDOWS ${line}\n`);
        if (EVIDENCE !== undefined) {
          writeFileSync(`${EVIDENCE}/timeline-minor${minor}.json`, line);
        }

        // the windows' pages were alive and worked in
        for (const host of ["a", "c"]) {
          expect(Number(states[host]?.split("|")[3]?.split(" ")[1] ?? 0), host).toBeGreaterThan(10);
          expect(pictures[host] ?? 0, host).toBeGreaterThan(1000);
        }
        expect(states.c?.split("|")[2]).toBe("typed while behind");
        if (minor >= BOX_WINDOW_LINES_MINOR) {
          // window C finished its three calls and window A loaded, both inside window B's 8 s hold; the close took no longer than a call of its own
          expect(marks.clickedC ?? 99_999).toBeLessThan(marks.waitEnd ?? 0);
          expect(marks.loadEnd ?? 99_999).toBeLessThan(marks.waitEnd ?? 0);
          expect(marks.closeTook ?? 99_999).toBeLessThan(2500);
        } else {
          // one at a time: the first window's wait held the others up, and the close waited for the hold of another window
          expect(marks.clickedC ?? 0).toBeGreaterThan(marks.waitEnd ?? 99_999);
          expect(marks.closeTook ?? 0).toBeGreaterThan(3000);
        }
      } finally {
        chrome.kill();
        server.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 120_000);
  }
});
