// A device's login filled into sign-in pages that move on while the person answers on their phone (the browser-box spec, rules 79 and 80),
// against a real Chrome: the offer is made as a task's refused call makes it, the page goes on (it draws its form again, changes its address
// within the document, goes on to its password step, or to another page of the same origin), and the fill then finds its field again and
// signs in. A page that went to another site, that is no sign-in any more, or that is a sign-up form gets nothing. A field that already holds
// what the task typed is emptied first, in a Mac's Chrome too. It runs only when asked, with SYLO_CHROME the path of a Chrome for Testing (or
// Chromium) binary: it starts one headless Chrome of its own with a profile in a temporary directory, and serves the pages over TLS with a
// certificate of its own that only that Chrome takes. The login is made up.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: a port of its own when another run holds the default.
const PORT = Number(process.env.SYLO_LOGIN_STEPS_PORT ?? 20611);
const ORIGIN = `https://login.example.com:${PORT}`;
const LOGIN = { username: "ana@example.com", password: "Made-up-Pa55word" };
const TYPED_FIRST = "typed-first@example.com";
const CODE_VALUE = "482913";

const OTHER = `https://other.example.net:${PORT}`;
// Every field a page's input reaches is reported to the server, so a credential that lands in any field of any origin shows in its log.
const LOG: string[] = [];
const LOGGER =
  // biome-ignore lint/security/noSecrets: a page's own script, no secret.
  "document.addEventListener('input', (e) => { const t = e.composedPath()[0]; fetch('/log?id=' + (t.id || '?') + '&v=' + encodeURIComponent(t.value ?? '')); }, true);";
const SIGNED = "function signed(u, p) { document.body.innerHTML = '<h1>Signed in as ' + u + ' with a password of ' + p.length + ' characters</h1>'; }";
const form = (fields: string): string =>
  `<form onsubmit="event.preventDefault();signed(document.getElementById('u')?.value ?? sessionStorage.u, document.getElementById('p').value)">${fields}<button>Sign in</button></form>`;
const BOTH =
  "<label>Email <input id=u name=username autocomplete=username></label><label>Password <input id=p name=password type=password autocomplete=current-password></label>";
const STEP_EMAIL = "<label>Email <input id=u name=username autocomplete=username></label>";
const PASSWORD_STEP = "<p>Welcome back</p><label>Password <input id=p name=password type=password autocomplete=current-password></label>";
const TO_PASSWORD_STEP = `() => { sessionStorage.u = document.getElementById('u').value; document.getElementById('app').innerHTML = ${JSON.stringify(form(PASSWORD_STEP))}; }`;
const page = (body: string, goOn: string): string =>
  `<!doctype html><meta charset=utf-8><title>Sign in</title><body>${body}<script>${LOGGER}${SIGNED}window.goOn = ${goOn};</script></body>`;
const shell = (title: string, body: string): string =>
  `<!doctype html><meta charset=utf-8><title>${title}</title><body>${body}<script>${LOGGER}window.goOn = () => {};</script></body>`;
const CODE = "<label>One-time code <input id=c autocomplete=one-time-code inputmode=numeric></label>";
const CODE_2 = "<label>Backup code <input id=c2 autocomplete=one-time-code inputmode=numeric></label>";
const GROUP = (count: number): string =>
  `<form><label>Verification code <input id=d1 autocomplete=one-time-code inputmode=numeric maxlength=1></label>${Array.from({ length: count - 1 }, (_, k) => `<input id=d${k + 2} maxlength=1 aria-label="Digit ${k + 2}">`).join("")}</form>`;
// A page's script that does `body` as the field takes its text.
const onInput = (id: string, body: string): string => `() => { document.getElementById('${id}').addEventListener('input', () => { ${body} }); }`;
const swap = (html: string): string => `() => { document.getElementById('app').innerHTML = ${JSON.stringify(html)}; }`;

// Each page's `goOn` is what it does while the person answers on their phone.
const PAGES: Record<string, string> = {
  "/plain": page(form(BOTH), "() => {}"),
  "/rerender": page(
    `<div id=app>${form(BOTH)}</div>`,
    `() => { const u = document.getElementById('u').value; document.getElementById('app').innerHTML = ${JSON.stringify(form(BOTH))}; document.getElementById('u').value = u; }`,
  ),
  "/route": page(
    form(BOTH),
    // biome-ignore lint/security/noSecrets: a page's own script, no secret.
    "() => { history.pushState(null, '', '/route/password'); document.addEventListener('input', (e) => { if (e.target.id === 'u') history.replaceState(null, '', '/route/password?email=1'); }); }",
  ),
  "/two-step": page(`<div id=app>${form(BOTH)}</div>`, TO_PASSWORD_STEP),
  // biome-ignore lint/security/noSecrets: a page's own script, no secret.
  "/redirect": page(form(BOTH), "() => location.replace('/redirect/signin?next=1')"),
  "/redirect/signin": page(form(BOTH), "() => {}"),
  "/elsewhere": page(form(BOTH), `() => location.replace('https://other.example.net:${PORT}/signin')`),
  "/signin": page(form(BOTH), "() => {}"),
  "/not-login": page(`<div id=app>${form(BOTH)}</div>`, swap("<label>Search <input id=q></label>")),
  // Pages that swap in a sign-up form of one new password, or a password field a person cannot see: invisible, a pixel or two wide, or clipped away.
  "/sign-up-one": page(
    `<div id=app>${form(BOTH)}</div>`,
    swap(form("<label>Email <input id=u autocomplete=email></label><label>Create a password <input id=p type=password autocomplete=new-password></label>")),
  ),
  "/invisible": page(
    `<div id=app>${form(BOTH)}</div>`,
    swap(
      form(
        "<label>Email <input id=u autocomplete=username></label><label>Password <input id=p type=password autocomplete=current-password style='opacity:0'></label>",
      ),
    ),
  ),
  "/tiny": page(
    `<div id=app>${form(BOTH)}</div>`,
    swap(
      form(
        "<label>Email <input id=u autocomplete=username></label><label>Password <input id=p type=password autocomplete=current-password style='width:2px;height:2px;padding:0;border:0'></label>",
      ),
    ),
  ),
  "/clipped": page(
    `<div id=app>${form(BOTH)}</div>`,
    swap(
      form(
        "<label>Email <input id=u autocomplete=username></label><label>Password <input id=p type=password autocomplete=current-password style='position:absolute;clip:rect(0 0 0 0)'></label>",
      ),
    ),
  ),
  // The password's focus moves the focus off it and the tab on to another site, whose renderer numbers its nodes from the start again: the
  // node the box named is then another node, of a page that has a password field at nearly every number.
  "/nav-on-focus": page(
    `${form(BOTH)}<p><label>Notes <input id=decoy></label></p>`,
    `() => { document.getElementById('p').addEventListener('focus', () => { document.getElementById('decoy').focus(); location.replace('${OTHER}/trap'); }); }`,
  ),
  "other.example.net/trap": page(Array.from({ length: 400 }, (_, k) => `<input id=i${k}${k === 0 ? " autofocus" : ""} type=password>`).join(""), "() => {}"),
  // A sign-in step of an email alone (rule 78), and the pages it must not be taken for: one that also holds a password field, a sign-up form, a
  // search box, and a step that grows its password field while the person answers.
  "/step": page(form(STEP_EMAIL), "() => {}"),
  "/step-grows": page(`<div id=app>${form(STEP_EMAIL)}</div>`, swap(form(BOTH))),
  "/step-with-password": page(form(BOTH), "() => {}"),
  // Zapier's email-first form, as measured: the email field, and beside it a password field for a password manager to fill, which a person cannot
  // use (`tabindex=-1`, 0 high inside an `aria-hidden` and `inert` box of no height that clips). It is no field of the step.
  "/zapier": page(
    form(
      "<label>Email* <input id=u name=email type=email autocomplete=email></label><div aria-hidden=\"true\" inert style='position:relative;height:0;overflow:hidden'><div style='position:absolute'><input id=p name=password type=password autocomplete=current-password tabindex=-1></div></div>",
    ),
    "() => {}",
  ),
  // An email field beside a password field nobody can see (a page hides it by opacity): the step's own rule says it is no field, so the step is the
  // email's alone and never the form's password a fill types into.
  "/hidden-shown": page(
    form(
      "<label>Email <input id=u name=email autocomplete=username></label><label>Password <input id=p name=password type=password autocomplete=current-password style='opacity:0'></label>",
    ),
    "() => {}",
  ),
  // A login the page fades out under the fill: the offered password field is see-through by the time the person's device has answered.
  // biome-ignore lint/security/noSecrets: a page's own script, no secret.
  "/fade-after": page(form(BOTH), "() => { document.getElementById('p').style.opacity = '0'; }"),
  // Elements that take a role of a textbox and are no input: a `contenteditable` that says it is a password, and one that says it is a code. Neither is a
  // field the box fills (the page would show what was typed, and a failed fill could not empty it).
  "/ce-password": page(
    form(
      "<label>Email <input id=u name=email autocomplete=username></label><div id=ce contenteditable role=textbox aria-label=Password type=password autocomplete=current-password></div>",
    ),
    "() => {}",
  ),
  "/ce-code": page('<div id=ce contenteditable role=textbox aria-label="Verification code" autocomplete=one-time-code inputmode=numeric></div>', "() => {}"),
  // A page that hides the password field as it takes the text, in its `beforeinput`: a fill that went in as nothing a person could see is no success.
  "/hide-on-beforeinput": page(
    form(BOTH),
    // biome-ignore lint/security/noSecrets: a page's own script, no secret.
    "() => { const p = document.getElementById('p'); p.addEventListener('beforeinput', (e) => { if (e.inputType === 'insertText') p.style.opacity = '0'; }); }",
  ),
  // The same, in the page's `input` handler (the text is in when it hides the field): a password that is no longer one a person can use stops the fill.
  // biome-ignore lint/security/noSecrets: a page's own path and script, no secret.
  "/hide-on-input": page(form(BOTH), onInput("p", "document.getElementById('p').style.opacity = '0';")),
  // A text area before a password is no username: the offer names none.
  "/textarea-before-password": page(
    form(
      "<label>Notes <textarea id=t autocomplete=username></textarea></label><label>Password <input id=p name=password type=password autocomplete=current-password></label>",
    ),
    "() => {}",
  ),
  // A login in a frame, shown and not: the frame element is see-through, tiny, or `aria-hidden`, so a person cannot use the fields in it, whatever
  // the fields themselves are like in their own document. The frame is of the page's own origin or of another site.
  "/frame-form": page(form(BOTH), "() => {}"),
  "other.example.net/frame-form": page(form(BOTH), "() => {}"),
  ...Object.fromEntries(
    (
      [
        ["/frame-shown", `${ORIGIN}/frame-form`, "width:420px;height:240px;border:0"],
        ["/frame-shown-cross", `${OTHER}/frame-form`, "width:420px;height:240px;border:0"],
        ["/frame-faded", `${ORIGIN}/frame-form`, "width:420px;height:240px;border:0;opacity:0"],
        ["/frame-faded-cross", `${OTHER}/frame-form`, "width:420px;height:240px;border:0;opacity:0"],
        ["/frame-tiny", `${ORIGIN}/frame-form`, "width:3px;height:3px;border:0"],
        ["/frame-hidden-by-parent", `${OTHER}/frame-form`, "width:420px;height:240px;border:0"],
      ] as const
    ).map(([path, src, style]) => [
      path,
      page(
        path === "/frame-hidden-by-parent"
          ? `<div aria-hidden="true"><iframe src="${src}" style="${style}"></iframe></div>`
          : `<iframe src="${src}" style="${style}"></iframe>`,
        "() => {}",
      ),
    ]),
  ),
  // An email field beside a password and its confirmation, both shown: no sign-in step, so no mark and no offer.
  "/two-passwords": page(
    form(
      "<label>Email <input id=u name=email autocomplete=username></label><label>Password <input id=p name=password type=password autocomplete=current-password></label><label>Confirm <input id=p2 name=confirm type=password autocomplete=current-password></label>",
    ),
    "() => {}",
  ),
  // The email and the password in two forms of one page: the email's form shows no password field, so it is a step of its own.
  "/step-other-form": page(
    `${form(STEP_EMAIL)}<form onsubmit="event.preventDefault()"><label>Password <input id=p name=password type=password autocomplete=current-password></label></form>`,
    "() => {}",
  ),
  // Evernote's identifier step: one text field named only by its placeholder, a Continue that enables on input, an invisible cross-origin frame,
  // and a page that moves the focus once the field holds text (three ways: to the button, to the frame, off the field).
  ...Object.fromEntries(
    (
      [
        ["/evernote", "go.focus()"],
        // biome-ignore lint/security/noSecrets: a page's own script, no secret.
        ["/evernote-frame", "document.querySelector('iframe').focus()"],
        ["/evernote-blur", "email.blur()"],
      ] as const
    ).map(([path, move]) => [
      path,
      `<!doctype html><meta charset=utf-8><title>Sign in</title><body><input type=text id=email placeholder="Email address or Username" autofocus><button id=go disabled>Continue</button><iframe src="${OTHER}/frame" title="hCaptcha" style="position:absolute;width:1px;height:1px;opacity:0;border:0"></iframe><script>${LOGGER}const email = document.getElementById('email'); const go = document.getElementById('go'); email.addEventListener('input', () => { go.disabled = email.value === ''; ${move}; }); window.goOn = () => {};</script></body>`,
    ]),
  ),
  // Evernote's markup again with something else that takes the focus from the field when the box focuses it (a password manager's in-page menu lives in
  // a closed shadow root or a frame): on every focus, or the first only, and a menu that only draws. `goOn` blurs the field, so the box's focus fires an event.
  ...Object.fromEntries(
    (
      [
        ["/held-control", ""],
        // biome-ignore lint/security/noSecrets: a page's own script, no secret.
        ["/held-frame", "email.addEventListener('focus', () => setTimeout(() => document.querySelector('iframe').focus(), 0));"],
        // biome-ignore lint/security/noSecrets: a page's own script, no secret.
        ["/held-shadow", "email.addEventListener('focus', () => setTimeout(() => item.focus(), 0));"],
        // biome-ignore lint/security/noSecrets: a page's own script, no secret.
        ["/held-page", "go.disabled = false; email.addEventListener('focus', () => setTimeout(() => go.focus(), 0));"],
        // biome-ignore lint/security/noSecrets: a page's own script, no secret.
        ["/held-none", "email.addEventListener('focus', () => setTimeout(() => email.blur(), 0));"],
        // biome-ignore lint/security/noSecrets: a page's own script, no secret.
        ["/held-once", "let taken = false; email.addEventListener('focus', () => { if (!taken) { taken = true; setTimeout(() => item.focus(), 0); } });"],
        // biome-ignore lint/security/noSecrets: a page's own script, no secret.
        ["/held-menu", "email.addEventListener('focus', () => { root.innerHTML += '<div>menu</div>'; });"],
      ] as const
    ).map(([path, script]) => [
      path,
      `<!doctype html><meta charset=utf-8><title>Sign in</title><body><input type=text id=email placeholder="Email address or Username" autofocus><button id=go disabled>Continue</button><iframe src="${OTHER}/frame" title="hCaptcha" style="position:absolute;width:1px;height:1px;opacity:0;border:0"></iframe><div id=host></div><script>${LOGGER}const email = document.getElementById('email'); const go = document.getElementById('go'); const root = document.getElementById('host').attachShadow({ mode: 'closed' }); root.innerHTML = '<button id=item>Fill</button>'; const item = root.getElementById('item'); ${script} window.goOn = () => email.blur();</script></body>`,
    ]),
  ),
  "other.example.net/frame": "<!doctype html><title>frame</title><body>captcha</body>",
  // Factor's passwordless step: one email field and "Get link".
  "/passwordless": page(
    `<form onsubmit="event.preventDefault()"><label>Email <input id=u name=username autocomplete=username></label><button type=submit>Get link</button></form>`,
    "() => {}",
  ),
  // Best Buy's: one email field that also takes a passkey, labelled by its phone-or-email label.
  "/bestbuy": page(
    `<form onsubmit="event.preventDefault()"><label>Phone number or email address <input id=fld-e name=fld-e type=email autocomplete="username webauthn"></label><button type=submit>Continue</button></form>`,
    "() => {}",
  ),
  // Pages at a site that is no sign-in's (`other.example.net`, no sign-in path), whose lone email field counts as a sign-in's only where the page says so
  // (rule 78, the sign-in cue): an invite dialog of a console (case 32's markup), a sign-in modal over a landing page, and an identifier page that says
  // nothing in words but keeps a password field nobody can see (Google's and Zapier's).
  "other.example.net/people": shell(
    "People",
    // biome-ignore lint/security/noSecrets: a page's own markup, no secret.
    '<nav>Ana <a href="#">Sign out</a></nav><h1>People</h1><div role=dialog aria-modal=true aria-label="Invite user"><input type=text aria-label="Email"><button>Send invite</button><button>Close</button></div>',
  ),
  "other.example.net/": shell(
    "Ask anything",
    '<h1>Ask anything</h1><div role=dialog aria-modal=true aria-label="Sign in or create an account"><p>Sign in or create an account</p><button>Continue with Google</button><button>Continue with Apple</button><label>Email <input type=text id=u name=q2 aria-label="Email"></label><button>Continue with email</button></div>',
  ),
  "other.example.net/identifier": shell(
    "Account",
    '<form><label>Email <input id=u type=email name=identifier></label><input type=password name=hidden tabindex=-1 aria-hidden=true style="opacity:0;position:absolute"><button type=button>Next</button></form>',
  ),
  // The same site's pages whose sign-in words sit where a page's text does not give them: in a shadow root (open or closed) holding the field, in an open one
  // beside it, and on a submit button's value or a button's aria-label (rule 78, the sign-in cue).
  "other.example.net/open-widget": shell(
    "Dashboard",
    // biome-ignore lint/security/noSecrets: a page's own markup, no secret.
    '<h1>Dashboard</h1><div id=host></div><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = \'<p>Sign in</p><input type=text aria-label="Email"><button>Go</button>\';</script>',
  ),
  "other.example.net/closed-widget": shell(
    "Dashboard",
    // biome-ignore lint/security/noSecrets: a page's own markup, no secret.
    '<h1>Dashboard</h1><div id=host></div><script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = \'<p>Welcome</p><input type=text aria-label="Email"><button>Go</button>\';</script>',
  ),
  "other.example.net/shadow-words": shell(
    "Dashboard",
    // biome-ignore lint/security/noSecrets: a page's own markup, no secret.
    '<h1>Dashboard</h1><div id=host></div><label>Email <input type=text aria-label="Email"></label><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<h2>Log in to continue</h2>";</script>',
  ),
  "other.example.net/button-value": shell(
    "Dashboard",
    '<h1>Dashboard</h1><label>Email <input type=text aria-label="Email"></label><input type=submit value="Log in">',
  ),
  "other.example.net/button-label": shell(
    "Dashboard",
    '<h1>Dashboard</h1><label>Email <input type=text aria-label="Email"></label><button aria-label="Iniciar sesión"><svg width=8 height=8></svg></button>',
  ),
  // A scope whose text just fits the limit the box reads (`CUE_TEXT_LIMIT`, 20000 characters with its title and the space between) says nothing and is no cue; one character
  // more is a scope too long to read, which has the cue (rule 78).
  "other.example.net/limit-fit": shell("x", `<p>${"a".repeat(19998)}</p><input type=text aria-label="Email">`),
  // The same fit with an open shadow root after it, which is left unread: a scope with parts never looked at has the cue.
  "other.example.net/limit-fit-shadow": shell(
    "x",
    `<p>${"a".repeat(19998)}</p><input type=text aria-label="Email"><div id=host></div><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<p>Welcome</p>";</script>`,
  ),
  "other.example.net/limit-over": shell("x", `<p>${"a".repeat(19999)}</p><input type=text aria-label="Email">`),
  "/step-sign-up": page(
    form(
      "<label>Email <input id=u name=email autocomplete=username></label><label>Choose a password <input id=n type=password autocomplete=new-password></label>",
    ),
    "() => {}",
  ),
  "/step-search": page(form("<label>Email <input id=u name=q type=search autocomplete=off></label>"), "() => {}"),
  "/step-no-words": page(form("<label>Nickname <input id=u name=nick></label>"), "() => {}"),
  "/step-elsewhere": page(form(STEP_EMAIL), `() => location.replace('https://other.example.net:${PORT}/signin')`),
  // A code page that moves on while the person answers (rule 80, step 1): it reloads, draws its form again, or goes on to a page with two code
  // fields, with a group of another size, or on another site.
  "/code-reload": page(CODE, "() => location.reload()"),
  "/code-rerender": page(`<div id=app>${CODE}</div>`, swap(CODE)),
  "/code-two-swapped": page(`<div id=app>${CODE}</div>`, swap(CODE + CODE_2)),
  "/code-two-reload": page(CODE, "() => location.replace('/code-two')"),
  "/code-two": page(CODE + CODE_2, "() => {}"),
  "/code-elsewhere": page(CODE, `() => location.replace('${OTHER}/code')`),
  "other.example.net/code": page(CODE, "() => {}"),
  "/group-reload": page(GROUP(6), "() => location.reload()"),
  // A code page that hides or swaps its field as the code goes in: on the last value that is the page going on, on an earlier one the fill stops.
  // biome-ignore lint/security/noSecrets: a page's own path and script, no secret.
  "/code-hide-on-last": page(`<div id=app>${GROUP(6)}</div>`, onInput("d6", "document.getElementById('app').style.display = 'none';")),
  // biome-ignore lint/security/noSecrets: a page's own path and script, no secret.
  "/code-swap-on-last": page(`<div id=app>${GROUP(6)}</div>`, onInput("d6", "document.getElementById('app').innerHTML = '<p>Checking</p>';")),
  // biome-ignore lint/security/noSecrets: a page's own path and script, no secret.
  "/code-single-hide": page(`<div id=app>${CODE}</div>`, onInput("c", "document.getElementById('app').style.display = 'none';")),
  // biome-ignore lint/security/noSecrets: a page's own path and script, no secret.
  "/code-hide-on-third": page(`<div id=app>${GROUP(6)}</div>`, onInput("d3", "document.getElementById('app').style.display = 'none';")),
  // A code page that moves the focus to its own button as the last digit goes in: the page going on, not a lost focus.
  // biome-ignore lint/security/noSecrets: a page's own path and script, no secret.
  "/code-single-moves-on": page(`<div id=app>${CODE}<button id=go type=button>Continue</button></div>`, onInput("c", "document.getElementById('go').focus();")),
  // biome-ignore lint/security/noSecrets: a page's own path and script, no secret.
  "/code-group-last-moves-on": page(`${GROUP(6)}<button id=go type=button>Continue</button>`, onInput("d6", "document.getElementById('go').focus();")),
  // A group with one member hidden is no group a person can type into: no offer on the field that is shown.
  "/group-one-hidden": page(
    `<form><label>Verification code <input id=d1 autocomplete=one-time-code inputmode=numeric maxlength=1></label><input id=d2 maxlength=1 aria-label="Digit 2" style="opacity:0"><input id=d3 maxlength=1 aria-label="Digit 3"></form>`,
    "() => {}",
  ),
  // Typed one-time codes (change `typed-one-time-code`): a password and a code field, a split group, and a page that moves the focus into its password as the code's first digit goes in.
  "/typed-code": page(`<label>Password <input id=p name=password type=password></label>${CODE}`, "() => {}"),
  "/typed-group": page(GROUP(6), "() => {}"),
  "/typed-moves-to-password": page(
    `<label>Password <input id=p name=password type=password></label>${CODE}<script>document.getElementById('c').addEventListener('input', () => document.getElementById('p').focus());</script>`,
    "() => {}",
  ),
  "/group-four": page(GROUP(6), "() => location.replace('/group-four-page')"),
  "/group-four-page": page(GROUP(4), "() => {}"),
  "/sign-up": page(
    `<div id=app>${form(BOTH)}</div>`,
    swap(
      "<form><label>Email <input id=u autocomplete=username></label><label>New password <input id=p type=password autocomplete=new-password></label><label>Again <input id=p2 type=password autocomplete=new-password></label></form>",
    ),
  ),
};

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

/** One sign-in as a task and a person's phone make it: what the fill answered, and what the page says it signed in with. */
async function signIn(
  path: string,
  login: { readonly username: string; readonly password: string } = LOGIN,
): Promise<{ readonly fill: string; readonly signed: string }> {
  LOG.length = 0;
  await driver.act(call("open", { url: `${ORIGIN}${path}` }));
  let seen = await look();
  await driver.act(call("type", { ref: refOf(seen, /textbox "Email"/), role: "textbox", name: "Email", text: TYPED_FIRST }));
  seen = await look();
  const password = refOf(seen, /password "Password"/);
  await driver.act(call("click", { ref: password, role: "password", name: "Password" }));
  const refused = await driver.act(call("type", { ref: password, role: "password", name: "Password", text: "x" })).then(() => "done", said);
  expect(refused).toBe("refused:secret_field");
  const place = await driver.fillPlace(call("fill_offer", { ref: password, role: "password", name: "Password" }));
  // The person answers on their phone while the page goes on.
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
  const target = targetInfos.find((each) => each.type === "page" && each.url.startsWith(ORIGIN));
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target?.targetId, flatten: true })) as { sessionId: string };
  await cdp.send("Runtime.evaluate", { expression: "window.goOn()" }, { sessionId });
  await new Promise((resolve) => setTimeout(resolve, 2000));
  // The runtime's fill: the place as it is now, the seal opened against its origins (the offer's, or it would refuse), then the typing.
  const now = await driver.fillPlaceNow(place);
  let fill: string;
  if (now === undefined) {
    fill = "refused:not_found";
  } else if (now.frames.frame.origin !== place.origin || now.frames.top.origin !== place.top) {
    fill = "refused:bad_seal";
  } else {
    fill = await driver.fillIn(now.place, now.frames, { kind: "login", ...login }, call("fill")).then((count) => `filled ${count}`, said);
  }
  seen = await look();
  const go = refOf(seen, /button "Sign in"/);
  if (go !== "") {
    await driver.act(call("click", { ref: go, role: "button", name: "Sign in" })).catch(() => undefined);
    seen = await look();
  }
  return { fill, signed: seen.match(/Signed in as (.*?) with a password of \d+ characters/)?.[0] ?? "not signed in" };
}

/** One username step as a task and a person's phone make it: the offer on the email field, then the runtime's fill with the login's values. */
async function stepFill(
  path: string,
  login: { readonly username?: string; readonly password?: string } = LOGIN,
  offered: { place?: { readonly kind: string; readonly username?: unknown; readonly identifier?: boolean } } = {},
  extra: Record<string, unknown> = {},
  base: string = ORIGIN,
): Promise<{ readonly offer: string; readonly fill: string }> {
  LOG.length = 0;
  await driver.act(call("open", { url: `${base}${path}` }));
  const seen = await look();
  const named = /(textbox|searchbox) "(Email\*?|Nickname|Email address or Username|Phone number or email address)"/;
  const email = refOf(seen, named);
  const kind = seen.match(named);
  const place = await driver
    .fillPlace(call("fill_offer", { ref: email, role: kind?.[1] ?? "textbox", name: kind?.[2] ?? "Email", ...extra }))
    .catch((error: unknown) => said(error));
  if (typeof place === "string") {
    return { offer: place, fill: "none" };
  }
  offered.place = place;
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
  const target = targetInfos.find((each) => each.type === "page" && each.url.startsWith(base));
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target?.targetId, flatten: true })) as { sessionId: string };
  await cdp.send("Runtime.evaluate", { expression: "window.goOn()" }, { sessionId });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const now = await driver.fillPlaceNow(place);
  let fill: string;
  if (now === undefined) {
    fill = "refused:not_found";
  } else if (now.frames.frame.origin !== place.origin || now.frames.top.origin !== place.top) {
    fill = "refused:bad_seal";
  } else {
    fill = await driver.fillIn(now.place, now.frames, { kind: "login", ...login }, call("fill")).then((count) => `filled ${count}`, said);
  }
  // The page reports each input to the server by a request of its own: let the last one arrive before the log is read.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { offer: "offered", fill };
}

/** One code page as a task and a person's phone make it: the offer, the page moving on once (or `again`, twice), then the runtime's fill. */
async function codeFill(path: string, name: string, again = false): Promise<string> {
  LOG.length = 0;
  await driver.act(call("open", { url: `${ORIGIN}${path}` }));
  const place = await driver.fillPlace(call("fill_offer", { ref: refOf(await look(), new RegExp(`textbox "${name}"`)), role: "textbox", name }));
  expect(place.kind).toBe("code");
  const goOn = async (): Promise<void> => {
    const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
    const target = targetInfos.find((each) => each.type === "page" && each.url.startsWith(ORIGIN));
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target?.targetId, flatten: true })) as { sessionId: string };
    await cdp.send("Runtime.evaluate", { expression: "window.goOn()" }, { sessionId });
    await new Promise((resolve) => setTimeout(resolve, 1500));
  };
  await goOn();
  const now = await driver.fillPlaceNow(place);
  if (now === undefined) {
    return "refused:not_found";
  }
  if (now.frames.frame.origin !== place.origin || now.frames.top.origin !== place.top) {
    return "refused:bad_seal";
  }
  if (again) {
    await goOn();
  }
  const filled = await driver.fillIn(now.place, now.frames, { kind: "code", code: CODE_VALUE }, call("fill")).then((count) => `filled ${count}`, said);
  await new Promise((resolve) => setTimeout(resolve, 300));
  return filled;
}
const typedInto = (): string[] => LOG.filter((line) => line.includes("login.example.com")).map((line) => line.split(" ").slice(1).join(" "));

// Where the saved login's values landed, by the pages' own report of every field they took input in: only the login page's own two fields may hold them.
const landed = (): string[] => LOG.filter((line) => line.includes(LOGIN.password) || line.includes(LOGIN.username));
// The box wipes the username a fill typed from every look, as `your account` (rule 81): the page's "Signed in as <username>" reads without it.
const as = (username: string, password: string): string =>
  `Signed in as ${username === LOGIN.username ? "your account" : username} with a password of ${password.length} characters`;

/** What the field with this id holds now, read from the page itself. */
const heldIn = async (id: string): Promise<string> => {
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
  const target = targetInfos.find((each) => each.type === "page" && each.url.startsWith(ORIGIN));
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target?.targetId, flatten: true })) as { sessionId: string };
  const expression = `document.getElementById(${JSON.stringify(id)}).value`;
  const { result } = (await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, { sessionId })) as {
    result: { value: string };
  };
  return result.value;
};

describe.skipIf(CHROME === undefined)("a device's login filled into a sign-in page that moves on while the person answers", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "login-steps-"));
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
        "subjectAltName=DNS:*.example.com,DNS:*.example.net",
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
        LOG.push(`${url.hostname} ${url.searchParams.get("id")} ${url.searchParams.get("v")}`);
        response.writeHead(204).end();
        return;
      }
      const body = PAGES[`${url.hostname}${url.pathname}`] ?? PAGES[url.pathname];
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
        "--host-resolver-rules=MAP *.example.com 127.0.0.1, MAP *.example.net 127.0.0.1",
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

  it("empties what the task typed in the username field before the login goes in, in every platform's Chrome", async () => {
    expect(await signIn("/plain")).toEqual({ fill: "filled 2", signed: as(LOGIN.username, LOGIN.password) });
  }, 60_000);

  // A password is whatever its owner typed: every key of a US keyboard, a few characters no key of it types, and a demo site's published ones. Typed as the box types a fill (one insert), the page
  // must hold exactly it (its length said by the page, and the value its own input listener reported to the server).
  it.each([
    ["every printable ASCII character", Array.from({ length: 0x7e - 0x20 + 1 }, (_, at) => String.fromCharCode(0x20 + at)).join("")],
    ["a symbol at the end", "SuperSecretPassword!"],
    ["an underscore", "secret_sauce"],
    ["shifted symbols throughout", '!@#$%^&*()_+{}|:"<>?~'],
    // biome-ignore lint/security/noSecrets: escapes of a fixture password.
    ["characters no key of a US keyboard types", "p\u00e4ss\u20ac\u6f22\u5b57\u{1f600}x"],
  ])(
    "types a password of %s exactly as it is",
    async (_what, password) => {
      const result = await signIn("/plain", { username: LOGIN.username, password });
      expect(result.fill).toBe("filled 2");
      // the page's `length` counts UTF-16 code units
      expect(result.signed).toBe(as(LOGIN.username, password));
      const reported = LOG.filter((line) => line.startsWith("login.example.com p ")).map((line) => line.slice("login.example.com p ".length));
      expect(reported.at(-1)).toBe(password);
    },
    60_000,
  );

  it.each([
    ["draws its form again", "/rerender"],
    ["changes its address within the document, and again as the username goes in", "/route"],
    ["goes on to another page of the same origin", "/redirect"],
  ])(
    "signs in on a page that %s",
    async (_what, path) => {
      expect(await signIn(path)).toEqual({ fill: "filled 2", signed: as(LOGIN.username, LOGIN.password) });
    },
    60_000,
  );

  it("fills the password alone on a page that went on to its password step, the username the step before took", async () => {
    expect(await signIn("/two-step")).toEqual({ fill: "filled 1", signed: as(TYPED_FIRST, LOGIN.password) });
  }, 60_000);

  it.each([
    ["went to another site", "/elsewhere", "refused:not_found"],
    ["is no sign-in any more", "/not-login", "refused:changed/nodes"],
    ["became a sign-up form with two password fields", "/sign-up", "refused:changed/nodes"],
  ])(
    "types nothing on a page that %s",
    async (_what, path, fill) => {
      expect(await signIn(path)).toEqual({ fill, signed: "not signed in" });
      expect(landed()).toEqual([]);
    },
    60_000,
  );

  it.each([
    ["became a sign-up form of one new password", "/sign-up-one"],
    ["has only a password field nobody can see (opacity)", "/invisible"],
    ["has only a password field a pixel or two wide", "/tiny"],
    ["has only a password field its clip hides", "/clipped"],
  ])(
    "finds no login field again on a page that %s",
    async (_what, path) => {
      expect(await signIn(path)).toEqual({ fill: "refused:changed/nodes", signed: "not signed in" });
      expect(landed()).toEqual([]);
    },
    60_000,
  );

  it("types nothing into another site when the password's focus moves the focus and the tab goes there, where the node it named is another node", async () => {
    const { fill, signed } = await signIn("/nav-on-focus");
    expect(signed).toBe("not signed in");
    // Where the value landed, not only what the fill said: no field of any site but the login page's own holds it.
    expect(landed().filter((line) => !line.startsWith("login.example.com "))).toEqual([]);
    expect(fill).toMatch(/^(failed|refused):/);
  }, 60_000);

  describe("a sign-in step with an email field and no password field (rule 78)", () => {
    it("marks the field as one their device fills, and types the username and never the password", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/step` }));
      expect(await look()).toMatch(/textbox "Email"[^\n]*fills-username/);
      expect(await stepFill("/step")).toEqual({ offer: "offered", fill: "filled 1" });
      expect(LOG.some((line) => line === `login.example.com u ${LOGIN.username}`)).toBe(true);
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
    }, 60_000);

    it("does not mark the field on a connection that predates the marks", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/step` }));
      expect(String(await driver.observe({ minor: 28 }, call("observe")))).not.toContain("fills-");
    }, 60_000);

    it("marks the password field of a page with both, and its email field, which a fill at fills both", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/step-with-password` }));
      const seen = await look();
      expect(seen).toMatch(/password "Password"[^\n]*fills-password/);
      expect(seen).toMatch(/textbox "Email"[^\n]*fills-username/);
    }, 60_000);

    it("offers an email field whose form shows its password field as that form's password fill, and types both fields", async () => {
      const offered: Parameters<typeof stepFill>[2] = {};
      expect(await stepFill("/step-with-password", LOGIN, offered)).toEqual({ offer: "offered", fill: "filled 2" });
      expect(offered.place).toMatchObject({ kind: "password" });
      expect(offered.place?.username).toBeDefined();
      expect(offered.place?.identifier).not.toBe(true);
      // The server logs a value decoded: the username lands in the email field and the password in the password field.
      expect(LOG).toContain(`login.example.com u ${LOGIN.username}`);
      expect(LOG).toContain(`login.example.com p ${LOGIN.password}`);
    }, 60_000);

    it("never takes the password field of another form: an email field alone in its form stays a username step", async () => {
      const offered: Parameters<typeof stepFill>[2] = {};
      expect(await stepFill("/step-other-form", LOGIN, offered)).toEqual({ offer: "offered", fill: "filled 1" });
      expect(offered.place).toMatchObject({ identifier: true });
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
    }, 60_000);

    it("Zapier's email-first form: the email field is marked and offered as the identifier step, its username goes in alone, and the password field a person cannot use stays empty", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/zapier` }));
      expect(await look()).toMatch(/textbox "Email\*"[^\n]*fills-username/);
      const offered: Parameters<typeof stepFill>[2] = {};
      expect(await stepFill("/zapier", LOGIN, offered)).toEqual({ offer: "offered", fill: "filled 1" });
      expect(offered.place).toMatchObject({ kind: "password", identifier: true });
      expect(LOG).toContain(`login.example.com u ${LOGIN.username}`);
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      expect(await heldIn("p")).toBe("");
      expect(await heldIn("u")).toBe(LOGIN.username);
    }, 60_000);

    it("a password field only the weaker sight test counts (opacity) is no field of the step: the email is marked and offered as the identifier step, the password field is neither marked nor offered, and the password never typed", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/hidden-shown` }));
      const seen = await look();
      expect(seen).toMatch(/textbox "Email"[^\n]*fills-username/);
      // The password field is in the accessibility tree but a person cannot use it: no mark, and no offer at it either, so nothing is ever typed there.
      expect(seen).not.toMatch(/password "Password"[^\n]*fills-/);
      const refused = await driver
        .fillPlace(call("fill_offer", { ref: refOf(seen, /password "Password"/), role: "password", name: "Password" }))
        .then(() => "offered", said);
      expect(refused).toBe("refused:wrong_kind");
      const offered: Parameters<typeof stepFill>[2] = {};
      expect(await stepFill("/hidden-shown", LOGIN, offered)).toEqual({ offer: "offered", fill: "filled 1" });
      expect(offered.place).toMatchObject({ identifier: true });
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      expect(await heldIn("p")).toBe("");
    }, 60_000);

    it.each([
      ["of the page's own origin", "/frame-shown"],
      ["of another site", "/frame-shown-cross"],
    ])(
      "marks the login fields of a frame in plain view, %s",
      async (_what, path) => {
        await driver.act(call("open", { url: `${ORIGIN}${path}` }));
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(await look()).toMatch(/password "Password"[^\n]*fills-password/);
      },
      60_000,
    );

    it.each([
      ["a see-through frame of the page's own origin", "/frame-faded"],
      ["a see-through frame of another site", "/frame-faded-cross"],
      ["a frame 3 pixels wide", "/frame-tiny"],
      ["a frame under an aria-hidden element", "/frame-hidden-by-parent"],
    ])(
      "marks and offers nothing in %s, and types nothing",
      async (_what, path) => {
        await driver.act(call("open", { url: `${ORIGIN}${path}` }));
        await new Promise((resolve) => setTimeout(resolve, 500));
        const seen = await look();
        expect(seen).not.toContain("fills-");
        const ref = refOf(seen, /password "Password"/);
        if (ref !== "") {
          const refused = await driver.fillPlace(call("fill_offer", { ref, role: "password", name: "Password" })).then(() => "offered", said);
          expect(refused).toBe("refused:wrong_kind");
        }
        expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      },
      60_000,
    );

    it("types nothing into a password field the page faded out after the offer", async () => {
      const { fill } = await signIn("/fade-after");
      expect(fill).toBe("refused:changed/nodes");
      expect(landed()).toEqual([]);
    }, 60_000);

    it.each([
      ["a contenteditable that says it is a password", "/ce-password", /(?:textbox|password) "Password"/, "Password"],
      ["a contenteditable that says it is a code", "/ce-code", /textbox "Verification code"/, "Verification code"],
    ])(
      "marks and offers nothing for %s, and types nothing",
      async (_what, path, line, name) => {
        await driver.act(call("open", { url: `${ORIGIN}${path}` }));
        const seen = await look();
        expect(seen).not.toMatch(/(?:textbox|password) "(?:Password|Verification code)"[^\n]*fills-/);
        const ref = refOf(seen, line);
        expect(ref).not.toBe("");
        const refused = await driver
          .fillPlace(call("fill_offer", { ref, role: seen.match(line)?.[0].split(" ")[0] ?? "textbox", name }))
          .then(() => "offered", said);
        expect(refused).toBe("refused:wrong_kind");
        expect(LOG.filter((entry) => entry.includes(LOGIN.password))).toEqual([]);
      },
      60_000,
    );

    it("stops and empties both fields when the page hides the password field as it takes the text", async () => {
      expect(await stepFill("/hide-on-beforeinput")).toEqual({ offer: "offered", fill: "failed:changed/nodes" });
      expect(await heldIn("u")).toBe("");
      expect(await heldIn("p")).toBe("");
    }, 60_000);

    it("stops and empties both fields when the page hides the password field in its input handler", async () => {
      expect(await stepFill("/hide-on-input")).toEqual({ offer: "offered", fill: "failed:changed/nodes" });
      expect(await heldIn("u")).toBe("");
      expect(await heldIn("p")).toBe("");
    }, 60_000);

    it("never offers a text area as the username of a password", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/textarea-before-password` }));
      const place = await driver.fillPlace(call("fill_offer", { ref: refOf(await look(), /password "Password"/), role: "password", name: "Password" }));
      expect(place.kind).toBe("password");
      expect(place.username).toBeUndefined();
    }, 60_000);

    it("a password and its confirmation both shown is no sign-in step: no mark, no offer, nothing typed", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/two-passwords` }));
      expect(await look()).not.toMatch(/textbox "Email"[^\n]*fills-/);
      expect(await stepFill("/two-passwords")).toEqual({ offer: "refused:wrong_kind", fill: "none" });
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
    }, 60_000);

    it.each([
      ["a sign-up form", "/step-sign-up"],
      ["a search box", "/step-search"],
      ["a field no word of its own makes a username", "/step-no-words"],
    ])(
      "offers nothing on %s",
      async (_what, path) => {
        expect(await stepFill(path)).toEqual({ offer: "refused:wrong_kind", fill: "none" });
        expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      },
      60_000,
    );

    it("types nothing when the login has no username", async () => {
      const { fill } = await stepFill("/step", { password: LOGIN.password });
      expect(fill).toMatch(/^(failed|refused)/);
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
    }, 60_000);

    it("types nothing into another site when the page goes there while the person answers", async () => {
      expect(await stepFill("/step-elsewhere")).toEqual({ offer: "offered", fill: "refused:not_found" });
      expect(landed()).toEqual([]);
    }, 60_000);

    it("never types the password on a page that grew its password field while the person answered", async () => {
      const { fill } = await stepFill("/step-grows");
      expect(fill).toMatch(/^(refused|failed|filled 1)/);
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
    }, 60_000);
  });

  // Lines of a value typed into the login page (a field emptied again reports an empty value, which is not typing).
  const typedNow = (): string[] => LOG.filter((line) => line.startsWith("login.example.com ") && line.split(" ").length > 2);
  /** What the page's first field holds now, read from the page itself. */
  const heldNow = async (): Promise<string> => {
    const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
    const target = targetInfos.find((each) => each.type === "page" && each.url.startsWith(ORIGIN));
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target?.targetId, flatten: true })) as { sessionId: string };
    // biome-ignore lint/security/noSecrets: a page's own script, no secret.
    const expression = "document.querySelector('input').value";
    const { result } = (await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, { sessionId })) as {
      result: { value: string };
    };
    return result.value;
  };

  describe("an identifier step that moves the focus once the field holds text (Evernote), and one that takes a passkey (Best Buy)", () => {
    // The last test's page may still be reporting a field when the next one begins: let it finish.
    beforeEach(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    });

    // Something else holds the field's focus when the box focuses it: the box says what (`focus_ready.<holder>`), types nothing, and a thief that
    // takes it once only, or a menu that only draws, costs nothing.
    it.each([
      ["nothing else takes the focus", "/held-control", "filled 1"],
      ["a frame of another site takes the focus every time", "/held-frame", "failed:changed/focus_ready.frame_cross"],
      ["a button in a closed shadow root takes the focus every time", "/held-shadow", "failed:changed/focus_ready.closed_shadow"],
      ["the page's own Continue button takes the focus every time", "/held-page", "failed:changed/focus_ready.page"],
      ["the field loses the focus every time", "/held-none", "failed:changed/focus_ready.none"],
      ["a button in a closed shadow root takes the focus the first time only", "/held-once", "filled 1"],
      ["a menu in a closed shadow root only draws", "/held-menu", "filled 1"],
    ])(
      "says what holds the focus, and types only where it is found on the field: %s",
      async (_what, path, fill) => {
        expect(await stepFill(path)).toEqual({ offer: "offered", fill });
        // The page reports every input: a failed fill typed nothing, and the one that went in is the username alone.
        const values = LOG.map((line) => line.split(" ").slice(2).join(" ")).filter((value) => value !== "");
        expect(values).toEqual(fill === "filled 1" ? [LOGIN.username] : []);
        expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      },
      60_000,
    );

    it.each([
      ["to its Continue button", "/evernote"],
      ["into an invisible frame", "/evernote-frame"],
      ["off the field", "/evernote-blur"],
    ])(
      "types the username once and keeps it when the page moves the focus %s",
      async (_what, path) => {
        const offered: Parameters<typeof stepFill>[2] = {};
        expect(await stepFill(path, LOGIN, offered)).toEqual({ offer: "offered", fill: "filled 1" });
        expect(offered.place).toMatchObject({ identifier: true });
        expect(typedNow()).toEqual([`login.example.com email ${LOGIN.username}`]);
        expect(await heldNow()).toBe(LOGIN.username);
        expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      },
      60_000,
    );

    it("Zapier: a lone email field and a login that holds no password, whose username goes in and stays, with nothing else typed", async () => {
      expect(await stepFill("/step", { username: LOGIN.username })).toEqual({ offer: "offered", fill: "filled 1" });
      expect(typedNow()).toEqual([`login.example.com u ${LOGIN.username}`]);
      expect(await heldNow()).toBe(LOGIN.username);
    }, 60_000);

    it("Factor: asked for as the identifier step, the email of a form that shows its password field goes in alone, and the passwordless step after it takes the email again", async () => {
      const offered: Parameters<typeof stepFill>[2] = {};
      expect(await stepFill("/plain", LOGIN, offered, { step: "identifier" })).toEqual({ offer: "offered", fill: "filled 1" });
      expect(offered.place).toMatchObject({ kind: "password", identifier: true });
      expect(typedNow()).toEqual([`login.example.com u ${LOGIN.username}`]);
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      expect(await stepFill("/passwordless", LOGIN, offered, { step: "identifier" })).toEqual({ offer: "offered", fill: "filled 1" });
      expect(typedNow()).toEqual([`login.example.com u ${LOGIN.username}`]);
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
    }, 60_000);

    it("the same form without `step` offers the form's password fill, and types both", async () => {
      const offered: Parameters<typeof stepFill>[2] = {};
      expect(await stepFill("/plain", LOGIN, offered)).toEqual({ offer: "offered", fill: "filled 2" });
      expect(offered.place?.identifier).not.toBe(true);
    }, 60_000);

    it("refuses `step` identifier at the password field of a form", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/plain` }));
      const seen = await look();
      const refused = await driver
        .fillPlace(call("fill_offer", { ref: refOf(seen, /password "Password"/), role: "password", name: "Password", step: "identifier" }))
        .then(() => "offered", said);
      expect(refused).toBe("refused:wrong_kind");
    }, 60_000);

    // The sign-in cue (rule 78): a lone email field is a sign-in's only where the page says sign-in.
    it("an invite dialog on a console page is no sign-in step: no mark, no offer, nothing typed", async () => {
      await driver.act(call("open", { url: `${OTHER}/people` }));
      expect(await look()).not.toContain("fills-");
      expect(await stepFill("/people", LOGIN, {}, {}, OTHER)).toEqual({ offer: "refused:wrong_kind", fill: "none" });
      expect(await stepFill("/people", LOGIN, {}, { step: "identifier" }, OTHER)).toEqual({ offer: "refused:wrong_kind", fill: "none" });
      expect(landed()).toEqual([]);
    }, 60_000);

    it.each([
      ["a sign-in modal over a landing page", "/"],
      ["an identifier page whose password field is hidden and says nothing in words", "/identifier"],
      ["a sign-in widget in an open shadow root, with no password and on no sign-in path", "/open-widget"],
      ["a widget in a closed shadow root, whose text nobody can read", "/closed-widget"],
      ["a page whose sign-in words sit in an open shadow root beside the field", "/shadow-words"],
      ["a page whose sign-in word is a submit button's value", "/button-value"],
      ["a page whose sign-in word is a button's aria-label", "/button-label"],
    ])(
      "marks, offers and fills the email of %s",
      async (_what, path) => {
        await driver.act(call("open", { url: `${OTHER}${path}` }));
        expect(await look()).toMatch(/textbox "Email" \[fills-username\]/);
        expect(await stepFill(path, LOGIN, {}, {}, OTHER)).toEqual({ offer: "offered", fill: "filled 1" });
        // A closed shadow root hides its field from the page's own listener, so the page cannot log what was typed there.
        if (path !== "/closed-widget") {
          expect(LOG.filter((line) => line.includes("other.example.net") && line.includes(LOGIN.username))).toHaveLength(1);
        }
        expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
      },
      60_000,
    );

    it("reads a scope of exactly the limit's length as a scope with no sign-in words, and one character more as too long to read", async () => {
      await driver.act(call("open", { url: `${OTHER}/limit-fit` }));
      expect(await look()).not.toContain("fills-");
      await driver.act(call("open", { url: `${OTHER}/limit-over` }));
      expect(await look()).toMatch(/textbox "Email" \[fills-username\]/);
      await driver.act(call("open", { url: `${OTHER}/limit-fit-shadow` }));
      expect(await look()).toMatch(/textbox "Email" \[fills-username\]/);
    }, 60_000);

    it("types the username into a lone email field that also takes a passkey, and keeps it", async () => {
      expect(await stepFill("/bestbuy")).toEqual({ offer: "offered", fill: "filled 1" });
      expect(typedNow()).toEqual([`login.example.com fld-e ${LOGIN.username}`]);
      expect(await heldNow()).toBe(LOGIN.username);
      expect(LOG.filter((line) => line.includes(LOGIN.password))).toEqual([]);
    }, 60_000);
  });

  describe("a code page that moves on while the person answers (rule 80, step 1)", () => {
    it.each([
      ["reloads", "/code-reload"],
      ["draws its form again", "/code-rerender"],
    ])(
      "finds the one code field again and types the code there when the page %s",
      async (_what, path) => {
        expect(await codeFill(path, "One-time code")).toBe("filled 1");
        expect(typedInto()).toContain(`c ${CODE_VALUE}`);
      },
      60_000,
    );

    it("finds a group of the same size again and types a character in each field", async () => {
      expect(await codeFill("/group-reload", "Verification code")).toBe("filled 6");
      expect(
        typedInto()
          .filter((line) => /^d\d \d$/.test(line))
          .map((line) => line.slice(-1)),
      ).toEqual([..."482913"]);
    }, 60_000);

    it.each([
      ["a group's page hides its fields on the last digit", "/code-hide-on-last", "Verification code", "filled 6"],
      ["a group's page swaps its fields for a message on the last digit", "/code-swap-on-last", "Verification code", "filled 6"],
      ["a code field's page hides it on the digit", "/code-single-hide", "One-time code", "filled 1"],
    ])(
      "the code was accepted, so the fill succeeds when %s",
      async (_what, path, name, fill) => {
        expect(await codeFill(path, name)).toBe(fill);
        expect(
          typedInto()
            .filter((line) => /^(?:d\d|c) \d+$/.test(line))
            .map((line) => line.split(" ")[1])
            .join(""),
        ).toBe(path === "/code-single-hide" ? CODE_VALUE : "482913");
      },
      60_000,
    );

    it.each([
      ["a code field's page moves the focus to its own button on the digit", "/code-single-moves-on", "One-time code", "filled 1"],
      ["a group's page moves the focus to its own button on the last digit", "/code-group-last-moves-on", "Verification code", "filled 6"],
    ])(
      "the code was accepted, so the fill succeeds when %s",
      async (_what, path, name, fill) => {
        expect(await codeFill(path, name)).toBe(fill);
      },
      60_000,
    );

    it("fills a code field the page hides on its digit every time, not by the timing of the focus", async () => {
      const results: string[] = [];
      for (let run = 0; run < 20; run++) {
        results.push(await codeFill("/code-single-hide", "One-time code"));
      }
      expect(results).toEqual(Array.from({ length: 20 }, () => "filled 1"));
    }, 240_000);

    it("stops and empties the group when the page hides it as the third digit goes in", async () => {
      expect(await codeFill("/code-hide-on-third", "Verification code")).toBe("failed:changed/nodes");
      const typed = typedInto().filter((line) => /^d\d \d$/.test(line));
      expect(typed.map((line) => line.split(" ")[0])).not.toContain("d4");
      for (const id of ["d1", "d2", "d3", "d4", "d5", "d6"]) {
        expect(await heldIn(id)).toBe("");
      }
    }, 60_000);

    it("offers no group that has a member a person cannot use", async () => {
      await driver.act(call("open", { url: `${ORIGIN}/group-one-hidden` }));
      const refused = await driver
        .fillPlace(call("fill_offer", { ref: refOf(await look(), /textbox "Verification code"/), role: "textbox", name: "Verification code" }))
        .then((place) => (place.group === undefined ? "single" : `group ${place.group.length}`), said);
      expect(refused).not.toMatch(/^group/);
    }, 60_000);

    it.each([
      ["draws two code fields", "/code-two-swapped", "refused:changed/nodes"],
      ["goes on to a page with two code fields", "/code-two-reload", "refused:not_found"],
      ["goes to another site", "/code-elsewhere", "refused:not_found"],
      ["goes on to a group of another size", "/group-four", "refused:not_found"],
    ])(
      "types nothing when the page %s",
      async (_what, path, fill) => {
        expect(await codeFill(path, path === "/group-four" ? "Verification code" : "One-time code")).toBe(fill);
        expect(typedInto()).toEqual([]);
        expect(LOG.filter((line) => line.includes(CODE_VALUE))).toEqual([]);
      },
      60_000,
    );

    it("types nothing when the page moves a second time after its field was found again", async () => {
      expect(await codeFill("/code-reload", "One-time code", true)).toBe("refused:changed/nodes");
      expect(typedInto()).toEqual([]);
    }, 60_000);
  });

  // A lab call (`code: true`, minor 40) types into a one-time code's field in a real Chrome, key by key, and into no password's.
  describe("a code a lab call types (change typed-one-time-code)", () => {
    const lab = (op: string, args: Record<string, unknown> = {}, code = true) =>
      ({
        callId: `c${++calls}`,
        op,
        args: code ? { ...args, code: true } : args,
        deadline: Date.now() + 60_000,
        cancelled: new AbortController().signal,
        connection: 1,
        minor: 40,
      }) as never;
    const labLook = async (): Promise<string> => String(await driver.observe({ minor: 40 }, lab("observe", {}, false)));
    const field = (seen: string, role: string, name: string): Record<string, string> => ({ ref: refOf(seen, new RegExp(`${role} "${name}"`)), role, name });

    it("types a code into an autocomplete one-time-code field where the same call without the argument is refused, and never into the page's password", async () => {
      LOG.length = 0;
      await driver.act(lab("open", { url: `${ORIGIN}/typed-code` }, false));
      const seen = await labLook();
      const code = field(seen, "textbox", "One-time code");
      expect(await driver.act(lab("type", { ...code, text: "482913" }, false)).then(() => "done", said)).toBe("refused:secret_field");
      expect(typedInto()).toEqual([]);
      await driver.act(lab("type", { ...code, text: "482913" }));
      expect(typedInto().at(-1)).toBe(`c ${CODE_VALUE}`);
      const password = field(seen, "password", "Password");
      expect(await driver.act(lab("type", { ...password, text: "guess" })).then(() => "done", said)).toBe("refused:secret_field");
      expect(await driver.act(lab("press", { keys: "a", ...password })).then(() => "done", said)).toBe("refused:secret_field");
      expect(typedInto().filter((line) => line.startsWith("p "))).toEqual([]);
    }, 60_000);

    it("types a code into each box of a split group", async () => {
      LOG.length = 0;
      await driver.act(lab("open", { url: `${ORIGIN}/typed-group` }, false));
      const seen = await labLook();
      for (const [at, name] of ["Verification code", "Digit 2", "Digit 3"].entries()) {
        await driver.act(lab("type", { ...field(seen, "textbox", name), text: String(at + 4) }));
      }
      expect(typedInto().filter((line) => /^d\d \d$/.test(line))).toEqual(["d1 4", "d2 5", "d3 6"]);
    }, 60_000);

    it("stops at once when the page moves the focus into its password as the first digit goes in: no digit reaches it", async () => {
      LOG.length = 0;
      await driver.act(lab("open", { url: `${ORIGIN}/typed-moves-to-password` }, false));
      const seen = await labLook();
      const ended = await driver.act(lab("type", { ...field(seen, "textbox", "One-time code"), text: "482913" })).then(() => "done", said);
      expect(ended).toMatch(/^(refused|failed):(secret_field|changed)/);
      expect(typedInto().filter((line) => line.startsWith("p "))).toEqual([]);
    }, 60_000);
  });
});
