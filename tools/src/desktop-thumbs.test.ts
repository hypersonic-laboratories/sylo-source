import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The desktop app draws the Library's thumbnails itself, in the same hidden frame the web uses (apps/app/public/thumb-frame.html). The app's window reads
// its build from disk through Tauri, which serves the frame at /thumb-frame (it tries the path, then the path with .html) under the app's own policy, so
// that policy must let the app frame its own pages, and the app must not opt out of the renderer for the desktop.
const at = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const conf = JSON.parse(readFileSync(at("apps/desktop/src-tauri/tauri.conf.json"), "utf8")) as { app: { security: { csp: Record<string, string> } } };
const csp = conf.app.security.csp;
const sources = (directive: string) => (csp[directive] ?? "").split(/\s+/u).filter(Boolean);

describe("the desktop app's policy and the thumbnailer's frame", () => {
  it("lets the app frame its own pages, and still only those and the phone check's", () => {
    expect(sources("frame-src")).toEqual(["'self'", "https://www.google.com/recaptcha/", "https://recaptcha.google.com/recaptcha/"]);
  });

  it("opens no other door for the frame: no inline or eval script, no frame ancestors, nothing from a frame's own network", () => {
    expect(sources("script-src")).not.toContain("'unsafe-inline'");
    expect(sources("script-src")).not.toContain("'unsafe-eval'");
    expect(sources("object-src")).toEqual(["'none'"]);
    expect(sources("base-uri")).toEqual(["'none'"]);
    expect(sources("form-action")).toEqual(["'none'"]);
  });

  it("serves the frame from the bundle at the path the app frames, and from no other file of that name", () => {
    expect(existsSync(at("apps/app/public/thumb-frame.html"))).toBe(true);
    expect(existsSync(at("apps/app/public/thumb-frame"))).toBe(false);
    const host = readFileSync(at("apps/app/src/features/library/thumb/ThumbHost.web.tsx"), "utf8");
    expect(host).toContain('THUMB_HOST_PATH = "/thumb-frame"');
  });

  it("does not leave the desktop app out of the renderer", () => {
    for (const file of ["apps/app/src/features/library/thumb/ThumbHost.web.tsx", "apps/app/src/features/library/thumb/thumbs.ts"]) {
      expect(readFileSync(at(file), "utf8"), file).not.toContain("inDesktopApp");
    }
  });
});

// On the desktop only the meta policy and the iframe's own `sandbox` attribute hold what a received file's page does: the web's header-level guards
// (apps/app/public/_headers) are not there. So the attribute is the boundary, and a change to it is a change to be reviewed, not a tidy-up.
describe("the sandbox that holds a received page in the desktop app", () => {
  const web = (path: string) => readFileSync(at(path), "utf8");
  const SafeFlags = ["allow-same-origin", "allow-top-navigation", "allow-popups", "allow-forms", "allow-modals", "allow-downloads", "allow-pointer-lock"];

  it("keeps the thumbnailer's frame at an opaque origin with scripts and nothing else", () => {
    const host = web("apps/app/src/features/library/thumb/ThumbHost.web.tsx");
    const attributes = [...host.matchAll(/sandbox:\s*("[^"]*")/gu)].map((match) => match[1]);
    expect(attributes).toEqual(['"allow-scripts"']);
    for (const flag of SafeFlags) {
      expect(host, flag).not.toContain(flag);
    }
    expect(host).toContain('referrerPolicy: "no-referrer"');
  });

  it("keeps a stored file's preview with every flag on: no script, no same origin, nothing", () => {
    const frame = web("apps/app/src/ui/WebPageFrame.web.tsx");
    // two frames: the host that runs a page's scripts in a browser (the one flag, an opaque origin) and the scriptless srcdoc one with none
    expect([...frame.matchAll(/sandbox:\s*(PAGE_SANDBOX|"[^"]*")/gu)].map((match) => match[1])).toEqual(["PAGE_SANDBOX", '""']);
    expect(frame).toMatch(/srcDoc: child, sandbox: ""/u);
    // a page's scripts do not run in the desktop app: they run only in a browser, behind the header policy
    expect(frame).toContain("export const pageScriptsRun = !inDesktopApp();");
    expect(frame).toContain("const run = scripts && pageScriptsRun;");
    expect(web("apps/app/src/ui/pageDocument.ts")).toContain('export const PAGE_SANDBOX = "allow-scripts";');
  });
});

// The phone and tablet thumbnailer's view is Expo's own, which tells the app when its content process ends and answers the platform that the app lives on.
// The host must hear both and make a new view, or one file that kills it blanks every thumbnail behind it.
describe("the thumbnailer's native view", () => {
  const host = readFileSync(at("apps/app/src/features/library/thumb/ThumbHost.tsx"), "utf8");

  it("is made again when its process ends, on Android and on iOS, and a job in it is told the host was lost", () => {
    expect(host).toContain("onRenderProcessGone={lose}");
    expect(host).toMatch(/onContentProcessDidTerminate=\{lose\}/u);
    expect(host).toContain("key={viewKey}");
    expect(host).toContain("finish(HOST_LOST)");
  });

  it("waits for a view that never answers once, not once per tile", () => {
    expect(host).toContain("createHostHealth");
    expect(host).toContain("if (!health.current.ready()) return done(HOST_LOST);");
    expect(host).toContain("const timer = setTimeout(lose, THUMB_TIMEOUT_MS + 3_000);");
  });
});
