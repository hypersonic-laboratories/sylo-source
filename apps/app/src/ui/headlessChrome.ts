import { filePathOf } from "../../test-support/file-path";

/**
 * A headless Chrome for the tests that need to see what a browser draws (tests only; the app never imports this): the header fade's luminance profile
 * (ui/edgeFade.render.test.ts) and the list marker's column in Inter (fx/ListMarker.render.test.ts).
 *
 * CHROME=<path>, else a chrome-headless-shell from Playwright's cache or the PATH, else a google-chrome / chromium on the PATH (Linux runners). It is headless
 * always, with its own throwaway profile and a mock keychain, and it never looks for the person's own Chrome app. A machine with none (or one that will not
 * draw) runs the source and numeric guards only and says so; a runner that has one sets SYLO_REQUIRE_CHROME=1 (GitHub Actions does by itself), and then no browser fails the test.
 */
// the app's tests have no Node types (the convention of its other tests that read a file): the few Node modules this needs, typed here
const node = Reflect.get(globalThis, "process") as unknown as {
  env: Record<string, string | undefined>;
  execPath: string;
  getBuiltinModule(id: string): unknown;
};
const fs = node.getBuiltinModule("node:fs") as {
  copyFileSync(from: string, to: string): void;
  existsSync(path: string | URL): boolean;
  mkdtempSync(prefix: string): string;
  readdirSync(path: string): string[];
  readFileSync(path: string | URL, encoding: "utf8"): string;
  readFileSync(path: string | URL): Uint8Array;
  rmSync(path: string, options: { recursive: boolean; force: boolean; maxRetries?: number; retryDelay?: number }): void;
  writeFileSync(path: string, data: string): void;
};
const os = node.getBuiltinModule("node:os") as { homedir(): string; tmpdir(): string };
const path = node.getBuiltinModule("node:path") as { join(...parts: string[]): string };
const childProcess = node.getBuiltinModule("node:child_process") as {
  spawnSync(
    command: string,
    args: string[],
    options: { encoding?: "utf8"; stdio?: "ignore" | "pipe"; timeout?: number; env?: Record<string, string | undefined>; killSignal?: string },
  ): { status: number | null; stdout: string };
};
const zlib = node.getBuiltinModule("node:zlib") as { inflateSync(data: Uint8Array): Uint8Array };
const { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = fs;
const { homedir, tmpdir } = os;
const { join } = path;
const { spawnSync } = childProcess;

export { existsSync, join, node, readFileSync };

/**
 * Remove a throwaway profile. Chrome's helper processes can still be writing into it for a moment after the main process has gone (a killed Chrome leaves
 * its children to finish), and then the removal meets a folder that is not empty (ENOTEMPTY, the CI flake of 2026-11-09). So it retries, and a folder
 * that still will not go is left to the OS's temp cleanup: clearing a scratch folder never fails a test.
 */
export function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    // a scratch folder under the OS temp directory: the OS clears it
  }
}

/** The browsers a runner may have, the lightest first: the headless shell (draws a screenshot and exits, with no desktop services to wait for), then a full Chrome. */
export function findChrome(): string | null {
  const env = node.env;
  const home = homedir();
  const caches = [join(home, ".cache/ms-playwright"), join(home, "Library/Caches/ms-playwright"), env.PLAYWRIGHT_BROWSERS_PATH ?? ""].filter(Boolean);
  const found: string[] = [];
  if (env.CHROME) found.push(env.CHROME);
  for (const dir of caches) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir).sort().reverse()) {
      if (!entry.startsWith("chromium_headless_shell-")) continue;
      for (const sub of readdirSync(join(dir, entry))) found.push(join(dir, entry, sub, "chrome-headless-shell"));
    }
  }
  for (const name of ["chrome-headless-shell", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    const r = spawnSync("which", [name], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) found.push(r.stdout.trim());
  }
  return found.find((p) => existsSync(p)) ?? null;
}

export type Pixels = { width: number; height: number; at: (x: number, y: number) => [number, number, number] };

/** A minimal PNG reader: 8-bit RGB or RGBA, no interlace: what Chrome's screenshots are. */
export function readPng(buf: Uint8Array): Pixels {
  const u32 = (at: number) => new DataView(buf.buffer, buf.byteOffset + at, 4).getUint32(0);
  let o = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const data: Uint8Array[] = [];
  while (o < buf.length) {
    const len = u32(o);
    const type = String.fromCharCode(...buf.subarray(o + 4, o + 8));
    const body = buf.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") {
      width = u32(o + 8);
      height = u32(o + 12);
      channels = body[9] === 2 ? 3 : 4;
      if (body[8] !== 8 || body[12] !== 0 || (body[9] !== 2 && body[9] !== 6)) throw new Error("PNG is not 8-bit RGB(A), non-interlaced");
    } else if (type === "IDAT") data.push(body);
    o += 12 + len;
  }
  const joined = new Uint8Array(data.reduce((n, d) => n + d.length, 0));
  data.reduce((at, d) => {
    joined.set(d, at);
    return at + d.length;
  }, 0);
  const raw = zlib.inflateSync(joined);
  const stride = width * channels;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= channels ? out[y * stride + i - channels] : 0;
      const b = y > 0 ? out[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= channels ? out[(y - 1) * stride + i - channels] : 0;
      let v = x;
      if (filter === 1) v = x + a;
      else if (filter === 2) v = x + b;
      else if (filter === 3) v = x + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[y * stride + i] = v & 255;
    }
  }
  return { width, height, at: (x, y) => [out[y * stride + x * channels], out[y * stride + x * channels + 1], out[y * stride + x * channels + 2]] };
}

export const lum = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export const chrome = findChrome();
/** A runner that can have a Chrome says so (SYLO_REQUIRE_CHROME=1); GitHub's runners always are such, so on CI a missing browser fails the tests instead of skipping them. */
export const REQUIRE = node.env.SYLO_REQUIRE_CHROME === "1" || node.env.GITHUB_ACTIONS === "true";

/** The flags every launch carries: headless, a throwaway profile, a mock keychain (no "Safe Storage" dialog), one device pixel per CSS pixel and sRGB. */
function launchArgs(chromePath: string, dir: string, width: number, height: number): string[] {
  return [
    ...(chromePath.includes("headless-shell") ? [] : ["--headless=new"]),
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-background-networking",
    "--no-first-run",
    "--no-sandbox",
    "--use-mock-keychain",
    "--password-store=basic",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--force-color-profile=srgb",
    `--user-data-dir=${join(dir, "profile")}`,
    `--window-size=${width},${height}`,
  ];
}

const launchEnv = () => ({ ...node.env, DBUS_SESSION_BUS_ADDRESS: "disabled:" });

/**
 * A screenshot of `html`, or null when the browser could not draw one in time (a runner with no usable Chrome: the test then says so and stands down).
 * `keepAs`: also leave the PNG at that path (a contact sheet for a person to look at).
 */
export function shoot(chromePath: string, html: string, width = 400, height = 240, keepAs?: string): Pixels | null {
  const dir = mkdtempSync(join(tmpdir(), "headless-chrome-"));
  try {
    writeFileSync(join(dir, "page.html"), html);
    const png = join(dir, "shot.png");
    const r = spawnSync(chromePath, [...launchArgs(chromePath, dir, width, height), `--screenshot=${png}`, `file://${join(dir, "page.html")}`], {
      stdio: "ignore",
      timeout: 30_000,
      env: launchEnv(),
      killSignal: "SIGKILL",
    });
    if (r.status === 0 && existsSync(png) && keepAs) copyFileSync(png, keepAs);
    return r.status === 0 && existsSync(png) ? readPng(readFileSync(png)) : null;
  } finally {
    removeDir(dir);
  }
}

/**
 * What a page's script wrote into `<pre id="out">` once it had run (the page measures itself and writes JSON), or null when the browser did not run it in
 * time. The page waits on `document.fonts.ready` itself; the virtual time budget lets that finish. It does not wait for the browser's own messages (the
 * clipboard's answer, a permission): a page that needs one is dumped without its result on a busy machine, so a page must not.
 */
export function measure(chromePath: string, html: string, width = 800, height = 600): unknown {
  const dir = mkdtempSync(join(tmpdir(), "headless-chrome-"));
  try {
    writeFileSync(join(dir, "page.html"), html);
    const r = spawnSync(
      chromePath,
      [...launchArgs(chromePath, dir, width, height), "--virtual-time-budget=8000", "--dump-dom", `file://${join(dir, "page.html")}`],
      { encoding: "utf8", stdio: "pipe", timeout: 30_000, env: launchEnv(), killSignal: "SIGKILL" },
    );
    const out = r.status === 0 ? r.stdout.match(/<pre id="out">([\s\S]*?)<\/pre>/)?.[1] : undefined;
    return out === undefined ? null : JSON.parse(out.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  } finally {
    removeDir(dir);
  }
}

/**
 * `measure`, in real time, through the DevTools protocol (scripts/live-dump.mjs): for a page that holds a sandboxed frame, whose own timers the virtual time
 * budget does not always move. The page writes its answer into `<pre id="out">` as for `measure`; this waits up to `waitMs` for it, so a page should write by
 * its own timer well before that. Null when Chrome gave nothing back.
 */
export function measureLive(chromePath: string, html: string, waitMs = 15_000, width = 800, height = 600): unknown {
  const dir = mkdtempSync(join(tmpdir(), "headless-chrome-"));
  try {
    const page = join(dir, "page.html");
    writeFileSync(page, html);
    const script = filePathOf(new URL("../../scripts/live-dump.mjs", import.meta.url));
    const r = spawnSync(node.execPath, [script, chromePath, page, String(waitMs), JSON.stringify(launchArgs(chromePath, dir, width, height))], {
      encoding: "utf8",
      stdio: "pipe",
      timeout: waitMs + 40_000,
      env: launchEnv(),
      killSignal: "SIGKILL",
    });
    const out = r.status === 0 ? r.stdout.trim() : "";
    return out === "" || out === "null" ? null : JSON.parse(out);
  } finally {
    removeDir(dir);
  }
}
