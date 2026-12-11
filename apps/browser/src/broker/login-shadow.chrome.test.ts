// A device's login filled into a sign-in form that lives in an open shadow root with no `<form>` (the browser-box spec, rules 78 and 80), against a real
// Chrome: the password's username is the email field of its own shadow root, never a text box of the page around it (a header's search box); the email
// field's offer sees the password beside it; and a fill finds the password again after the component draws itself again. It runs only when asked, with
// SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own with a profile in a temporary directory, and
// serves the pages over TLS with a certificate of its own that only that Chrome takes. The login is made up.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: a port of its own when another run holds the default.
const PORT = Number(process.env.SYLO_LOGIN_SHADOW_PORT ?? 20612);
const ORIGIN = `https://login.example.com:${PORT}`;
const LOGIN = { username: "ana@example.com", password: "Made-up-Pa55word" };
const TYPED_FIRST = "typed-first@example.com";

// Every field a page's input reaches is reported to the server (by the field's id, across shadow roots), so a value that lands in any field shows in its log.
const LOG: string[] = [];
const LOGGER =
  // biome-ignore lint/security/noSecrets: a page's own script, no secret.
  "document.addEventListener('input', (e) => { const t = e.composedPath()[0]; fetch('/log?id=' + (t.id || '?') + '&v=' + encodeURIComponent(t.value ?? '')); }, true);";
// The login component: an email and a password field in an open shadow root, no `<form>`, a header search box (a plain text box) before it in the page.
// `goOn` draws the component again, keeping what the email field held, as a framework's re-render does.
const SHADOW = `<!doctype html><meta charset=utf-8><title>Sign in</title><body>
<header><label>Search site <input id=q type=text name=q></label></header>
<div id=app></div>
<script>${LOGGER}
const root = document.getElementById('app').attachShadow({ mode: 'open' });
const draw = () => {
  root.innerHTML = '<label>Email <input id=u name=username autocomplete=username></label><label>Password <input id=p name=password type=password autocomplete=current-password></label><button id=go>Sign in</button>';
  root.getElementById('go').addEventListener('click', () => {
    document.body.innerHTML = '<h1>Signed in as ' + root.getElementById('u').value + ' with a password of ' + root.getElementById('p').value.length + ' characters</h1>';
  });
};
draw();
window.goOn = () => {};
window.redraw = () => { const u = root.getElementById('u').value; draw(); root.getElementById('u').value = u; };
</script></body>`;
const PAGES: Record<string, string> = { "/shadow": SHADOW };

let dir = "";
let server: Server;
let chrome: ChildProcess;
let cdp: Cdp;
let driver: BrowserDriver;
let calls = 0;

const call = (op: string, args: Record<string, unknown> = {}) =>
  ({ callId: `c${++calls}`, op, args, deadline: Date.now() + 60_000, cancelled: new AbortController().signal, connection: 1, minor: 29 }) as never;
const said = (error: unknown): string => {
  const e = error as { outcome?: string; code?: string; detail?: string; message?: string };
  return `${e.outcome ?? "error"}:${e.code ?? e.message ?? ""}${e.detail === undefined ? "" : `/${e.detail}`}`;
};
const refOf = (text: string, line: RegExp): string =>
  text
    .split("\n")
    .find((each) => line.test(each))
    ?.match(/\b(e\d+)\b/)?.[1] ?? "";
const look = async (): Promise<string> => String(await driver.observe({ minor: 29 }, call("observe")));
const inPage = async (expression: string): Promise<unknown> => {
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
  const target = targetInfos.find((each) => each.type === "page" && each.url.startsWith(ORIGIN));
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target?.targetId, flatten: true })) as { sessionId: string };
  const { result } = (await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, { sessionId })) as { result: { value: unknown } };
  return result.value;
};
// What landed in a field, by the page's own report of every input: the last value each field id took.
const lastIn = (id: string): string | undefined =>
  LOG.filter((line) => line.startsWith(`${id} `))
    .at(-1)
    ?.slice(id.length + 1);

/** One sign-in as a task and a person's phone make it, offered at the password field: what the fill answered, and what the page says it signed in with. */
async function signIn(redraw: boolean): Promise<{ readonly fill: string; readonly signed: string }> {
  LOG.length = 0;
  await driver.act(call("open", { url: `${ORIGIN}/shadow` }));
  let seen = await look();
  await driver.act(call("type", { ref: refOf(seen, /textbox "Email"/), role: "textbox", name: "Email", text: TYPED_FIRST }));
  seen = await look();
  const password = refOf(seen, /password "Password"/);
  const place = await driver.fillPlace(call("fill_offer", { ref: password, role: "password", name: "Password" }));
  expect(place.kind).toBe("password");
  if (redraw) {
    await inPage("window.redraw()");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const now = await driver.fillPlaceNow(place);
  let fill: string;
  if (now === undefined) {
    fill = "refused:not_found";
  } else if (now.frames.frame.origin !== place.origin || now.frames.top.origin !== place.top) {
    fill = "refused:bad_seal";
  } else {
    fill = await driver.fillIn(now.place, now.frames, { kind: "login", ...LOGIN }, call("fill")).then((count) => `filled ${count}`, said);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  seen = await look();
  const go = refOf(seen, /button "Sign in"/);
  if (go !== "") {
    await driver.act(call("click", { ref: go, role: "button", name: "Sign in" })).catch(() => undefined);
    seen = await look();
  }
  return { fill, signed: seen.match(/Signed in as (.*?) with a password of \d+ characters/)?.[0] ?? "not signed in" };
}

// The box wipes the username a fill typed from every look, as `your account` (rule 81).
const SIGNED = `Signed in as your account with a password of ${LOGIN.password.length} characters`;

describe.skipIf(CHROME === undefined)("a device's login filled into a sign-in form in an open shadow root", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "login-shadow-"));
    const key = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "1",
        "-subj",
        "/CN=login.example.com",
        "-addext",
        "subjectAltName=DNS:*.example.com",
      ],
      { stdio: "ignore" },
    );
    // Chrome takes this one certificate as valid, so a page's security state is secure, which a fill requires (rule 77).
    const spki = execFileSync("sh", [
      "-c",
      `openssl x509 -pubkey -noout -in '${cert}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
    ])
      .toString()
      .trim();
    server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
      const url = new URL(request.url ?? "/", `https://${request.headers.host}`);
      if (url.pathname === "/log") {
        LOG.push(`${url.searchParams.get("id")} ${url.searchParams.get("v")}`);
        response.writeHead(204).end();
        return;
      }
      const body = PAGES[url.pathname];
      response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
    }).listen(PORT);
    chrome = spawn(
      CHROME ?? "",
      [
        "--headless=new",
        `--user-data-dir=${dir}/profile`,
        "--use-mock-keychain",
        "--password-store=basic",
        "--no-first-run",
        "--remote-debugging-pipe",
        "--window-size=1280,900",
        "--host-resolver-rules=MAP *.example.com 127.0.0.1",
        `--ignore-certificate-errors-spki-list=${spki}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    driver = await BrowserDriver.attach(cdp);
  }, 30_000);

  afterAll(async () => {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("offered at the password, types the username into the shadow root's email field and never into the page's search box", async () => {
    expect(await signIn(false)).toEqual({ fill: "filled 2", signed: SIGNED });
    expect(lastIn("u")).toBe(LOGIN.username);
    expect(lastIn("q")).toBeUndefined();
    expect(LOG.filter((line) => line.startsWith("q ") || line.startsWith("? "))).toEqual([]);
  }, 60_000);

  it("finds the password again after the component draws itself again, and signs in", async () => {
    expect(await signIn(true)).toEqual({ fill: "filled 2", signed: SIGNED });
    expect(lastIn("q")).toBeUndefined();
  }, 60_000);

  it("offers the email field as the fill of the password beside it in the same shadow root, not as a step of its own", async () => {
    LOG.length = 0;
    await driver.act(call("open", { url: `${ORIGIN}/shadow` }));
    const seen = await look();
    const place = await driver.fillPlace(call("fill_offer", { ref: refOf(seen, /textbox "Email"/), role: "textbox", name: "Email" }));
    expect(place).toMatchObject({ kind: "password" });
    expect(place.username).toBeDefined();
    expect(place.identifier).not.toBe(true);
    const now = await driver.fillPlaceNow(place);
    expect(now).toBeDefined();
    const fill =
      now === undefined
        ? "none"
        : await driver.fillIn(now.place, now.frames, { kind: "login", ...LOGIN }, call("fill")).then((count) => `filled ${count}`, said);
    expect(fill).toBe("filled 2");
    await new Promise((resolve) => setTimeout(resolve, 300));
    // biome-ignore lint/security/noSecrets: a page's own expression, no secret.
    expect(await inPage("document.getElementById('q').value")).toBe("");
  }, 60_000);
});
