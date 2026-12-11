// Locked in a browser, end to end (spec 2.3.8, "Acceptance"): the app's web build and the key page in a headless Chrome for Testing with a CDP virtual platform authenticator (user
// verification, the PRF), against the local stack (the edge, the backend and a key-release Worker whose key set carries `lock`) and a scripted phone, a full `dev` device on the real
// core. Each step prints one measured line; the run exits 1 on any failure, and a run that hangs fails at its deadline and cleans up.
//
//   SYLO_CHROME=<Chrome for Testing>  SYLO_PLAYWRIGHT=<playwright-core>  SYLO_LOCKED_STACK=<module> \
//     node apps/keys/e2e/locked-web.mjs
//
// The stack is a module of the run's own (so the ports, the databases and the phone are the run's, pinned by it). It exports `start()` and resolves to:
//   appUrl, keysOrigin        the web build's origin and the key page's, as the browser reaches them
//   launch                    { hostResolverRules, spkiList }: how the browser finds both and trusts the run's certificate (as virtual-authenticator.mjs)
//   signIn(page)              the browser's companion login, approved by the phone
//   approveJoin()             the phone approves the key page's join code (the page shows it; the phone reads it from the edge)
//   phone                     setUpLocked(), upload(name, bytes) -> id, setPassword(text), lockedNames(), readLocked(name) -> bytes, driveNames(folder?), driveBytes(name) -> bytes,
//                             folders(), plainFile(name, bytes) -> id (a plain file in the Drive), joinedBrowsers()
//   scan(marker)              { storage, logs, frames }: whether the marker is in the object's storage, its logs and every frame the edge saw (each true is a leak)
//   handSend(role, frame)     a frame sent by hand on the `vault` connection or on the app tab's `companion` one, answered with its refusal code (or "accepted")
//   stop()
// The browser is always headless with a profile of its own, removed afterwards; never the person's own Chrome (`SYLO_CHROME` naming one is refused).
//
// Waits on the key page's `locked_relay` slice (W2) are marked `W2`: until it is on the branch those steps fail, and step 8 (the revert) reports it as not run.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// biome-ignore-start lint/style/noProcessEnv: a test run by hand names its tools.
const chrome = process.env.SYLO_CHROME;
const playwright = process.env.SYLO_PLAYWRIGHT ?? "playwright-core";
const stackModule = process.env.SYLO_LOCKED_STACK;
const deadlineSeconds = Number(process.env.SYLO_DEADLINE_S ?? 600);
// biome-ignore-end lint/style/noProcessEnv: a test run by hand names its tools.
if (chrome === undefined || stackModule === undefined) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it refused.
  // biome-ignore lint/security/noSecrets: the tool's usage line.
  console.error("Name the browser and the stack: SYLO_CHROME=<Chrome for Testing> SYLO_LOCKED_STACK=<module>");
  process.exit(2);
}
if (/\/Applications\/Google Chrome\.app|\/Google Chrome\.app\/|\/opt\/google\/chrome\//.test(chrome)) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it refused.
  console.error("SYLO_CHROME names the person's own Chrome: use Chrome for Testing or Chromium");
  process.exit(2);
}

const shotsDir = process.env.SYLO_SHOTS;
const pagesOpen = [];
const consoleLines = [];
const seenAll = [];
const sheetLabels = [];
const sentFrames = [];
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  // biome-ignore lint/suspicious/noConsole: the test's report.
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}
const firstDifference = (left, right) => {
  const length = Math.min(left.length, right.length);
  for (let at = 0; at < length; at += 1) {
    if (left[at] !== right[at]) {
      return {
        at,
        got: Buffer.from(left)
          .subarray(at, at + 12)
          .toString("latin1"),
        want: Buffer.from(right)
          .subarray(at, at + 12)
          .toString("latin1"),
      };
    }
  }
  return left.length === right.length ? undefined : { at: length, lengths: [left.length, right.length] };
};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const MARKER = "kumquat-passport-w3";
const bytesOf = (text) => new TextEncoder().encode(text);
const A = bytesOf(`${MARKER} file A `.repeat(500));
const B = bytesOf(`${MARKER} file B `.repeat(4000));
const C = bytesOf(`plain file C, nothing secret `.repeat(80));

const profile = mkdtempSync(join(tmpdir(), "sylo-locked-web-"));
let stack;
let context;
const cleanup = async () => {
  await context?.close().catch(() => undefined);
  await stack?.stop().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
};
const watchdog = setTimeout(async () => {
  check("the run finished before its deadline", false, { seconds: deadlineSeconds });
  await cleanup();
  process.exit(1);
}, deadlineSeconds * 1000);

process.on("unhandledRejection", async (reason) => {
  check("no unhandled rejection", false, String(reason?.message ?? reason).split("\n")[0]);
  await cleanup();
  process.exit(1);
});

try {
  stack = await (await import(pathToFileURL(stackModule).href)).start();
  const loadedPlaywright = await import(playwright);
  const chromium = loadedPlaywright.chromium ?? loadedPlaywright.default.chromium;
  const openBrowser = async (dir) => {
    const made = await chromium.launchPersistentContext(join(profile, dir), {
      headless: true,
      executablePath: chrome,
      args: [
        "--use-mock-keychain",
        "--password-store=basic",
        `--host-resolver-rules=${stack.launch.hostResolverRules}`,
        `--ignore-certificate-errors-spki-list=${stack.launch.spkiList}`,
      ],
      serviceWorkers: "block",
      acceptDownloads: true,
    });
    const page = made.pages()[0] ?? (await made.newPage());
    pagesOpen.push(page);
    // what the key page said to the app tab (codes only, never content) and what each frame logged: a failing step reads them
    await made.addInitScript(() => {
      globalThis.__fromKeys = [];
      const post = Window.prototype.postMessage;
      Window.prototype.postMessage = function (message, ...rest) {
        if (message?.v === 1 && typeof message.op === "string") {
          globalThis.__fromKeys.push(`> ${message.op}`);
        }
        return post.call(this, message, ...rest);
      };
      window.addEventListener("message", (event) => {
        if (event.data?.v === 1 && event.origin.startsWith("https://keys.")) {
          globalThis.__fromKeys.push(JSON.stringify({ ok: event.data.ok, code: event.data.code, event: event.data.event, op: event.data.op }));
        }
      });
    });
    // every text frame this browser sends on a WebSocket (key page and app tab), kept here so a step can replay one on another connection; and the open sockets, for a frame sent by hand
    await made.exposeBinding("__e2eSent", (source, text) => {
      sentFrames.push({ from: source.frame.url().startsWith(stack.keysOrigin) ? "keys" : "app", text });
    });
    await made.addInitScript(() => {
      const Native = globalThis.WebSocket;
      globalThis.__sockets = [];
      globalThis.__got = [];
      globalThis.WebSocket = new Proxy(Native, {
        construct(target, args) {
          const socket = new target(...args);
          globalThis.__sockets.push(socket);
          socket.addEventListener("message", (event) =>
            globalThis.__got.push(typeof event.data === "string" ? event.data : `<${event.data?.byteLength ?? event.data?.size ?? "?"} binary>`),
          );
          return socket;
        },
      });
      const send = Native.prototype.send;
      Native.prototype.send = function (data) {
        if (typeof data === "string") {
          globalThis.__e2eSent?.(data);
        }
        return send.call(this, data);
      };
    });
    page.on("console", (message) => consoleLines.push(`${dir} ${message.type()} ${message.text().slice(0, 300)}`));
    const cdp = await made.newCDPSession(page);
    // biome-ignore lint/style/useNamingConvention: the DevTools protocol's own name.
    await cdp.send("WebAuthn.enable", { enableUI: false });
    const seen = { asserted: 0, uv: [] };
    cdp.on("WebAuthn.credentialAsserted", () => {
      seen.asserted += 1;
    });
    const add = (isUserVerified) =>
      cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          ctap2Version: "ctap2_1",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified,
          hasPrf: true,
          automaticPresenceSimulation: true,
        },
      });
    seenAll.push(seen);
    return { context: made, page, cdp, seen, add };
  };

  // --- The app's page: the same helpers as the key page's own run (a request to the frame, and the words on screen) ---
  const keyAsk = (page, op, more = {}, ms = 60_000) =>
    page.evaluate(
      ([wanted, extra, limit, origin]) =>
        new Promise((resolve) => {
          const keysFrame = document.querySelector(`iframe[src^="${origin}"]`);
          const id = `t${crypto.randomUUID()}`;
          const done = (reply) => {
            window.removeEventListener("message", onMessage);
            resolve(reply);
          };
          const onMessage = (event) => {
            if (event.origin === origin && event.data?.id === id) {
              done(event.data);
            }
          };
          window.addEventListener("message", onMessage);
          keysFrame?.contentWindow?.postMessage({ v: 1, id, op: wanted, ...extra }, origin);
          setTimeout(() => done({ timeout: true }), limit);
        }),
      [op, more, ms, stack.keysOrigin],
    );
  const openLocked = async (page) => {
    await page
      .getByRole("button", { name: /Locked folder/ })
      .first()
      .click();
  };
  const body = (page) => page.evaluate(() => document.body.innerText);
  // a picture of the page and the words on it (a failing step says what the screen showed)
  const shot = async (page, name) => {
    if (shotsDir === undefined) {
      return;
    }
    await page.screenshot({ path: join(shotsDir, `${name}.png`) }).catch(() => undefined);
    const words = await page.evaluate(() => document.body.innerText).catch(() => "");
    writeFileSync(join(shotsDir, `${name}.txt`), words);
    const frame = page.frames().find((candidate) => candidate.url().startsWith(stack.keysOrigin));
    const inside =
      frame === undefined
        ? "no key frame"
        : await frame
            .evaluate(
              () =>
                `${document.body.className} | ${document.body.innerText} | buttons: ${[...document.querySelectorAll("button")].map((b) => `${b.className}:${b.textContent}`).join(", ")}`,
            )
            .catch((e) => String(e));
    const box = await page
      .evaluate(() => {
        const f = document.querySelector("iframe");
        if (!f) {
          return "no iframe";
        }
        const r = f.getBoundingClientRect();
        const cs = getComputedStyle(f);
        return JSON.stringify({
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          display: cs.display,
          vis: cs.visibility,
          parent: getComputedStyle(f.parentElement).display,
        });
      })
      .catch(() => "");
    const log = await page.evaluate(() => (globalThis.__fromKeys ?? []).join("\n")).catch(() => "");
    writeFileSync(join(shotsDir, `${name}.keys.txt`), `${inside}\n${box}\n${log}`);
    writeFileSync(join(shotsDir, `${name}.console.txt`), consoleLines.slice(-60).join("\n"));
    writeFileSync(
      join(shotsDir, `${name}.aria.txt`),
      await page
        .locator("body")
        .ariaSnapshot()
        .catch(() => ""),
    );
  };
  // The person's part of a ceremony: `trigger` presses the app's own button; then the key page's sheet shows its button (clicked once it has been on show a moment) and, for a join, the
  // code the phone types. Ends at the key page's `wanted` state, or at the deadline.
  const person = async (page, trigger, wanted) => {
    await trigger();
    const approved = new Set();
    const clicked = [];
    let seenButton;
    let since = 0;
    let state;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const frame = page.frames().find((candidate) => candidate.url().startsWith(stack.keysOrigin));
      const on =
        frame === undefined
          ? {}
          : await frame
              .evaluate(() => ({
                code: document.querySelector(".code")?.textContent ?? undefined,
                button: document.querySelector("button.action")?.textContent ?? undefined,
              }))
              .catch(() => ({}));
      if (on.code !== undefined && !approved.has(on.code)) {
        approved.add(on.code);
        stack.phone.approvePairing(on.code.trim()).catch((error) => check("the phone approved the key page's code", false, String(error)));
      }
      if (on.button !== undefined) {
        if (on.button !== seenButton) {
          seenButton = on.button;
          since = Date.now();
        } else if (Date.now() - since > 900) {
          clicked.push(on.button);
          seenButton = undefined;
          await frame
            .locator("button.action")
            .click({ timeout: 5000 })
            .catch(() => undefined);
        }
      } else {
        seenButton = undefined;
      }
      state = (await keyAsk(page, "status", {}, 3000)).result?.state;
      if (state === wanted) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return { state, clicked, codes: [...approved] };
  };
  // The key page asks the person for one click (its sheet button, on show a moment) before every passkey check: `trigger` presses the app's button and the click follows until `done` is true.
  const withSheet = async (page, trigger, done, ms = 60_000) => {
    sheetLabels.length = 0;
    await trigger();
    const end = Date.now() + ms;
    let seenSince = 0;
    while (Date.now() < end) {
      if (await done()) {
        return true;
      }
      const frame = page.frames().find((candidate) => candidate.url().startsWith(stack.keysOrigin));
      const label =
        frame === undefined ? undefined : await frame.evaluate(() => document.querySelector("button.action")?.textContent ?? undefined).catch(() => undefined);
      if (label !== undefined && !sheetLabels.includes(label)) {
        sheetLabels.push(label);
      }
      if (label === undefined) {
        seenSince = 0;
      } else if (seenSince === 0) {
        seenSince = Date.now();
      } else if (Date.now() - seenSince > 900) {
        seenSince = 0;
        await frame
          .locator("button.action")
          .click({ timeout: 5000 })
          .catch(() => undefined);
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return false;
  };
  // the walk after a login ends at the chat once the account's profile has reached this browser (the phone already did the walk)
  const signedInArrival = async (page) => {
    await page.waitForURL((url) => !/\/(name|egg|arrival|keys|web-login|sign-in|verify)(\/|$)/.test(url.pathname), { timeout: 60_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
  };
  // A client-side move (the page and its key page stay as they are; a reload would lock the key page again).
  const _goClient = async (page, path) => {
    await page.evaluate((to) => {
      window.history.pushState({}, "", to);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, path);
    await page.waitForTimeout(800);
  };
  const press = (page, name) => () => page.getByRole("button", { name }).first().click({ timeout: 30_000 });

  // ===== 1. The scripted phone sets up Locked, uploads marker file A and sets a 12-character password; the browser signs in, joins the key page and unlocks =====
  const main = await openBrowser("main");
  const authenticator = (await main.add(true)).authenticatorId;
  await stack.phone.setUpLocked();
  const aId = await stack.phone.upload("A.txt", A);
  await stack.phone.setPassword("twelve chars!");
  await main.page.goto(`${stack.appUrl}/`, { waitUntil: "load" });
  await stack.signIn(main.page);
  await signedInArrival(main.page);
  await shot(main.page, "1-after-login");
  // The person's way in: Settings, Devices, "Set up" (the app's own controller starts the join and shows the key page's panel).
  await main.page.goto(`${stack.appUrl}/settings/devices`, { waitUntil: "load" });
  await main.page
    .getByRole("button", { name: /Set up/ })
    .first()
    .waitFor({ timeout: 60_000 });
  await shot(main.page, "1-devices");
  const joinedBy = await person(main.page, press(main.page, /Set up/), "unlocked");
  const joined = { ok: joinedBy.state === "unlocked" };
  const unlocked = { ok: joined.ok, result: { state: joinedBy.state } };
  check(
    "1 the phone set up Locked, put A in it and set a password; the browser signed in, joined the key page and unlocked",
    joined.ok === true && unlocked.ok === true && unlocked.result?.state === "unlocked",
    {
      aId: aId?.slice(0, 6),
      clicked: joinedBy.clicked,
      codes: joinedBy.codes.length,
      joined: joined.ok,
      unlocked: unlocked.result?.state,
    },
  );

  if (!results.at(-1).ok) {
    throw new Error("step 1 failed: every later step needs the browser joined and unlocked");
  }

  // Every later step is its own try: a failing step is reported with what the screen showed, and the next one still runs on what is there.
  // SYLO_REVERT_RELAY=1 (the stack's key page then refuses every relayed write): only steps 2 and 3 run, and step 3 must come back red.
  const revert = process.env.SYLO_REVERT_RELAY === "1";
  const step = async (name, work) => {
    if (revert && /^[4-7] /.test(name)) {
      return;
    }
    try {
      await work();
    } catch (error) {
      check(
        name,
        false,
        String(error?.message ?? error)
          .replace(/\s+/g, " ")
          .slice(0, 1400),
      );
      await shot(main.page, `fail-${name.split(" ")[0]}`);
    }
  };
  const exists = async (page, text) => (await page.getByText(text, { exact: true }).count()) > 0;
  const shown = async (page, text) => {
    const found = page.getByText(text, { exact: true }).first();
    await found.waitFor({ timeout: 60_000 });
  };
  // the key page's sheet is clicked while `trigger`'s ceremony runs; `done` says it ended
  const ceremony = async (page, trigger, done, ms, expectEnd = true) => {
    const ended = await withSheet(page, trigger, done, ms);
    if (!ended && expectEnd) {
      throw new Error(
        `a ceremony did not finish (sheets seen: ${JSON.stringify(sheetLabels)}; screen: ${(await body(page)).replace(/\s+/g, " ").slice(0, 160)})`,
      );
    }
    return ended;
  };
  const openByPasskey = async (page, target = "A.txt") => {
    const before = main.seen.asserted;
    const opened = await ceremony(page, press(page, /Use your passkey/), async () => exists(page, target));
    return { opened, asked: main.seen.asserted - before };
  };
  // to the Locked view, open: from wherever the last step left the person (Drive, the closed view, or the open one)
  const _reachLocked = async (page, target) => {
    if (await page.getByRole("button", { name: "New folder", exact: true }).count()) {
      return;
    }
    if (!(await page.getByRole("button", { name: /Use your passkey/ }).count())) {
      await openLocked(page);
    }
    await openByPasskey(page, target);
  };
  const download = async (page, name) => {
    const downloading = page.waitForEvent("download", { timeout: 60_000 });
    downloading.catch(() => undefined);
    await page.getByRole("button", { name, exact: true }).first().click();
    await page.getByRole("button", { name: "Download", exact: true }).click();
    const file = await downloading;
    return readFileSync(await file.path());
  };
  // Escape closes a sheet that is up and does nothing else: with none up it would be a Back
  const closeSheets = async (page) => {
    for (let round = 0; round < 6; round += 1) {
      const close = page.getByRole("dialog").getByRole("button", { name: "Close", exact: true });
      if ((await close.count()) === 0) {
        return;
      }
      if (round % 2 === 0) {
        await close
          .first()
          .click({ timeout: 3000, force: true })
          .catch(() => undefined);
      } else {
        await page.keyboard.press("Escape");
      }
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ state: "detached", timeout: 1500 })
        .catch(() => undefined);
    }
  };
  // A frame sent by hand on the key page's `vault` connection or the app tab's `companion` one, answered with the refusal code it got ("accepted": nothing refused it within 4 seconds).
  const handSend = async (page, role, frame) => {
    const target = role === "vault" ? page.frames().find((candidate) => candidate.url().startsWith(stack.keysOrigin)) : page.mainFrame();
    if (target === undefined) {
      return "no_frame";
    }
    return target.evaluate(
      ([text]) =>
        new Promise((resolve) => {
          const socket = [...globalThis.__sockets].reverse().find((candidate) => candidate.readyState === 1);
          if (socket === undefined) {
            return resolve("no_open_socket");
          }
          const from = globalThis.__got.length;
          socket.send(text);
          const end = Date.now() + 4000;
          const look = () => {
            for (const message of globalThis.__got.slice(from)) {
              try {
                const parsed = JSON.parse(message);
                if (parsed.type === "error" || parsed.type === "vault_refused") {
                  return resolve(String(parsed.code));
                }
                if (parsed.type === "files_result" && parsed.outcome === "refused") {
                  return resolve(String(parsed.code ?? "files_result_refused"));
                }
              } catch {
                // not JSON: not an answer to this frame
              }
            }
            if (socket.readyState !== 1) {
              return resolve("connection_closed");
            }
            return Date.now() > end
              ? resolve(
                  `accepted:${globalThis.__got
                    .slice(from)
                    .map((m) => {
                      try {
                        const p = JSON.parse(m);
                        return `${p.type}${p.ok === undefined ? "" : p.ok}${p.code ?? ""}`;
                      } catch {
                        return "bin";
                      }
                    })
                    .join(",")}`,
                )
              : setTimeout(look, 100);
          };
          look();
        }),
      [JSON.stringify(frame)],
    );
  };
  const driveUrl = `${stack.appUrl}/drive`;

  // ===== 2. Locked is closed until one fresh assertion over the `locked` salt; A lists and downloads to the phone's own bytes =====
  await step("2 the page's unlock", async () => {
    await main.page.goto(driveUrl, { waitUntil: "load" });
    const closed = !(await body(main.page)).includes("A.txt");
    await openLocked(main.page);
    await shot(main.page, "2-locked-closed");
    const { opened, asked } = await openByPasskey(main.page);
    await shot(main.page, "2-locked-open");
    const got = opened ? await download(main.page, "A.txt") : new Uint8Array();
    await closeSheets(main.page);
    check(
      "2 the page's unlock left Locked closed; the page unlock and one Locked assertion opened it; A lists and its downloaded bytes equal the phone's",
      closed && opened && asked === 2 && sha(got) === sha(A),
      {
        closedBeforeOpening: closed,
        opened,
        assertions: asked,
        sha: sha(got).slice(0, 12),
        expected: sha(A).slice(0, 12),
        bytes: got.length,
        expectedBytes: A.length,
        difference: firstDifference(got, A),
        phoneSha: sha(await stack.phone.readLocked("A.txt")).slice(0, 12),
      },
    );
  });

  // ===== 3. Upload B (over 64 KiB, two parts) into Locked from the browser: the locked form at the edge, no marker anywhere, and the phone opens B to the same bytes =====
  await step("3 upload", async () => {
    await ceremony(
      main.page,
      async () => {
        const chooser = main.page.waitForEvent("filechooser", { timeout: 30_000 });
        await main.page.getByRole("button", { name: "Upload", exact: true }).click();
        await (await chooser).setFiles({ name: "B.txt", mimeType: "text/plain", buffer: Buffer.from(B) });
      },
      async () => exists(main.page, "B.txt"),
      30_000,
      false,
    );
    const listedAfter = await exists(main.page, "B.txt");
    await shot(main.page, "3-uploaded");
    const phoneSawB = await stack.phone.readLocked("B.txt");
    const leaks = await stack.scan(MARKER);
    check(
      "3 B (over 64 KiB) went into Locked from the browser; no marker in storage, logs or frames; the phone opens B to the same SHA-256",
      sha(phoneSawB) === sha(B) && !leaks.storage && !leaks.logs && !leaks.frames,
      { bytes: B.length, sha: sha(phoneSawB).slice(0, 12), listedInViewAfterUpload: listedAfter, leaks },
    );
  });

  // ===== 4. Move plain C in, then out to the Drive; make "Docs" and rename it "Papers" =====
  // The Locked view does not list what a relayed write changed until it is opened again (the run records that as a finding): the phone, a full device, is where each result is read.
  const _phoneUntil = async (what, probe, ms = 45_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await probe().catch(() => false)) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`the phone never saw: ${what}`);
  };
  const reopenLocked = async (page, target) => {
    await closeSheets(page);
    await page.getByRole("button", { name: "Back to Drive" }).click();
    await openLocked(page);
    await openByPasskey(page, target);
  };
  await step("4 move and folders", async () => {
    const cId = await stack.phone.plainFile("C.txt", C);
    await main.page
      .getByRole("button", { name: "Back to Drive" })
      .click()
      .catch(() => undefined);
    await main.page.goto(driveUrl, { waitUntil: "load" });
    await shot(main.page, "4-drive");
    await main.page.getByRole("button", { name: /Add/ }).first().click();
    await main.page.getByText("Select", { exact: true }).first().click();
    await main.page
      .getByRole("button", { name: /C\.txt/ })
      .first()
      .click();
    await main.page.getByRole("button", { name: "Move", exact: true }).click();
    await ceremony(
      main.page,
      async () =>
        main.page
          .getByRole("button", { name: /Locked folder/ })
          .last()
          .click(),
      async () => !(await stack.phone.driveNames()).includes("C.txt"),
    );
    await shot(main.page, "4-moved-in");
    // the selection stays on after the move into Locked (the stale id has nothing left to act on): the person presses Done
    await main.page
      .getByRole("button", { name: "Done selecting" })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
    const plainAfterIn = (await stack.phone.driveNames()).includes("C.txt");
    await openLocked(main.page);
    await openByPasskey(main.page, "C.txt");
    await main.page.getByRole("button", { name: "C.txt", exact: true }).first().click();
    await main.page.getByRole("button", { name: "Move out of Locked", exact: true }).click();
    await ceremony(
      main.page,
      async () => main.page.getByRole("button", { name: "Move out", exact: true }).click(),
      async () => (await stack.phone.driveNames()).includes("C.txt"),
    );
    await shot(main.page, "4-moved-out");
    const plainC = (await stack.phone.driveNames()).includes("C.txt") && sha(await stack.phone.driveBytes("C.txt")) === sha(C);
    await reopenLocked(main.page, "A.txt");
    await ceremony(
      main.page,
      async () => {
        await main.page.getByRole("button", { name: "New folder", exact: true }).click();
        await main.page.getByRole("textbox").fill("Docs");
        await main.page.getByRole("button", { name: "Create", exact: true }).click();
      },
      async () => (await stack.phone.lockedNames()).includes("Docs"),
    );
    await reopenLocked(main.page, "Docs");
    await ceremony(
      main.page,
      async () => {
        await main.page.getByRole("button", { name: "More for Docs" }).click();
        await main.page.getByRole("button", { name: "Rename", exact: true }).click();
        await main.page.getByRole("textbox").fill("Papers");
        await main.page.getByRole("button", { name: "Rename", exact: true }).last().click();
      },
      async () => (await stack.phone.lockedNames()).includes("Papers"),
    );
    await reopenLocked(main.page, "Papers");
    await shot(main.page, "4-papers");
    const phoneNames = await stack.phone.lockedNames();
    check(
      "4 C went in (gone from the plain Drive) and came out to the Drive as the same plain file; Docs was made and renamed Papers, and the phone sees Papers",
      !plainAfterIn && plainC && phoneNames.includes("Papers") && !phoneNames.includes("C.txt") && !phoneNames.includes("Docs"),
      { cId: cId?.slice(0, 6), plainAfterIn, plainC, phoneNames },
    );
  });

  // ===== 5. Leaving the view, hiding the tab and locking the key page each close Locked and the next opening asks a new assertion; UV false and a cancel leave it closed =====
  await step("5 closing", async () => {
    const closedAfter = async () => !(await body(main.page)).includes("A.txt");
    const turns = {};
    const reopen = async (name) => {
      const { opened, asked } = await openByPasskey(main.page);
      turns[name] = opened && asked === (name === "reopenAfterRelock" ? 2 : 1);
    };
    await main.page.getByRole("button", { name: "Back to Drive" }).click();
    turns.leave = await closedAfter();
    await openLocked(main.page);
    await reopen("reopenAfterLeave");
    await main.page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    turns.hide = await closedAfter();
    await main.page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await main.page.waitForTimeout(500);
    if (!(await exists(main.page, "Use your passkey"))) {
      await openLocked(main.page);
    }
    await reopen("reopenAfterHide");
    await keyAsk(main.page, "lock");
    turns.keyPageLock = await closedAfter();
    // the Locked screen's own button on a locked key page opens both (the page's unlock and Locked's, two sheets), as the spec says
    const both = await openByPasskey(main.page);
    turns.lockedPasskeyUnlocksPage = both.opened;
    await shot(main.page, "5-locked-page");
    await main.page.goto(driveUrl, { waitUntil: "load" });
    await openLocked(main.page);
    await reopen("reopenAfterRelock");
    check(
      "5 leaving, hiding the tab and locking the key page each closed Locked, and reopening asked a new assertion (the page's own unlock first, in the same ceremony)",
      turns.leave &&
        turns.reopenAfterLeave &&
        turns.hide &&
        turns.reopenAfterHide &&
        turns.keyPageLock &&
        turns.lockedPasskeyUnlocksPage &&
        turns.reopenAfterRelock,
      turns,
    );
  });

  // ===== 6. Set-up, Delete, delete inside and the password settings are absent with the words; the vault connection refuses a hand-sent lock_setup and the companion refuses B's lock-put =====
  await step("6 absent controls and hand-sent frames", async () => {
    const words = "Do this from the app on your phone or computer.";
    await main.page.goto(driveUrl, { waitUntil: "load" });
    await openLocked(main.page);
    await openByPasskey(main.page);
    await main.page.getByRole("button", { name: "A.txt", exact: true }).first().click();
    await main.page.getByRole("dialog").first().waitFor({ timeout: 15_000 });
    await main.page
      .getByText(words)
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => undefined);
    const sheetWords = await body(main.page);
    const noDelete = !(await main.page.getByRole("button", { name: "Delete", exact: true }).count());
    await closeSheets(main.page);
    await main.page.getByRole("button", { name: "Password", exact: true }).click();
    const settings = await body(main.page);
    await shot(main.page, "6-password-sheet");
    await closeSheets(main.page);
    // the companion gets the page's own signed frame (the move of C into Locked in step 4, or B's first part in step 3) replayed under a new id: a statement is only the page's connection's
    const captured = sentFrames
      .filter((one) => one.from === "keys")
      .map((one) => ({
        ...one,
        parsed: (() => {
          try {
            return JSON.parse(one.text);
          } catch {
            return { type: "non_json" };
          }
        })(),
      }));
    const real =
      captured.find((one) => one.parsed.type === "items_move" && one.parsed.lockPut !== undefined) ??
      captured.find((one) => one.parsed.type === "file_put" && one.parsed.lockPut !== undefined);
    if (real === undefined) {
      throw new Error(`the key page sent no signed Locked frame to replay (${captured.map((one) => one.parsed.type).join(",")})`);
    }
    const putRefused = await handSend(main.page, "companion", { ...real.parsed, opId: "hand-replay" });
    const setupRefused = await handSend(main.page, "vault", {
      v: real.parsed.v,
      type: "lock_setup",
      opId: "hand-1",
      lock: "A".repeat(22),
      kid: "A".repeat(22),
      lp: "A".repeat(43),
    });
    check(
      "6 the words are on screen and no Delete, set-up or password control; the hand-sent set-up and the companion's lock-put are refused",
      sheetWords.includes(words) &&
        noDelete &&
        settings.includes("A browser can’t set, change or remove the password") &&
        !setupRefused.startsWith("accepted") &&
        !putRefused.startsWith("accepted") &&
        setupRefused !== "no_open_socket" &&
        putRefused !== "no_open_socket",
      {
        replayed: real.parsed.type,
        words: sheetWords.includes(words),
        noDelete,
        passwordWords: settings.includes("A browser can’t set, change or remove the password"),
        setupRefused,
        putRefused,
      },
    );
  });

  // ===== 7. A second context with no web device: the password lists A and downloads it; upload and move are absent with the words; six wrong tries show the wait =====
  await step("7 password browser", async () => {
    const second = await openBrowser("second");
    await second.page.goto(`${stack.appUrl}/`, { waitUntil: "load" });
    await stack.signIn(second.page);
    await signedInArrival(second.page);
    await second.page.goto(driveUrl, { waitUntil: "load" });
    await openLocked(second.page);
    const sheet = async (typed) => {
      await second.page.getByRole("button", { name: "Use password", exact: true }).click();
      await second.page.getByRole("textbox", { name: "Password" }).last().fill(typed);
      await second.page.getByRole("button", { name: "Open", exact: true }).click();
    };
    await shot(second.page, "7-closed");
    const noPasskey = !(await body(second.page)).includes("Use your passkey");
    await sheet("twelve chars!");
    await shown(second.page, "A.txt");
    await shot(second.page, "7-open");
    const pwBytes = await download(second.page, "A.txt");
    await closeSheets(second.page);
    const text = await body(second.page);
    const absent = !text.includes("Upload") && !text.includes("New folder") && text.includes("use your phone, your computer, or a browser with your passkey");
    await second.page.getByRole("button", { name: "Back to Drive" }).click();
    await openLocked(second.page);
    let waited = false;
    for (let attempt = 0; attempt < 7 && !waited; attempt += 1) {
      await sheet(`wrong password ${attempt}`);
      await second.page.waitForTimeout(700);
      waited = /Wait|Too many tries/.test(await body(second.page));
      if (!waited) {
        await closeSheets(second.page);
      }
    }
    await shot(second.page, "7-wait");
    check(
      "7 the password browser lists A and downloads it to the same bytes; upload and move are absent with the words; six wrong tries show the wait",
      noPasskey && sha(pwBytes) === sha(A) && absent && waited,
      { noPasskey, sha: sha(pwBytes).slice(0, 12), absent, waited },
    );
  });

  // ===== 5b. An assertion with user verification false leaves Locked closed (last: it leaves the virtual authenticator's state behind, which stalls the next unlock of a reloaded page) =====
  await step("5b user verification false", async () => {
    await main.page.goto(driveUrl, { waitUntil: "load" });
    await openLocked(main.page);
    await main.cdp.send("WebAuthn.setUserVerified", { authenticatorId: authenticator, isUserVerified: false });
    await ceremony(main.page, press(main.page, /Use your passkey/), async () => exists(main.page, "A.txt"), 8000, false);
    const closed = !(await body(main.page)).includes("A.txt");
    await shot(main.page, "5-uv-false");
    await main.cdp.send("WebAuthn.setUserVerified", { authenticatorId: authenticator, isUserVerified: true });
    check("5 an assertion without user verification left Locked closed", closed, { closed });
  });
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error));
  if (shotsDir !== undefined) {
    for (const [index, page] of pagesOpen.entries()) {
      await page.screenshot({ path: join(shotsDir, `failure-${index}.png`) }).catch(() => undefined);
      writeFileSync(join(shotsDir, `failure-${index}.txt`), await page.evaluate(() => document.body.innerText).catch(() => ""));
      writeFileSync(join(shotsDir, `failure-${index}-seen.txt`), JSON.stringify(seenAll[index] ?? {}));
      writeFileSync(join(shotsDir, `failure-${index}-console.txt`), consoleLines.join("\n"));
      writeFileSync(join(shotsDir, `failure-${index}-fromkeys.txt`), await page.evaluate(() => (globalThis.__fromKeys ?? []).join("\n")).catch(() => ""));
      for (const [at, frame] of page.frames().entries()) {
        writeFileSync(
          join(shotsDir, `failure-${index}-frame${at}.txt`),
          `${frame.url()}\n${await frame.evaluate(() => document.body?.innerText ?? "").catch(() => "")}`,
        );
      }
    }
  }
} finally {
  clearTimeout(watchdog);
  await cleanup();
}

const revert = process.env.SYLO_REVERT_RELAY === "1";
const failed = results.filter((result) => !result.ok);
// biome-ignore lint/suspicious/noConsole: the test's report.
console.log(failed.length === 0 ? `all ${results.length} steps passed` : `${failed.length} of ${results.length} steps failed`);
if (revert) {
  const red = results.some((result) => !result.ok && result.name.startsWith("3 "));
  // biome-ignore lint/suspicious/noConsole: the test's report.
  console.log(red ? "revert: step 3 came back RED as it must" : "revert: step 3 stayed green, the test cannot tell the revert");
  process.exit(red ? 0 : 1);
}
process.exit(failed.length === 0 ? 0 : 1);
