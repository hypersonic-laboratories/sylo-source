// Windows (the browser-box spec, rules 120 to 125) against Chrome in a real box: two tasks' windows driven in turn, each call naming its window,
// while the person's display keeps showing the one in front; a pop-up joining its opener's window; a window behind another rendering and taking
// input; view_open bringing a window to the front; and a fill in the window behind, whose field stays shut. It starts one box in local Docker
// from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { readBoxFillOffer, readBoxWindowClosed, readBoxWindowOpened } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, node, observed, Person, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";
import { deviceSeals, type FillContents } from "./fill-device.ts";

const NAME = "bshare-b-e2e";
const STEP_MS = 120_000;
const RUN = "run-windows-1";
const PLANTED = { username: "ana@example.com", password: "Tr0ub4dor&3-Planted" };

// Two pages with a colour each, a counter of animation frames and the page's visibility, a sign-in form that echoes its password, and a page
// with a link that opens a new tab.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const page = (title, colour, extra = "") => \`<!doctype html><title>\${title}</title>
<body style="background:\${colour}">
<h1>\${title}</h1>
<label>Note <input id="note"></label>
<button id="count" onclick="this.textContent = 'Counted ' + (++window.counted)">Count</button>
<p id="vis"></p><p id="ticks"></p>
<script>
window.counted = 0;
let ticks = 0;
const show = () => { document.getElementById("vis").textContent = "visibility " + document.visibilityState; document.getElementById("ticks").textContent = "ticks " + ticks; };
const frame = () => { ticks++; if (ticks % 5 === 0) show(); requestAnimationFrame(frame); };
requestAnimationFrame(frame); show();
</script>\${extra}\`;
const login = \`<!doctype html><title>Sign in</title>
<form><label>Email <input id="email" type="email" autocomplete="username"></label>
<label>Password <input type="password" id="pw" name="password" autocomplete="current-password"></label></form>
<p id="echo"></p>
<script>document.getElementById("pw").addEventListener("input", (event) => {
  document.getElementById("echo").textContent = "You typed " + event.target.value;
});</script>\`;
const pages = {
  "/alpha": page("Alpha", "#d33"),
  "/beta": page("Beta", "#33d", '<a href="/gamma" target="_blank">Open gamma</a>'),
  "/gamma": page("Gamma", "#3a3"),
  "/popper": page("Popper", "#ccc", '<button onclick="window.open(\\'/beta\\', \\'_blank\\', \\'popup,width=400,height=300\\')">Pop out</button>'),
  "/popper2": page("Popper2", "#ccd", '<button onclick="window.open(\\'/beta\\', \\'_blank\\', \\'popup,width=400,height=300,noopener\\')">Pop out</button>'),
  "/echo": page("Echo", "#eee"),
  "/login": login,
};
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = pages[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("windows in a box", () => {
  let test: TestBox;
  let sylo: Sylo;

  // The title of the window the X display has in front, which is what neko streams to the person; asked again while the display has none.
  async function displayed(): Promise<string> {
    const xdotool = (args: string[]): Promise<string> => docker(["exec", "-u", "neko", "-e", "DISPLAY=:99.0", NAME, "xdotool", ...args]);
    for (let tries = 0; ; tries++) {
      try {
        return (await xdotool(["getactivewindow", "getwindowname"])).trim();
      } catch (error) {
        // The window manager sets no active window while Chrome's focus sits in a window of its own that the manager doesn't list: the
        // window the keyboard focus is in is the one on show then.
        const focused = (await xdotool(["getwindowfocus", "getwindowname"]).catch(() => "")).trim();
        if (focused !== "") {
          return focused;
        }
        if (tries >= 60) {
          throw error;
        }
        await settle(250);
      }
    }
  }

  const tabsOf = (text: string): string[] => observed(text).tabs.map((tab) => `${tab.tab}${tab.current ? "*" : ""}`);

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 8, port: 8782, udpPort: 20_220, brokerPort: 8792, pages: PAGES_SERVER, trusted: true });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    const hello = await sylo.hello;
    expect(hello.minor).toBe(BOX_MINOR);
    expect(hello.ops).toEqual(expect.arrayContaining(["window_new", "window_close"]));
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "opens a window behind the front one, and two windows are driven in turn with the front window never changing",
    async () => {
      await sylo.done("open", { url: `${SHOP}/alpha` });
      expect(await displayed()).toContain("Alpha");

      const opened = readBoxWindowOpened(await sylo.done("window_new", { url: `${SHOP}/beta` }));
      expect(opened).toEqual({ window: "w2", tab: "t2" });
      // The new window is behind: the display still shows the first.
      expect(await displayed()).toContain("Alpha");

      const first = await sylo.done("observe", { window: "w1" });
      const second = await sylo.done("observe", { window: "w2" });
      expect(observed(first)).toMatchObject({ title: "Alpha", url: `${SHOP}/alpha` });
      expect(observed(second)).toMatchObject({ title: "Beta", url: `${SHOP}/beta` });
      expect(tabsOf(first)).toEqual(["t1*"]);
      expect(tabsOf(second)).toEqual(["t2*"]);
      // A call without a window works in the first window, as before.
      expect(tabsOf(await sylo.done("observe"))).toEqual(["t1*"]);
      expect(await sylo.done("tabs_list", { window: "w2" })).toBe(`Tabs:\n  t2 (this one) "Beta" ${SHOP}/beta`);

      // Typing and clicking in the window behind, then in the front one, in turn.
      const note = node(second, "textbox", "Note");
      expect(await sylo.done("type", { window: "w2", ...note, text: "for beta" })).toContain(`${note.ref} textbox "Note" = "for beta"`);
      const count = node(second, "button", "Count");
      expect(await sylo.done("click", { window: "w2", ...count })).toContain('button "Counted 1"');
      expect(await displayed()).toContain("Alpha");
      const alphaNote = node(first, "textbox", "Note");
      expect(await sylo.done("type", { window: "w1", ...alphaNote, text: "for alpha" })).toContain('textbox "Note" = "for alpha"');
      expect(await sylo.done("press", { window: "w2", keys: "tab" })).toContain("Pressed tab.");
      expect(await sylo.done("scroll", { window: "w2", direction: "down" })).toContain("Scrolled down 1 screen.");
      expect(await displayed()).toContain("Alpha");

      // Each window kept its own page.
      expect(await sylo.done("observe", { window: "w1" })).toContain('textbox "Note" = "for alpha"');
      expect(await sylo.done("observe", { window: "w2" })).toContain('textbox "Note" = "for beta"');
      // A ref of one window's page is not another's.
      expect(await sylo.call("click", { window: "w1", ...count })).toMatchObject({ outcome: "refused", code: "stale_ref" });
      expect(await sylo.call("observe", { window: "w9" })).toMatchObject({ outcome: "refused", code: "not_found" });
    },
    STEP_MS,
  );

  it(
    "renders and animates a window behind another, as the front one does",
    async () => {
      const a = await sylo.done("observe", { window: "w2" });
      expect(a).toContain("visibility visible");
      const ticks = (text: string): number => Number.parseInt(text.split("ticks ")[1] ?? "-1", 10);
      await sylo.done("wait", { window: "w2", seconds: 3 });
      const b = await sylo.done("observe", { window: "w2" });
      expect(ticks(b)).toBeGreaterThan(ticks(a));
      expect(await displayed()).toContain("Alpha");
    },
    STEP_MS,
  );

  it(
    "opens a tab in a window by its name, and a pop-up joins its opener's window, becoming that window's current tab",
    async () => {
      const made = await sylo.done("tabs_new", { window: "w2", url: `${SHOP}/gamma` });
      expect(made.split("\n")[0]).toBe(`Opened ${SHOP}/gamma in new tab t3. Outcome: navigated to "${SHOP}/gamma". The site answered HTTP 200.`);
      expect(tabsOf(made)).toEqual(["t2", "t3*"]);
      expect(await displayed()).toContain("Alpha");
      // The first window has its own tabs only.
      expect(await sylo.done("tabs_list", { window: "w1" })).toBe(`Tabs:\n  t1 (this one) "Alpha" ${SHOP}/alpha`);

      expect(tabsOf(await sylo.done("tabs_switch", { window: "w2", tab: "t2" }))).toEqual(["t2*", "t3"]);
      const link = node(await sylo.done("observe", { window: "w2" }), "link", "Open gamma");
      const clicked = await sylo.done("click", { window: "w2", ...link });
      expect(clicked.split("\n")[0]).toMatch(/^Clicked e\d+\. It opened t4\./);
      // The pop-up is the window's current tab now, so the box tells the move to it as a navigation.
      expect(clicked.split("\n")[0]).toContain(`Outcome: navigated to "${SHOP}/gamma".`);
      expect(tabsOf(clicked)).toEqual(["t2", "t3", "t4*"]);
      // The front window's current tab, and the legacy call's, never moved.
      expect(tabsOf(await sylo.done("observe"))).toEqual(["t1*"]);
      expect(await displayed()).toContain("Alpha");

      // A tab of another window is not found, and so is a tab that never was.
      expect(await sylo.call("tabs_switch", { window: "w1", tab: "t3" })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await sylo.call("tabs_close", { window: "w1", tab: "t4" })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await sylo.call("tabs_switch", { tab: "t4" })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await sylo.call("tabs_switch", { window: "w2", tab: "t77" })).toMatchObject({ outcome: "refused", code: "not_found" });

      // Input works on a tab behind the selected one of a window behind the front.
      const behind = await sylo.done("tabs_switch", { window: "w2", tab: "t3" });
      expect(tabsOf(behind)).toEqual(["t2", "t3*", "t4"]);
      const note = node(behind, "textbox", "Note");
      expect(await sylo.done("type", { window: "w2", ...note, text: "in gamma" })).toContain('textbox "Note" = "in gamma"');
      expect(await displayed()).toContain("Alpha");

      expect(tabsOf(await sylo.done("tabs_close", { window: "w2", tab: "t4" }))).toEqual(["t2", "t3*"]);
      expect(tabsOf(await sylo.done("tabs_close", { window: "w2", tab: "t3" }))).toEqual(["t2*"]);
    },
    STEP_MS,
  );

  it(
    "replaces a window's last tab with a blank one, and closes a window with its tabs",
    async () => {
      const { window, tab } = readBoxWindowOpened(await sylo.done("window_new")) ?? { window: "", tab: "" };
      expect({ window, tab }).toEqual({ window: "w3", tab: "t5" });
      const closed = await sylo.done("tabs_close", { window, tab });
      expect(tabsOf(closed)).toHaveLength(1);
      expect(observed(closed).tabs[0]?.tab).not.toBe(tab);
      expect(observed(closed).url).toBe("about:blank");
      await sylo.done("tabs_new", { window, url: `${SHOP}/gamma` });
      expect(readBoxWindowClosed(await sylo.done("window_close", { window }))).toBe("w3");
      expect(await sylo.call("observe", { window })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await sylo.call("window_close", { window })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await displayed()).toContain("Alpha");
      // A closed window's number is not given again.
      const again = readBoxWindowOpened(await sylo.done("window_new"));
      expect(again?.window).toBe("w4");
      await sylo.done("window_close", { window: again?.window ?? "" });
    },
    STEP_MS,
  );

  it(
    "brings a window to the front of the display for view_open with that window, and not otherwise",
    async () => {
      const person = await Person.join(sylo, test.box, "p1");
      // Joining opened a view without a window: the display still shows the first window.
      expect(await displayed()).toContain("Alpha");
      await sylo.done("view_open", { view: "p2", window: "w2" });
      expect(await displayed()).toContain("Beta");
      await sylo.done("view_open", { view: "p3", window: "w1" });
      expect(await displayed()).toContain("Alpha");
      expect(await sylo.call("view_open", { view: "p4", window: "w9" })).toMatchObject({ outcome: "refused", code: "not_found" });

      // The person's hands: while they hold control of the first window, it stays in front, no view moves the display, and its own page ops
      // and its closing wait for them (another window's calls run: the person's own desktop, takeover.e2e.test.ts).
      await sylo.done("view_control", { view: "p1", control: "person" });
      for (const [op, args] of [
        ["window_close", { window: "w1" }],
        ["view_open", { view: "p5", window: "w2" }],
        ["click", { window: "w1", ref: "e1", role: "button" }],
        ["open", { url: `${SHOP}/gamma` }],
        ["tabs_new", { window: "w1" }],
      ] as const) {
        expect(await sylo.call(op, args), op).toMatchObject({ outcome: "refused", code: "person_active" });
      }
      expect(await displayed()).toContain("Alpha");
      // A look still works, in any window.
      expect(observed(await sylo.done("observe", { window: "w2" })).title).toBe("Beta");
      await sylo.done("view_control", { view: "p1", control: "sylo" });
      for (const view of ["p2", "p3"]) {
        await sylo.done("view_close", { view });
      }
      await person.leave();
    },
    STEP_MS,
  );

  it(
    "brings each view's own window in front for view_show, in the order the viewers join, and not under the person's hands",
    async () => {
      await sylo.done("view_open", { view: "s1", window: "w1" });
      await sylo.done("view_open", { view: "s2", window: "w2" });
      // The last view opened is on show: the older view's stream would show Beta (the bug view_show fixes).
      expect(await displayed()).toContain("Beta");
      // Viewers join in the order a, b, a: each sees its own task's window.
      for (const [view, title] of [
        ["s1", "Alpha"],
        ["s2", "Beta"],
        ["s1", "Alpha"],
      ] as const) {
        expect(await sylo.done("view_show", { view })).toBe(JSON.stringify({ view, shown: true }));
        expect(await displayed(), `view_show ${view}`).toContain(title);
      }
      expect(await sylo.call("view_show", { view: "nope" })).toMatchObject({ outcome: "refused", code: "not_found" });

      // Under the person's hands the display does not change.
      await sylo.done("view_control", { view: "s1", control: "person" });
      expect(await sylo.call("view_show", { view: "s2" })).toMatchObject({ outcome: "refused", code: "person_active" });
      expect(await displayed()).toContain("Alpha");
      await sylo.done("view_control", { view: "s1", control: "sylo" });
      await sylo.done("view_show", { view: "s2" });
      expect(await displayed()).toContain("Beta");

      // A window that has gone.
      const doomed = readBoxWindowOpened(await sylo.done("window_new"));
      await sylo.done("view_open", { view: "s3", window: String(doomed?.window) });
      await sylo.done("window_close", { window: String(doomed?.window) });
      expect(await sylo.call("view_show", { view: "s3" })).toMatchObject({ outcome: "refused", code: "not_found" });
      for (const view of ["s1", "s2", "s3"]) {
        await sylo.done("view_close", { view });
      }
    },
    STEP_MS,
  );

  it(
    "brings a view's window in front when control goes to the person, and refuses once that window is gone",
    async () => {
      await sylo.done("view_open", { view: "q2", window: "w2" });
      await sylo.done("view_open", { view: "q1", window: "w1" });
      expect(await displayed()).toContain("Alpha");
      await sylo.done("view_control", { view: "q2", control: "person" });
      expect(await displayed()).toContain("Beta");
      await sylo.done("view_control", { view: "q2", control: "sylo" });
      await sylo.done("view_control", { view: "q1", control: "person" });
      expect(await displayed()).toContain("Alpha");
      await sylo.done("view_control", { view: "q1", control: "sylo" });

      const doomed = readBoxWindowOpened(await sylo.done("window_new"));
      await sylo.done("view_open", { view: "q3", window: String(doomed?.window) });
      await sylo.done("window_close", { window: String(doomed?.window) });
      expect(await sylo.call("view_control", { view: "q3", control: "person" })).toMatchObject({ outcome: "refused", code: "not_found" });
      // Control stayed with Sylo.
      expect(observed(await sylo.done("observe", { window: "w1" })).title).toBe("Alpha");
      for (const view of ["q1", "q2", "q3"]) {
        await sylo.done("view_close", { view });
      }
    },
    STEP_MS,
  );

  it(
    "joins a pop-up window to its opener's window as a tab, and never makes a window of it",
    async () => {
      const probe = readBoxWindowOpened(await sylo.done("window_new"));
      const top = Number(String(probe?.window).slice(1));
      await sylo.done("window_close", { window: String(probe?.window) });
      await sylo.done("open", { window: "w2", url: `${SHOP}/popper` });
      const page = await sylo.done("observe", { window: "w2" });
      const clicked = await sylo.done("click", { window: "w2", ...node(page, "button", "Pop out") });
      expect(clicked).toMatch(/It opened t\d+\./);
      const tabs = await sylo.done("tabs_list", { window: "w2" });
      expect(tabs).toContain('"Beta"');
      expect(await sylo.done("tabs_list", { window: "w1" })).not.toContain("Beta");
      // The display stays on the front window.
      await settle(500);
      expect(await displayed()).toContain("Alpha");
      // No window was made of it: the next number is the next.
      const next = readBoxWindowOpened(await sylo.done("window_new"));
      expect(next?.window).toBe(`w${top + 1}`);
      await sylo.done("window_close", { window: String(next?.window) });

      // A link of the pop-up window's page is opened by Chrome in the tabbed window it last had active, which may be the first window's: the
      // tab is still the pop-up's, so it is w2's.
      const pop = tabs.split("\n").find((line) => line.includes('"Beta"'));
      await sylo.done("tabs_switch", { window: "w2", tab: String(pop?.trim().split(" ")[0]) });
      const beta = await sylo.done("observe", { window: "w2" });
      const linked = await sylo.done("click", { window: "w2", ...node(beta, "link", "Open gamma") });
      expect(linked).toMatch(/It opened t\d+\./);
      await settle(500);
      expect(await sylo.done("tabs_list", { window: "w1" })).not.toContain("Gamma");
      expect(await sylo.done("tabs_list", { window: "w2" })).toContain('"Gamma"');
      expect(await displayed()).toContain("Alpha");
      const second = await sylo.done("tabs_list", { window: "w2" });
      for (const tab of second.split("\n").filter((line) => line.includes("Gamma") || line.includes("Beta"))) {
        await sylo.done("tabs_close", { window: "w2", tab: tab.trim().split(" ")[0] ?? "" });
      }
    },
    STEP_MS,
  );

  it(
    "joins a pop-up opened with noopener to its opener's window too, as Chrome still names its opener",
    async () => {
      await sylo.done("open", { window: "w2", url: `${SHOP}/popper2` });
      const page = await sylo.done("observe", { window: "w2" });
      const before = (await sylo.done("tabs_list", { window: "w2" })).split("\n").length;
      await sylo.done("click", { window: "w2", ...node(page, "button", "Pop out") });
      await settle(1500);
      const after = await sylo.done("tabs_list", { window: "w2" });
      expect(after.split("\n")).toHaveLength(before + 1);
      expect(after).toContain('"Beta"');
      expect(await displayed()).toContain("Alpha");
      // No window was made of it.
      expect(await sylo.call("tabs_list", { window: "w9" })).toMatchObject({ code: "not_found" });
    },
    STEP_MS,
  );

  it(
    "fills a login in the window behind: the field stays shut, and a result of another window's still wipes what it filled",
    async () => {
      const seal = await deviceSeals(RUN);
      await sylo.done("open", { window: "w2", url: `${SHOP}/login` });
      const login = await sylo.done("observe", { window: "w2" });
      const password = node(login, "password", "Password");
      expect(await sylo.call("type", { window: "w2", ...password, text: "guess" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      // The offer names the window it looks in: the first window has no such field.
      expect(await sylo.call("fill_offer", { run: RUN, window: "w1", ...password })).toMatchObject({ outcome: "refused", code: "stale_ref" });
      const offer = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, window: "w2", ...password }));
      expect(offer).toMatchObject({ origin: SHOP, top: SHOP, field: "password", username: true });
      const contents: FillContents = { kind: "login", username: PLANTED.username, password: PLANTED.password };
      // The fill types where it was offered, whatever window the call or the front is.
      expect(JSON.parse(await sylo.done("fill", { fill: String(offer?.fill), sealed: await seal(offer, contents) }))).toEqual({ filled: 2 });
      expect(await displayed()).toContain("Alpha");

      const seen = await sylo.done("observe", { window: "w2" });
      expect(seen).not.toContain(PLANTED.password);
      expect(seen).not.toContain(PLANTED.username);
      expect(seen).toContain('text "You typed [secret]"');
      expect(seen).toMatch(/e\d+ password "Password" \[(focused, )?filled(, fills-password)?\]/);
      expect(await sylo.call("type", { window: "w2", ...node(seen, "textbox", "Email"), text: "x" })).toMatchObject({ code: "secret_field" });
      expect(await sylo.call("type", { window: "w2", ...node(seen, "password", "Password"), text: "x" })).toMatchObject({ code: "secret_field" });

      // The first window's page echoes the planted password as its note: its result is wiped too.
      await sylo.done("open", { window: "w1", url: `${SHOP}/echo` });
      const echo = await sylo.done("observe", { window: "w1" });
      const typed = await sylo.done("type", { window: "w1", ...node(echo, "textbox", "Note"), text: PLANTED.password });
      expect(typed).not.toContain(PLANTED.password);
      expect(typed).toContain('textbox "Note" = "[secret]"');
      expect(await sylo.done("fill_end", { run: RUN })).toContain('"ended":true');
    },
    STEP_MS,
  );

  it(
    "takes a window and a window op only on a connection of minor 7 or more",
    async () => {
      sylo.close();
      const older = new Sylo(test.box.brokerUrl, test.box.secret, 6);
      await older.hello;
      expect(await older.call("window_new")).toMatchObject({ outcome: "refused", code: "unsupported" });
      expect(await older.call("window_close", { window: "w2" })).toMatchObject({ outcome: "refused", code: "unsupported" });
      expect(await older.call("observe", { window: "w1" })).toMatchObject({ outcome: "refused", code: "invalid_args" });
      expect(observed(await older.done("observe"))).toMatchObject({ url: `${SHOP}/echo` });
      older.close();
      sylo = new Sylo(test.box.brokerUrl, test.box.secret);
      await sylo.hello;

      // The last window stays: close the others, then the first.
      await sylo.done("window_close", { window: "w2" });
      expect(await sylo.call("window_close", { window: "w1" })).toMatchObject({ outcome: "refused", code: "busy" });
      expect(observed(await sylo.done("observe")).url).toBe(`${SHOP}/echo`);
    },
    STEP_MS,
  );

  // The broker takes connections again only once Chrome is up: a new connection is tried until the box says hello, and the try is dropped otherwise.
  async function reconnect(): Promise<Sylo> {
    const until = Date.now() + 180_000;
    for (;;) {
      const next = new Sylo(test.box.brokerUrl, test.box.secret);
      const answered = await Promise.race([
        next.hello.then(
          () => true,
          () => false,
        ),
        settle(4000).then(() => false),
      ]);
      if (answered) {
        return next;
      }
      next.close();
      if (Date.now() >= until) {
        throw new Error("the broker did not answer after its restart");
      }
      await settle(1000);
    }
  }

  it("goes on numbering windows after the broker restarts in the same container", async () => {
    const before = readBoxWindowOpened(await sylo.done("window_new"));
    const top = Number(String(before?.window).slice(1));
    sylo.close();
    await docker(["exec", NAME, "supervisorctl", "-c", "/etc/neko/supervisord.conf", "restart", "broker"]);
    sylo = await reconnect();
    // Chrome started again with the broker: its one window has the next number, and the numbers before are not_found.
    for (const window of ["w1", "w2", String(before?.window)]) {
      expect(await sylo.call("tabs_list", { window }), window).toMatchObject({ outcome: "refused", code: "not_found" });
    }
    expect(await sylo.done("tabs_list", { window: `w${top + 1}` })).toContain("about:blank");
    expect(await sylo.done("tabs_list")).toContain("about:blank");
    expect(readBoxWindowOpened(await sylo.done("window_new"))?.window).toBe(`w${top + 2}`);
  }, 300_000);
});
