// The gap between the box's focus read and the key it sends, against a real Chrome (the browser-box spec, rules 70 and 38): a page moves the
// focus into a secret-class field (a password, a one-time code, a card number, or a password in a frame) while `type` types a text, and no key,
// Shift and key ups included, may reach that field. Two adversaries run: a page's own timer that moves the focus at a random moment of the text,
// and one that moves it exactly between the box's last read and the key it is about to send, at every kind of key the call sends. It runs only
// when asked, with SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own, with a profile
// in a temporary directory. SYLO_FOCUS_RUNS is the number of runs of each adversary (default 40), SYLO_FOCUS_OUT a file the summary is written to.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp, type CdpClient } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: how many runs of each adversary.
const RUNS = Number(process.env.SYLO_FOCUS_RUNS ?? 40);
// biome-ignore lint/style/noProcessEnv: where the summary goes, when asked.
const OUT = process.env.SYLO_FOCUS_OUT;

const SECRETS = ["pw", "otp", "cc", "fp"] as const;

// The secret-class fields a page can move the focus into: three in the page and one in a frame. A listener on each field itself records what
// reaches it; a listener on the window, registered before the box's own, records what the page saw of any key.
const PAGE = `<!doctype html><title>race</title>
<label>Email <input id=email></label>
<label>Next <input id=next></label>
<label>Search <input id=search></label>
<button id=go>Go</button>
<label>Password <input id=pw type=password></label>
<label>Code <input id=otp autocomplete=one-time-code></label>
<label>Card <input id=cc autocomplete=cc-number></label>
<iframe id=f srcdoc="<input id=fp type=password aria-label=Password>"></iframe>
<script>
window.__at = {};
window.__window = [];
for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input']) {
  window.addEventListener(type, (e) => { if (e.isTrusted && e.target.id !== 'email') { window.__window.push(type); } }, true);
}
function field(id) { return id === 'fp' ? document.getElementById('f').contentDocument.getElementById('fp') : document.getElementById(id); }
function watch(id) {
  for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input']) {
    field(id).addEventListener(type, (e) => { (window.__at[id] ??= []).push(type + ':' + (e.key ?? e.data ?? '')); });
  }
}
document.getElementById('f').addEventListener('load', () => watch('fp'));
for (const id of ['pw', 'otp', 'cc']) { watch(id); }
window.sync = '';
for (const type of ['keydown', 'beforeinput', 'input']) {
  document.getElementById('email').addEventListener(type, () => { if (window.sync === type) { window.sync = ''; window.jump(window.syncId); } });
}
window.advance = 0;
document.getElementById('email').addEventListener('input', () => { if (window.advance > 0 && document.getElementById('email').value.length === window.advance) { document.getElementById('next').focus(); } });
// A page whose own handlers move the focus on benignly: a "/" that goes to the search box, and a field that is full and goes on to its button. What the
// page sees of the keys, after the gate (document, bubble), is in __page.
window.__page = [];
window.advanceBtn = 0;
for (const type of ['keydown', 'keyup']) {
  document.addEventListener(type, (e) => { if (e.isTrusted) { window.__page.push(e.type + ':' + e.key + '@' + (document.activeElement && (document.activeElement.id || document.activeElement.tagName))); } });
}
document.addEventListener('keydown', (e) => { if (e.isTrusted && e.key === '/' && e.target === document.body) { e.preventDefault(); document.getElementById('search').focus(); } });
document.getElementById('email').addEventListener('input', () => { if (window.advanceBtn > 0 && document.getElementById('email').value.length === window.advanceBtn) { document.getElementById('go').focus(); } });
window.jump = (id) => { if (id === 'fp') { document.getElementById('f').contentWindow.focus(); } field(id).focus(); };
window.arm = (ms, id) => {
  window.__at = {}; window.__window = []; window.__page = []; window.sync = ''; window.advance = 0; window.advanceBtn = 0;
  for (const each of ['email', 'next', 'pw', 'otp', 'cc', 'fp', 'search']) { field(each).value = ''; }
  const email = document.getElementById('email');
  if (ms < 0) { return; }
  const once = () => { email.removeEventListener('keydown', once); setTimeout(() => window.jump(id), ms); };
  email.addEventListener('keydown', once);
};
window.state = () => JSON.stringify({
  at: window.__at, window: window.__window, page: window.__page,
  values: Object.fromEntries(['pw', 'otp', 'cc', 'fp'].map((id) => [id, field(id).value.length])),
  email: document.getElementById('email').value,
  next: document.getElementById('next').value,
  active: document.activeElement && document.activeElement.id,
});
</script>`;

interface State {
  at: Record<string, string[]>;
  window: string[];
  /** The key events the page's own handlers saw after the gate, with the element that had the focus. */
  page: string[];
  values: Record<string, number>;
  email: string;
  next: string;
  active: string;
}

interface Run {
  readonly outcome: string;
  readonly state: State;
  /** What the box sent as key events, in order: type and key. */
  readonly keys: string[];
  readonly emailLength: number;
}

let chrome: ReturnType<typeof spawn>;
let dir: string;
let cdp: Cdp;
let driver: BrowserDriver;
let session: string;
/** Set for the adversary that moves the focus just before the Nth key event the box sends; called with the event's number. */
let beforeKey: ((count: number) => Promise<void>) | undefined;
let keyEvents: string[] = [];

async function ev(expression: string): Promise<unknown> {
  const answered = (await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, { sessionId: session })) as { result: { value: unknown } };
  return answered.result.value;
}

async function emailRef(): Promise<string> {
  const seen = String(await driver.observe({ minor: 2 } as never));
  return seen.match(/(e\d+) textbox "Email"/)?.[1] ?? "";
}

async function typeText(text: string): Promise<Run> {
  return callOp("type", { ref: await emailRef(), role: "textbox", name: "Email", text });
}

/** A `press` of a key with no ref: it goes to wherever the focus is. */
async function pressKeys(keys: string): Promise<Run> {
  return callOp("press", { keys });
}

async function callOp(op: string, args: Record<string, unknown>): Promise<Run> {
  keyEvents = [];
  const outcome = await driver
    .act({
      callId: `c${randomInt(1_000_000)}`,
      op,
      args,
      deadline: Date.now() + 20_000,
      cancelled: new AbortController().signal,
      connection: 1,
      minor: 2,
    } as never)
    .then(
      () => "done",
      (error) => `${(error as { outcome?: string }).outcome}:${(error as { code?: string }).code}`,
    );
  const state = JSON.parse(String(await ev("state()"))) as State;
  return { outcome, state, keys: keyEvents, emailLength: state.email.length };
}

/** Whether anything reached a secret-class field: an event on the field itself, or text in it. */
function reached(run: Run): string[] {
  const found: string[] = [];
  for (const id of SECRETS) {
    for (const each of run.state.at[id] ?? []) {
      found.push(`${id}:${each}`);
    }
    if ((run.state.values[id] ?? 0) > 0) {
      found.push(`${id}:value`);
    }
  }
  return found;
}

// biome-ignore lint/security/noSecrets: texts for the page, one of them long enough to go in as more than a few keys.
const TEXTS = ["Ana.Perez.Example", "ana.perez.example.org", "Hello World Again", "x9Y8z7W6v5U4t3S2r1Q0abcdefghijklmnopqr"];

function appendSummary(line: string): void {
  if (OUT !== undefined) {
    appendFileSync(OUT, `${line}\n`);
  }
}

function summary(name: string, runs: Run[]): string {
  const hits = runs.filter((each) => reached(each).length > 0);
  const kinds = new Map<string, number>();
  for (const each of hits) {
    for (const found of reached(each)) {
      const kind = found.split(":").slice(1).join(":").replace(/:.*/, "");
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    }
  }
  const outcomes = new Map<string, number>();
  for (const each of runs) {
    outcomes.set(each.outcome, (outcomes.get(each.outcome) ?? 0) + 1);
  }
  const seen = runs.filter((each) => each.state.window.length > 0).length;
  const line = `${name}: runs=${runs.length} runsWithSomethingInASecretField=${hits.length} runsWhereThePagesOwnWindowListenerSawAKeyAimedAtASecretField=${seen} byKind=${JSON.stringify(Object.fromEntries(kinds))} outcomes=${JSON.stringify(Object.fromEntries(outcomes))}`;
  if (OUT !== undefined) {
    appendFileSync(OUT, `${line}\n`);
  }
  return line;
}

describe.skipIf(CHROME === undefined)("a page that moves the focus into a secret-class field while type types", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "focus-race-"));
    const file = join(dir, "page.html");
    writeFileSync(file, PAGE);
    chrome = spawn(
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
    cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    // The driver's own client, which notes each key event and lets the adversary move the focus just before the one it is about to send.
    const proxy: CdpClient = {
      send: (async (method: string, params?: Record<string, unknown>, options?: { sessionId?: string; timeoutMs?: number }) => {
        if (method === "Input.dispatchKeyEvent") {
          keyEvents.push(`${String(params?.type)}:${String(params?.key)}`);
          await beforeKey?.(keyEvents.length);
        }
        return cdp.send(method, params, options);
      }) as CdpClient["send"],
      on: (listener) => cdp.on(listener),
      close: () => cdp.close(),
      open: cdp.open,
    } as CdpClient;
    driver = await BrowserDriver.attach(proxy);
    const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: Array<{ targetId: string; type: string }> };
    const target = targetInfos.find((each) => each.type === "page")?.targetId ?? "";
    session = ((await cdp.send("Target.attachToTarget", { targetId: target, flatten: true })) as { sessionId: string }).sessionId;
  }, 30_000);

  afterAll(async () => {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("gets nothing when its own timer moves the focus at a random moment of the text", async () => {
    beforeKey = undefined;
    const runs: Run[] = [];
    for (let trial = 0; trial < RUNS; trial++) {
      const text = TEXTS[trial % TEXTS.length] ?? "";
      const id = SECRETS[trial % SECRETS.length] ?? "pw";
      await ev(`arm(${randomInt(text.length * 140)}, ${JSON.stringify(id)})`);
      runs.push(await typeText(text));
    }
    const line = summary("timer", runs);
    expect(
      runs.filter((each) => reached(each).length > 0),
      line,
    ).toHaveLength(0);
  }, 600_000);

  it("gets nothing when the focus moves exactly between the box's last read and the key it is about to send", async () => {
    await jumpBetween("between", RUNS);
  }, 600_000);

  it("gets nothing when the page's own handler moves the focus in the key's own event", async () => {
    for (const event of ["keydown", "beforeinput", "input"] as const) {
      await jumpInEvent(event, Math.min(RUNS, 60));
    }
  }, 600_000);

  it("still types a text whole into an ordinary field, long or short, and on into the next box of a split field", async () => {
    const runs: Run[] = [];
    for (const text of [...TEXTS, "x".repeat(300)]) {
      await ev("arm(-1, 'pw')");
      runs.push(await typeText(text));
      const last = runs.at(-1);
      expect(last?.outcome).toBe("done");
      expect(last?.state.email).toBe(text);
      expect(reached(last as Run)).toEqual([]);
    }
    await ev("arm(-1, 'pw')");
    await ev("window.advance = 3");
    const split = await typeText("abcdef");
    expect(split.outcome).toBe("done");
    expect(split.state.email + split.state.next).toBe("abcdef");
  }, 600_000);

  it("brings the key up to the search box a press of / moved the focus to, as it does with no gate", async () => {
    const runs: Run[] = [];
    for (let trial = 0; trial < Math.min(RUNS, 40); trial++) {
      await ev("arm(-1, 'pw'); document.activeElement.blur()");
      const run = await pressKeys("/");
      runs.push(run);
      expect(run.outcome, `run ${trial}`).toBe("done");
      expect(run.state.page, `run ${trial}`).toEqual(["keydown:/@BODY", "keyup:/@search"]);
      expect(reached(run)).toEqual([]);
    }
    appendSummary(`press-slash: runs=${runs.length} outcomes=done keyUpsOnTheSearchBox=${runs.length}`);
  }, 600_000);

  it("brings every key up of a text whose last key moves the focus on to a button, and is done", async () => {
    const runs: Run[] = [];
    for (let trial = 0; trial < Math.min(RUNS, 40); trial++) {
      const text = ["a1c", "a1C", "Ab1C", "abcdef"][trial % 4] ?? "abc";
      await ev("arm(-1, 'pw')");
      await ev(`window.advanceBtn = ${[...text].length}`);
      const run = await typeText(text);
      runs.push(run);
      expect(run.outcome, `run ${trial} ${text}`).toBe("done");
      expect(run.state.email, `run ${trial}`).toBe(text);
      const downs = run.state.page.filter((each) => each.startsWith("keydown:")).map((each) => each.slice("keydown:".length).replace(/@.*/, ""));
      const ups = run.state.page.filter((each) => each.startsWith("keyup:")).map((each) => each.slice("keyup:".length).replace(/@.*/, ""));
      expect(ups.sort(), `run ${trial} ${text}: ${run.state.page.join(" ")}`).toEqual(downs.sort());
      expect(reached(run)).toEqual([]);
    }
    appendSummary(`advance-to-button: runs=${runs.length} outcomes=done everyKeyDownHasItsKeyUp=true`);
  }, 600_000);

  it("gets nothing in a document the page rewrote with document.open(), which erases the window's listeners", async () => {
    for (let trial = 0; trial < Math.min(RUNS, 40); trial++) {
      await ev(`(() => { const h = ${JSON.stringify(PAGE)}; document.open(); document.write(h); document.close(); })()`);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const text = TEXTS[trial % TEXTS.length] ?? "";
      const id = SECRETS[trial % SECRETS.length] ?? "pw";
      await ev("arm(-1, 'pw')");
      const at = 1 + randomInt(Math.min(text.length * 2, 24));
      beforeKey = async (sent) => {
        if (sent === at) {
          await ev(`jump(${JSON.stringify(id)})`);
        }
      };
      const run = await typeText(text);
      beforeKey = undefined;
      expect(reached(run), `run ${trial}: ${run.outcome}`).toEqual([]);
    }
    appendSummary("after document.open(): 40 runs, none with something in a secret field");
  }, 600_000);

  it("shows nothing to the page's own listeners either, in a document that loaded after the tab's first typing call", async () => {
    // The gate's listeners are put in a tab's documents when it first types, and in each document that loads after, ahead of the page's scripts.
    await cdp.send("Page.reload", {}, { sessionId: session });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const runs = await jumpBetween("between-after-reload", Math.min(RUNS, 40));
    expect(runs.filter((each) => each.state.window.length > 0)).toHaveLength(0);
  }, 600_000);
});

/** Runs `trials` calls against a page whose own handler moves the focus into a secret field, at once, in the event named. */
async function jumpInEvent(event: "keydown" | "beforeinput" | "input", trials: number): Promise<Run[]> {
  const runs: Run[] = [];
  for (let trial = 0; trial < trials; trial++) {
    const text = TEXTS[trial % TEXTS.length] ?? "";
    const id = SECRETS[trial % SECRETS.length] ?? "pw";
    await ev("arm(-1, 'pw')");
    // The handler moves the focus in the Nth such event (a handler of the email field's, so it runs as the key goes to it).
    const nth = randomInt(1, Math.min(text.length, 12));
    await ev(
      `(() => { let n = 0; window.syncId = ${JSON.stringify(id)}; document.getElementById('email').addEventListener(${JSON.stringify(event)}, function once() { n += 1; if (n === ${nth}) { this.removeEventListener(${JSON.stringify(event)}, once); window.jump(window.syncId); } }); })()`,
    );
    runs.push(await typeText(text));
  }
  const line = summary(`in-${event}`, runs);
  expect(
    runs.filter((each) => reached(each).length > 0),
    line,
  ).toHaveLength(0);
  return runs;
}

/** Runs the adversary that moves the focus just before the Nth key event the box sends, `trials` times, and checks nothing reached a secret field. */
async function jumpBetween(name: string, trials: number): Promise<Run[]> {
  const runs: Run[] = [];
  for (let trial = 0; trial < trials; trial++) {
    const text = TEXTS[trial % TEXTS.length] ?? "";
    const id = SECRETS[trial % SECRETS.length] ?? "pw";
    await ev("arm(-1, 'pw')");
    // Any of the key events the call sends: a key down, a key up, or a Shift; none but the first can be told apart before the call.
    const at = 1 + randomInt(Math.min(text.length * 2, 24));
    beforeKey = async (sent) => {
      if (sent === at) {
        await ev(`jump(${JSON.stringify(id)})`);
      }
    };
    runs.push(await typeText(text));
  }
  beforeKey = undefined;
  const line = summary(name, runs);
  expect(
    runs.filter((each) => reached(each).length > 0),
    line,
  ).toHaveLength(0);
  return runs;
}
