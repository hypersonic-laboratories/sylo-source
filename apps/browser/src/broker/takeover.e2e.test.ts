// The person's own desktop (the browser-box spec, rule 51) against Chrome in a real box: while the person types into the window they hold, through
// neko as their hands reach it, your Sylo's calls in another window click, type, press, open a pop-up, a tab and a new window, and drop down a
// select. Every key the person typed lands in their field and none in another window's page, the display shows their window throughout, and
// the other window's calls all run. It starts one box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { readBoxWindowOpened } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, KEY, node, observed, Person, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "takeover-e2e";
const STEP_MS = 240_000;

// Every page counts the keys and the input it gets, as a person's key reaches a page whatever the field. The held page is one text area over
// the whole page, so the person's tap anywhere lands in it.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const counting = \`<p id="keys">keys 0</p><p id="inputs">inputs 0</p>
<script>
let keys = 0, inputs = 0;
addEventListener("keydown", (event) => { if (event.isTrusted) { keys++; document.getElementById("keys").textContent = "keys " + keys; } }, true);
addEventListener("input", () => { inputs++; document.getElementById("inputs").textContent = "inputs " + inputs; }, true);
</script>\`;
const pages = {
  "/held": \`<!doctype html><title>Held</title>
<textarea id="field" aria-label="Field" style="position:fixed;left:0;top:0;width:100vw;height:100vh;font-size:12px"></textarea>
<p id="got" style="position:fixed;bottom:0">got 0</p><p id="taps" style="position:fixed;bottom:40px">taps 0</p>
<script>let taps = 0;
document.getElementById("field").addEventListener("pointerdown", (event) => {
  if (event.isTrusted) document.getElementById("taps").textContent = "taps " + ++taps;
});
document.getElementById("field").addEventListener("input", (event) => {
  document.getElementById("got").textContent = "got " + event.target.value.length + " " + event.target.value.replace(/ /g, "_");
});</script>\`,
  "/busy": \`<!doctype html><title>Busy</title>
<label>Note <input id="note"></label>
<button id="count" onclick="this.textContent = 'Counted ' + (++window.counted)">Count</button>
<button onclick="window.open('/pop', '_blank', 'popup,width=420,height=360')">Pop out</button>
<a href="/other" target="_blank">Other tab</a>
<label>Pick <select id="pick"><option>First</option><option>Second</option><option>Third</option></select></label>
<script>window.counted = 0;</script>\${counting}\`,
  "/pop": \`<!doctype html><title>Pop</title><h1>Pop</h1><label>Pop note <input></label>\${counting}\`,
  "/other": \`<!doctype html><title>Other</title><h1>Other</h1>\${counting}\`,
  "/opener": \`<!doctype html><title>Opener</title>
<button style="position:fixed;left:0;top:0;width:100vw;height:100vh" onclick="window.open('/signin', '_blank', 'popup,width=420,height=360')">Sign in</button>\`,
  "/signin": \`<!doctype html><title>Signin</title><label>Code <input id="code" autofocus></label>\${counting}\`,
};
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = pages[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

// What the person types: letters, digits and spaces, none needing Shift.
const LINE = "the quick brown fox jumps over the lazy dog 0123456789 ";
const ALT = 0xffe9;
const SUPER = 0xffeb;

describe.skipIf(!ENABLED)("the person's own desktop", () => {
  let test: TestBox;
  let sylo: Sylo;

  const xdotool = (args: string[]): Promise<string> => docker(["exec", "-u", "neko", "-e", "DISPLAY=:99.0", NAME, "xdotool", ...args]);
  const shown = async (): Promise<string> => (await xdotool(["getactivewindow", "getwindowname"]).catch(() => "")).trim();
  const counted = (text: string, what: string): number => Number.parseInt(text.split(`${what} `)[1] ?? "-1", 10);

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 13, port: 20_480, udpPort: 20_481, brokerPort: 20_482, pages: PAGES_SERVER, trusted: true });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "keeps every key of the person's in their window while another window's calls click, type, press and open windows",
    async () => {
      await sylo.done("open", { url: `${SHOP}/held` });
      const busy = readBoxWindowOpened(await sylo.done("window_new", { url: `${SHOP}/busy` }));
      const a = String(busy?.window);
      expect(a).toBe("w2");
      expect(await shown()).toContain("Held");

      const person = await Person.join(sylo, test.box, "p1");
      let typed = "";
      const log: string[] = [];
      let others = "";
      let popped: Awaited<ReturnType<Sylo["call"]>> | undefined;
      await person.holding(async () => {
        // The held window is alone on the person's desktop, in front.
        expect(await shown()).toContain("Held");
        await person.tap(384, 700);
        let done = false;
        const hands = (async () => {
          while (!done || typed.length < LINE.length * 3) {
            for (const character of LINE) {
              await person.type(character);
              typed += character;
            }
          }
        })();
        const calls = (async () => {
          try {
            const page = await sylo.done("observe", { window: a });
            const step = async (op: string, args: Record<string, string | number | boolean>): Promise<string> => {
              const result = await sylo.call(op, { window: a, ...args });
              log.push(`${op} ${result.outcome}${result.code === undefined ? "" : ` ${result.code}`}`);
              log.push(`shown ${await shown()}`);
              return result.text ?? "";
            };
            await step("click", node(page, "button", "Count"));
            await step("type", { ...node(page, "textbox", "Note"), text: "agent" });
            await step("press", { ...node(page, "textbox", "Note"), keys: "end" });
            await step("click", node(page, "combobox", "Pick"));
            await step("click", node(page, "link", "Other tab"));
            await step("tabs_new", { url: `${SHOP}/other` });
            await step("scroll", { direction: "down" });
            const third = readBoxWindowOpened((await sylo.call("window_new", { url: `${SHOP}/busy` })).text ?? "");
            log.push(`window_new ${third?.window ?? "none"}`, `shown ${await shown()}`);
            const tabs = async (): Promise<string[]> => (await sylo.done("tabs_list", { window: a })).split("\n").slice(1);
            const busyTab =
              (await tabs())
                .find((line) => line.includes("/busy"))
                ?.trim()
                .split(" ")[0] ?? "";
            await step("tabs_switch", { tab: busyTab });
            await step("click", node(await sylo.done("observe", { window: a }), "button", "Pop out"));
            // The pop-up is the window's current tab now: a call acting in it waits, as a link of a pop-up opens in the person's window.
            popped = await sylo.call("scroll", { window: a, direction: "down" });
            await step("tabs_switch", { tab: busyTab });
            others = await sylo.done("observe", { window: a });
          } finally {
            done = true;
          }
        })();
        await Promise.all([hands, calls]);
        // A tap after the other window's select dropped down still lands in the person's own field, as do the keys after it.
        await person.tap(384, 700);
        for (const character of "after") {
          await person.type(character);
        }
        typed += "after";
        // The person's own keys that change desktops on a stock window manager change nothing here.
        for (const [key, modifiers] of [
          [0xff51, [KEY.ctrl, ALT]],
          [0xff53, [KEY.ctrl, ALT]],
          [0xffbe, [SUPER]],
          [0xffbf, [SUPER]],
        ] as const) {
          await person.press(key, modifiers);
        }
        await settle(300);
        expect((await xdotool(["get_desktop"])).trim()).toBe("1");
        expect(await shown()).toContain("Held");
      });

      // Every call in the other window ran, and none brought another window in front of the person's.
      expect(log.filter((line) => line.startsWith("shown") && !line.includes("Held"))).toEqual([]);
      expect(log.filter((line) => /^(click|type|press|tabs_new|tabs_switch|scroll) /.test(line) && !line.endsWith(" done"))).toEqual([]);
      expect(log).toContain("window_new w3");
      expect(popped).toMatchObject({ outcome: "refused", code: "person_active" });

      // All the person's keys are in their field, in order.
      const held = await sylo.done("observe", { window: "w1" });
      expect(counted(held, "got")).toBe(typed.length);
      // Both of the person's taps reached their field, the one after the other window's select was pressed too.
      expect(counted(held, "taps")).toBe(2);
      // The observation shows the start of a long value (rule 35): it is the start of what the person typed, in order.
      const value = observed(held).nodes.find((each) => each.role === "textbox" && each.name === "Field")?.value ?? "";
      expect(value.length).toBeGreaterThan(100);
      expect(typed.startsWith(value.replace(/…$/, ""))).toBe(true);

      // None of the person's keys reached the other window's pages: the keys there are the five your Sylo typed ("agent") and the press it sent.
      expect(counted(others, "keys")).toBe("agent".length + 1);
      expect(observed(others).nodes.find((each) => each.role === "textbox" && each.name === "Note")?.value).toBe("agent");
      expect(observed(others).nodes.find((each) => each.role === "combobox" && each.name === "Pick")?.value).toBe("First");
      for (const line of (await sylo.done("tabs_list", { window: a })).split("\n").slice(1)) {
        const tab = line.trim().split(" ")[0] ?? "";
        const page = await sylo.done("tabs_switch", { window: a, tab });
        if (!observed(page).url.endsWith("/busy")) {
          expect(counted(page, "keys"), observed(page).url).toBe(0);
        }
      }
      expect(counted(await sylo.done("observe", { window: "w3" }), "keys")).toBe(0);
      await person.leave();
      // The hold is over: the first desktop shows again, with the person's window in front.
      expect(await xdotool(["get_desktop"])).toContain("0");
      expect(await shown()).toContain("Held");
      await settle(100);
    },
    STEP_MS,
  );

  it(
    "waits the held window's own calls for the hand-back, and runs them after it",
    async () => {
      // The first test left w2 on its pop-up's tab, whose page acts wait during a hold: back to the window's own page first.
      const own = (await sylo.done("tabs_list", { window: "w2" })).split("\n").find((line) => line.includes("/busy"));
      await sylo.done("tabs_switch", { window: "w2", tab: own?.trim().split(" ")[0] ?? "" });
      const person = await Person.join(sylo, test.box, "p2");
      await sylo.done("view_control", { view: "p2", control: "person" });
      const page = await sylo.done("observe", { window: "w1" });
      expect(await sylo.call("click", { window: "w1", ...node(page, "textbox", "Field") })).toMatchObject({ outcome: "refused", code: "person_active" });
      expect(await sylo.call("window_close", { window: "w1" })).toMatchObject({ outcome: "refused", code: "person_active" });
      expect(await sylo.call("view_open", { view: "p3", window: "w2" })).toMatchObject({ outcome: "refused", code: "person_active" });
      // A look still works in the held window, and the other window's calls run.
      expect(observed(await sylo.done("observe", { window: "w1" })).title).toBe("Held");
      expect(await sylo.call("open", { window: "w2", url: `${SHOP}/other` })).toMatchObject({ outcome: "done" });
      await sylo.done("view_control", { view: "p2", control: "sylo" });
      expect(await sylo.call("click", { window: "w1", ...node(page, "textbox", "Field") })).toMatchObject({ outcome: "done" });
      await person.leave();
    },
    STEP_MS,
  );

  it(
    "takes a pop-up the held window's page opens to the person's desktop, in front, with their keys",
    async () => {
      await sylo.done("open", { window: "w1", url: `${SHOP}/opener` });
      await sylo.done("open", { window: "w2", url: `${SHOP}/opener` });
      const person = await Person.join(sylo, test.box, "p4");
      let signin = "";
      let desktop = "";
      let theirs = "";
      await person.holding(async () => {
        expect(await shown()).toContain("Opener");
        // Another task's page opens the same pop-up, of the same size and title, first: it stays on the first desktop.
        await sylo.done("click", { window: "w2", ...node(await sylo.done("observe", { window: "w2" }), "button", "Sign in") });
        await settle(1000);
        expect(await shown()).toContain("Opener");
        await person.tap(384, 400);
        const until = Date.now() + 10_000;
        while (!(await shown()).includes("Signin") && Date.now() < until) {
          await settle(100);
        }
        desktop = (await xdotool(["getactivewindow", "get_desktop_for_window"]).catch(() => "")).trim();
        for (const character of "hello") {
          await person.type(character);
        }
        await settle(300);
        signin = await sylo.done("observe", { window: "w1" });
        theirs = await sylo.done("observe", { window: "w2" });
      });
      expect(desktop).toBe("1");
      expect(observed(signin).title).toBe("Signin");
      expect(counted(signin, "keys")).toBe(5);
      expect(observed(theirs).title).toBe("Signin");
      expect(counted(theirs, "keys")).toBe(0);
      await person.leave();
      expect(await xdotool(["get_desktop"])).toContain("0");
    },
    STEP_MS,
  );
});
