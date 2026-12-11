import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOX_PORT, DEFAULT_UDP_PORT, NEKO_PORT, resolveBox, runArgs } from "./box.ts";
import { DEFAULT_SCREEN, SCREEN_RATE, SCREENS } from "./broker/screens.ts";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const dockerfile = read("image/Dockerfile");
const launcher = read("image/chrome-launch.sh");
const neko = read("image/neko.yaml");
const xorg = read("image/xorg.conf");
const supervisord = read("image/supervisord.conf");
const entry = read("image/box-start.sh");
const dockerignore = read("image/Dockerfile.dockerignore");
const broker = read("src/broker/main.ts");
const chromeProcess = read("src/broker/chrome.ts");
const policies = JSON.parse(read("image/policies.json")) as Record<string, unknown>;
const pac = read("image/local-addresses.pac");
const claudeSettings = JSON.parse(read("image/claude-managed-settings.json")) as Record<string, unknown>;
const codexConfig = read("image/codex-managed-config.toml");
const codexRequirements = read("image/codex-requirements.toml");
const menu = read("image/box-menu.xml");
const terminal = read("image/box-terminal.sh");

/** The Dockerfile's instructions, each on one line, continuations joined and comments dropped. */
const instructions = dockerfile
  .replace(/\\\n/g, " ")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"));

/** The image's own files by their path in the box, from the Dockerfile's COPY lines that take them from the image's folder. */
const copies = new Map(
  instructions
    .filter((line) => line.startsWith("COPY apps/browser/image/"))
    .map((line) => {
      const [source = "", target = ""] = line.split(/\s+/).slice(1);
      return [target, source.replace("apps/browser/image/", "")];
    }),
);

/** The final stage's instructions: the box's own image, after the stages it copies from. */
const boxStage = instructions.slice(instructions.findLastIndex((line) => line.startsWith("FROM ")));

/** A TOML file of plain `key = value` lines under `[section]` headers, as the image's Codex files are, keyed `section.key`. */
function tomlValues(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  let section = "";
  for (const line of text.split("\n").map((each) => each.trim())) {
    const header = line.match(/^\[([\w.]+)\]$/)?.[1];
    const pair = line.match(/^([\w-]+) = (.+)$/);
    if (header !== undefined) {
      section = `${header}.`;
    } else if (pair !== null) {
      values[`${section}${pair[1]}`] = pair[2] ?? "";
    } else if (line !== "" && !line.startsWith("#")) {
      throw new Error(`not a plain TOML line: ${line}`);
    }
  }
  return values;
}

/** The value of a launcher switch, as chrome-launch.sh passes it to Chrome. */
function chromeSwitch(name: string): string | undefined {
  return launcher.match(new RegExp(`--${name}=(\\S+?)["\\s]`))?.[1];
}

describe("the browser box's image", () => {
  it("builds on neko's Chrome image pinned by digest, with the broker's Node from an image pinned by digest", () => {
    const from = instructions.filter((line) => line.startsWith("FROM "));
    expect(from).toHaveLength(4);
    expect(from[0]).toMatch(/^FROM \$\{NODE_IMAGE\} AS broker$/);
    expect(from[1]).toMatch(/^FROM \$\{GO_IMAGE\} AS neko$/);
    expect(from[2]).toMatch(/^FROM \$\{RUST_IMAGE\} AS code-host$/);
    expect(from[3]).toMatch(/^FROM ghcr\.io\/m1k1o\/neko\/google-chrome:[\w.-]+@sha256:[0-9a-f]{64}$/);
    expect(dockerfile).toMatch(/^ARG GO_IMAGE=golang:1\.\d+\.\d+-trixie@sha256:[0-9a-f]{64}$/m);
    // neko is built from the commit its tag points at, with the patch that lets ICE nominate at once, and replaces the base image's binary.
    expect(dockerfile).toMatch(/^ARG NEKO_COMMIT=[0-9a-f]{40}$/m);
    expect(instructions).toContain("COPY apps/browser/image/neko-ice-nominate.patch /tmp/neko-ice-nominate.patch");
    expect(instructions).toContain("COPY apps/browser/image/neko-keyframe.patch /tmp/neko-keyframe.patch");
    expect(instructions).toContain("COPY apps/browser/image/neko-go-modules.patch /tmp/neko-go-modules.patch");
    expect(dockerfile).toContain("git apply /tmp/neko-ice-nominate.patch /tmp/neko-keyframe.patch /tmp/neko-go-modules.patch;");
    // neko ignores a viewer's PLI and FIR, and the keyframe it forces at subscription is gone before the connection is up: the patch answers
    // both, and the build runs its test, so the first picture of a new view is not a GOP away.
    const keyframe = read("image/neko-keyframe.patch");
    expect(keyframe).toMatch(/^\+\s+case \*rtcp\.PictureLossIndication, \*rtcp\.FullIntraRequest:$/m);
    expect(keyframe).toMatch(/^\+\s+videoTrack\.RequestKeyframe\(\)$/m);
    expect(dockerfile).toMatch(/go test -mod=readonly -run TestRequestKeyframe \.\/internal\/capture;/);
    expect(instructions).toContain("COPY --from=neko /out/neko /usr/bin/neko");
    // neko's go.mod pins three golang.org/x modules at releases with published HIGH vulnerabilities; a patch of its go.mod and go.sum raises them to
    // exact fixed releases, and the build fetches nothing beyond the patched go.sum.
    const modules = read("image/neko-go-modules.patch");
    for (const mod of ["crypto", "net", "text", "sys"]) {
      expect(modules).toMatch(new RegExp(`^\\+\\tgolang\\.org/x/${mod} v\\d+\\.\\d+\\.\\d+ // indirect$`, "m"));
      expect(modules).toMatch(new RegExp(`^\\+golang\\.org/x/${mod} v\\d+\\.\\d+\\.\\d+ h1:`, "m"));
    }
    expect(dockerfile).not.toMatch(/go get /);
    expect(dockerfile).toMatch(/go build -mod=readonly -o \/out\/neko /);
    expect(read("image/neko-ice-nominate.patch")).toMatch(/^\+\s+settings\.SetRelayAcceptanceMinWait\(0\)$/m);
    expect(dockerfile).toMatch(/^ARG NODE_IMAGE=node:26\.\d+\.\d+-trixie-slim@sha256:[0-9a-f]{64}$/m);
    expect(instructions).toContain("RUN pnpm install --frozen-lockfile --prod --filter @sylo/browser...");
    expect(instructions.at(-1)).toBe('CMD ["/usr/local/bin/box-start"]');
  });

  it("keeps out of the build what the broker doesn't need, a local box's password above all", () => {
    expect(dockerignore.split("\n")).toEqual(expect.arrayContaining(["*", "**/node_modules", "apps/browser/.local"]));
    expect(dockerignore).not.toMatch(/^!apps\/browser\/?$/m);
  });

  it("gives neko a screen that is one of the X server's modes", () => {
    const [, width = "", height = "", rate = ""] = neko.match(/^\s+screen: "(\d+)x(\d+)@(\d+)"$/m) ?? [];
    const mode = `${width}x${height}_${rate}.00`;
    expect(width).not.toBe("");
    expect(xorg).toMatch(new RegExp(`^\\s*Modeline "${mode}" `, "m"));
    const modes = xorg.match(/^\s*Modes (.+)$/m)?.[1]?.match(/"[^"]+"/g) ?? [];
    expect(modes).toContain(`"${mode}"`);
  });

  it("starts as the desktop the broker returns to, which Chrome scales to 1280 CSS pixels wide, and has every shape the broker may ask for", () => {
    const [, width = "", height = ""] = neko.match(/^\s+screen: "(\d+)x(\d+)@\d+"$/m) ?? [];
    const scale = Number(chromeSwitch("force-device-scale-factor"));
    expect(Number(width) / scale).toBe(1280);
    expect(Number(height) / scale).toBe(800);
    expect({ width: Number(width), height: Number(height) }).toEqual(DEFAULT_SCREEN);
    const modes = xorg.match(/^\s*Modes (.+)$/m)?.[1]?.match(/"[^"]+"/g) ?? [];
    for (const shape of SCREENS) {
      const mode = `${shape.width}x${shape.height}_${SCREEN_RATE}.00`;
      expect(xorg, mode).toMatch(new RegExp(`^\\s*Modeline "${mode}" `, "m"));
      expect(modes, mode).toContain(`"${mode}"`);
    }
  });

  it("stops Chrome from asking to restore pages after a hard stop", () => {
    expect(launcher).toContain('flags="$flags --hide-crash-restore-bubble"');
  });

  it("keeps Chrome's profile at one path across the launcher, the image and the broker", () => {
    const profile = chromeSwitch("user-data-dir");
    expect(profile).toBe("/home/neko/profile");
    expect(copies.get(`${profile}/Default/Preferences`)).toBe("preferences.json");
    expect(dockerfile).toContain(`chown -R neko:neko ${profile}`);
    expect(broker).toContain(`const PROFILE = "${profile}";`);
  });

  it("gives Chrome's DevTools to the broker alone, over the pipe it starts Chrome with, and opens no DevTools port", () => {
    expect(launcher).toContain('flags="$flags --user-data-dir=/home/neko/profile --remote-debugging-pipe"');
    const switches = launcher.split("\n").filter((line) => line.startsWith("flags=") || line.startsWith("exec "));
    for (const opens of ["--remote-debugging-port", "--remote-debugging-address", "--remote-allow-origins"]) {
      expect(switches.join("\n"), opens).not.toContain(opens);
    }
    // More switches from the box's environment may not open DevTools either.
    expect(launcher).toContain("  *--remote-debugging* | *--remote-allow-origins*)\n");
    expect(launcher.indexOf("exit 64")).toBeLessThan(launcher.indexOf("exec /usr/bin/google-chrome"));
    expect(chromeProcess).toContain('stdio: ["ignore", log, log, "pipe", "pipe"]');
    expect(chromeProcess).toContain("Cdp.overPipe(child.stdio[3] as Writable, child.stdio[4] as Readable)");
    expect(instructions.filter((line) => line.startsWith("EXPOSE"))).toEqual([]);
    for (const text of [dockerfile, supervisord]) {
      expect(text).not.toMatch(/socat|TCP-LISTEN/);
    }
    for (const options of [{}, { lanAddress: "192.0.2.10" }, { sandbox: false }]) {
      const args = runArgs(resolveBox(options), "box.env");
      const tcp = args.filter((each, at) => args[at - 1] === "--publish" && each.endsWith("/tcp")).map((each) => each.split(":").at(-1));
      expect(tcp).toEqual([`${NEKO_PORT}/tcp`, `${BOX_PORT}/tcp`]);
    }
  });

  it("runs Chrome through the launcher, from the broker, with its own sandbox unless CHROME_SANDBOX is 0", () => {
    expect(copies.get("/usr/local/bin/chrome-launch")).toBe("chrome-launch.sh");
    expect(copies.get("/etc/neko/supervisord.conf")).toBe("supervisord.conf");
    expect(broker).toContain('launcher: "/usr/local/bin/chrome-launch"');
    expect(supervisord).not.toMatch(/^\[program:(google-chrome|neko)\]$/m);
    expect(supervisord).toMatch(
      /^\[program:broker\]\n(?:.+\n)*command=\/usr\/local\/bin\/node --conditions=@sylo\/source .*\/opt\/sylo\/apps\/browser\/src\/broker\/main\.ts\n/m,
    );
    expect(instructions).toContain("COPY --from=broker /repo/apps/browser/src/broker /opt/sylo/apps/browser/src/broker");
    expect(launcher).toMatch(/^if \[ "\$\{CHROME_SANDBOX:-1\}" = "0" \]; then\n {2}flags="\$flags --no-sandbox"\nfi$/m);
    expect(launcher.match(/--no-sandbox/g)).toHaveLength(1);
  });

  it("keeps DevTools out of the person's reach by the DevTools page's address, as DeveloperToolsAvailability 2 would cut the broker off too", () => {
    // Chrome checks devtools:// against URLBlocklist before it opens a DevTools window; a CDP client attaching to a page isn't checked so.
    // DeveloperToolsAvailability 2 refuses every client's attach to a page, the broker's over the pipe included.
    expect(policies.DeveloperToolsAvailability ?? 0).not.toBe(2);
    expect(policies.RemoteDebuggingAllowed ?? true).toBe(true);
    expect(policies.URLBlocklist).toEqual(expect.arrayContaining(["devtools://*", "view-source:*", "chrome://*"]));
    expect(policies.ExtensionInstallBlocklist).toEqual(["*"]);
    expect(policies.ExtensionDeveloperModeSettings).toBe(1);
  });

  it("refuses file:, chrome:, chrome-extension:, devtools:, view-source: and javascript: pages, and opens new tabs blank", () => {
    expect(policies.URLBlocklist).toEqual(
      expect.arrayContaining(["file://*", "chrome://*", "chrome-untrusted://*", "chrome-extension://*", "devtools://*", "view-source:*", "javascript://*"]),
    );
    // Chrome's own PDF viewer, a built-in extension's page, and the parts of Chrome's own window that are pages (*.top-chrome, such as the
    // address bar's suggestions); nothing else is let through.
    expect(policies.URLAllowlist).toEqual(["chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai", "chrome://top-chrome", "chrome-untrusted://top-chrome"]);
    expect(policies.NewTabPageLocation).toBe("about:blank");
  });

  it("refuses private, link-local and metadata addresses and names resolving to the loopback, and lets a tab load the box's own loopback by its own names", () => {
    const proxy = policies.ProxySettings as Record<string, unknown>;
    expect(Object.keys(proxy).sort()).toEqual(["ProxyMode", "ProxyPacMandatory", "ProxyPacUrl"]);
    expect(proxy.ProxyMode).toBe("pac_script");
    expect(proxy.ProxyPacUrl).toBe(`data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(pac, "utf8").toString("base64")}`);
    expect(proxy.ProxyPacMandatory).toBe(true);
    // Chrome's implicit bypass rules send these hosts direct without asking the script.
    expect(policies.URLBlocklist).toEqual(expect.arrayContaining(["0.0.0.0", "169.254.169.254"]));
    // A tab may load what a program on the box serves, a sign-in's return to it among them; a page's own requests there stay refused by the policies below.
    for (const name of ["localhost", "localhost.", "127.0.0.1", "[::1]"]) {
      expect(policies.URLBlocklist).not.toContain(name);
    }
    // A page's own requests to a more private address are refused without a prompt: one policy up to Chrome 145, the two after it from 146.
    // biome-ignore lint/security/noSecrets: Chrome's policy names, whose capitals read as entropy.
    for (const policy of ["LocalNetworkAccessBlockedForUrls", "LocalNetworkBlockedForUrls", "LoopbackNetworkBlockedForUrls"]) {
      expect(policies[policy], policy).toEqual(["*"]);
    }
  });

  it("keeps a page's WebRTC to ports of its own, below Linux's ephemeral range where neko's relay sockets bind (relay-bridge.ts)", () => {
    // The relay's bridge carries only a port neko holds; Chrome never binding a port neko let go means none takes over its connection meanwhile.
    const range = String(policies.WebRtcUdpPortRange).match(/^(\d+)-(\d+)$/);
    const [low, high] = [Number(range?.at(1)), Number(range?.at(2))];
    expect(low).toBeGreaterThanOrEqual(1024);
    expect(high).toBeGreaterThan(low);
    expect(high).toBeLessThan(32_768);
    expect(DEFAULT_UDP_PORT < low || DEFAULT_UDP_PORT > high).toBe(true);
  });

  it("has Chrome print nothing and save a PDF a page opens as a download, so the box makes and keeps the documents (rules 136 and 137)", () => {
    // A page's print opened Chrome's preview, which stopped the page's script and the press that called it; its viewer left an observation the toolbar alone.
    expect(policies.PrintingEnabled).toBe(false);
    expect(policies.AlwaysOpenPdfExternally).toBe(true);
  });

  it("turns off Chrome's leaked-password warning, whose bubble covers the page and blocks a task's clicks after a sign-in", () => {
    expect(policies.PasswordLeakDetectionEnabled).toBe(false);
    expect(policies.PasswordManagerEnabled).toBe(false);
  });

  it("has Chrome offer nothing of its own over a page: no password or autofill, no translate bar, no prompts, notifications denied, and location left to ask", () => {
    // biome-ignore lint/security/noSecrets: Chrome's policy names, whose capitals read as entropy.
    const offs = ["PasswordManagerEnabled", "AutofillAddressEnabled", "AutofillCreditCardEnabled", "TranslateEnabled", "DefaultBrowserSettingEnabled"];
    // biome-ignore lint/security/noSecrets: Chrome's policy names, whose capitals read as entropy.
    for (const off of [...offs, "PromotionsEnabled", "PrivacySandboxPromptEnabled"]) {
      expect(policies[off], off).toBe(false);
    }
    expect(policies.DefaultNotificationsSetting).toBe(2);
    // People ask for things near them: no policy denies a site its location.
    expect(policies.DefaultGeolocationSetting).toBeUndefined();
    expect(launcher).toContain(" --no-first-run --no-default-browser-check");
  });

  it("runs the pages of every window as it runs the one in front, as the windows of up to four tasks share the display", () => {
    const switches = launcher
      .split("\n")
      .filter((line) => line.startsWith("flags="))
      .join(" ");
    for (const flag of ["--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"]) {
      expect(switches, flag).toContain(flag);
    }
  });

  it("builds the code host from the desktop workspace's lockfile, with the toolchain the workspace pins, and supervisord starts it as root", () => {
    const toolchain = read("../desktop/src-tauri/rust-toolchain.toml").match(/^channel = "([\d.]+)"$/m)?.[1] ?? "none";
    expect(dockerfile).toMatch(new RegExp(`^ARG RUST_IMAGE=rust:${toolchain.replaceAll(".", "\\.")}-slim-trixie@sha256:[0-9a-f]{64}$`, "m"));
    expect(instructions).toContain("COPY apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/Cargo.lock ./");
    expect(instructions.find((line) => line.includes("cargo build"))).toMatch(/cargo build --locked --release -p sylo-code-host;/);
    expect(boxStage).toContain("COPY --from=code-host /out/sylo-code-host /usr/local/bin/sylo-code-host");
    for (const path of ["Cargo.toml", "Cargo.lock", "host-core", "code-host"]) {
      expect(dockerignore.split("\n")).toContain(`!apps/desktop/src-tauri/${path}`);
    }
    // Cargo reads every member's dependencies to check the lockfile: the app's path crates under crypto/ come in as manifests in their places
    // beside the workspace, each with an empty library, and nothing else of crypto/.
    expect(instructions).toContain("WORKDIR /src/apps/desktop/src-tauri");
    const paths = [...read("../desktop/src-tauri/Cargo.toml").matchAll(/^sylo-crypto-\w+ = \{ path = "([^"]+)" \}$/gm)].map(([, path]) => path);
    // A path crate is named once, where it's declared: the app's own list or the workspace's.
    expect([...paths].sort()).toEqual(["../../../crypto/native", "../../../crypto/wasm"]);
    for (const crate of ["", "core/", "native/", "wasm/"]) {
      expect(instructions).toContain(`COPY crypto/${crate}Cargo.toml /src/crypto/${crate}`);
      expect(dockerignore.split("\n")).toContain(`!crypto/${crate}Cargo.toml`);
    }
    expect(dockerignore.split("\n").filter((line) => line.startsWith("!crypto/") && line.endsWith("Cargo.toml"))).toHaveLength(4);
    expect(instructions.find((line) => line.includes("cargo build"))).toMatch(
      /for crate in \. \/src\/crypto\/core \/src\/crypto\/native \/src\/crypto\/wasm; do mkdir "\$\{crate\}\/src"; : > "\$\{crate\}\/src\/lib\.rs"; done;/,
    );
    const program = supervisord.slice(supervisord.indexOf("[program:code-host]")).split("\n\n")[0] ?? "";
    expect(program).toMatch(/^command=\/usr\/local\/bin\/sylo-code-host$/m);
    expect(program).toMatch(/^user=root$/m);
    // A sign-in's address is never opened in the box's Chrome, as the terminal has it, and a run gets no display.
    expect(program).toMatch(/^environment=.*BROWSER="true"/m);
    expect(program).not.toContain("DISPLAY");
  });

  it("starts the window manager once the X server has made its socket, so it never finds no display and starts again a second later", () => {
    const program = supervisord.slice(supervisord.indexOf("[program:openbox]")).split("\n\n")[0] ?? "";
    const command = program.match(/^command=(.*)$/m)?.[1] ?? "";
    // Waits at most 10 seconds for the socket named by DISPLAY, then runs openbox as the base image does; `%` is written `%%` for supervisord.
    expect(command).toMatch(
      /^\/bin\/sh -c '.*-S "\/tmp\/\.X11-unix\/X\$\{d%%%%\.\*\}".*-lt 200.*sleep 0\.05.*; exec \/usr\/bin\/openbox --config-file \/etc\/neko\/openbox\.xml'$/,
    );
    expect(program).toMatch(/^environment=.*DISPLAY="%\(ENV_DISPLAY\)s"/m);
  });

  it("takes the start's id and secret out of the environment before supervisord starts anything", () => {
    expect(copies.get("/usr/local/bin/box-start")).toBe("box-start.sh");
    expect(entry).toMatch(/^umask 077$/m);
    expect(entry).toMatch(/^unset SYLO_BOX_START SYLO_BOX_SECRET$/m);
    expect(entry.indexOf("unset SYLO_BOX_START")).toBeLessThan(entry.indexOf("exec /usr/bin/supervisord"));
    expect(entry).toContain(">/run/sylo-box/start.env");
    // The code host's, likewise, into a file of their own (the browser-box spec, rule 167).
    expect(entry).toMatch(/^unset SYLO_CODE_HOST_ID SYLO_CODE_HOST_SECRET$/m);
    expect(entry.indexOf("unset SYLO_CODE_HOST_ID")).toBeLessThan(entry.indexOf("exec /usr/bin/supervisord"));
    // neko's secrets leave the environment the same way: a root-only file, none left for X, PulseAudio, the window manager or Chrome to inherit.
    for (const name of [
      "NEKO_SESSION_API_TOKEN",
      "NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD",
      "NEKO_MEMBER_MULTIUSER_USER_PASSWORD",
      "NEKO_WEBRTC_ICESERVERS_BACKEND",
      "NEKO_WEBRTC_ICESERVERS_FRONTEND",
    ]) {
      expect(entry, name).toContain(name);
    }
    expect(entry).toContain('unset "$name"');
    expect(entry).toContain("/run/sylo-box/neko.env");
    expect(entry.indexOf("umask 077")).toBeLessThan(entry.indexOf("/run/sylo-box/neko.env"));
    expect(entry.indexOf('unset "$name"')).toBeLessThan(entry.indexOf("exec /usr/bin/supervisord"));
    expect(supervisord).not.toMatch(/NEKO_(SESSION|MEMBER|WEBRTC)/);
    // neko can be run and not read, so the kernel keeps its process from the box user.
    expect(dockerfile).toMatch(/^RUN chmod 0711 \/usr\/bin\/neko$/m);
    expect(entry).toContain(">/run/sylo-box/code-host.env");
    // The runtime's root folder is owned by an id of its own: root takes it back, or the code host finds no program it trusts.
    expect(entry).toMatch(/^chown 0:0 \/ 2>\/dev\/null \|\| true$/m);
    expect(entry.indexOf("chown 0:0 /")).toBeLessThan(entry.indexOf("exec /usr/bin/supervisord"));
    expect(broker).toContain('START_FILE = "/run/sylo-box/start.env"');
    // The window numbers outlast a restart of the broker, in a folder its dropped-privilege user can write.
    expect(entry).toMatch(/^chown neko \/run\/sylo-box-state$/m);
    expect(broker).toContain('WINDOW_STATE = "/run/sylo-box-state/windows"');
    // Only root controls supervisord, so Chrome's user can't stop or start the broker.
    expect(supervisord).toMatch(/^chmod=0700$/m);
  });

  it("copies every file of the image's folder, and only those", () => {
    // The proxy script goes in inside policies.json.
    const carried = new Set(["Dockerfile", "Dockerfile.dockerignore", "local-addresses.pac"]);
    const files = readdirSync(new URL("../image/", import.meta.url)).filter((file) => !carried.has(file));
    expect([...copies.values()].sort()).toEqual(files.sort());
  });
});

describe("how the box's Chrome presents itself", () => {
  it("takes away the mark a DevTools pipe puts on a browser, and no other: the pipe stays the broker's alone", () => {
    expect(launcher).toContain("--disable-blink-features=AutomationControlled");
    expect(launcher).toContain("--remote-debugging-pipe");
    expect(launcher).not.toMatch(/--enable-automation|--headless|--remote-debugging-port/);
    expect(launcher).not.toMatch(/--user-agent|--disable-blink-features=[^A\s]/);
  });

  it("leaves WebGL's software renderer off: untrusted pages' shaders do not run in it, and it did not lower the rate of checks", () => {
    expect(launcher).not.toMatch(/swiftshader|--ignore-gpu-blocklist|--use-gl|--use-angle/);
  });
});

describe("the box's workspace", () => {
  it("installs git, a C toolchain, Python 3 with venv, ripgrep and xterm in the box's own stage, nothing recommended besides", () => {
    const apt = boxStage.find((line) => line.startsWith("RUN ") && line.includes("apt-get install")) ?? "";
    // libexpat1 and libbrotli1 are named so the base image's own copies are raised to Debian's security releases.
    expect(apt).toContain("apt-get install -y --no-install-recommends git build-essential python3 python3-venv ripgrep xterm libexpat1 libbrotli1;");
    expect(apt).toMatch(/rm -rf \/var\/lib\/apt\/lists\/\*$/);
    // Not Debian's bubblewrap: Codex's sandbox runs on Codex's own build.
    for (const line of boxStage.filter((each) => each.includes("apt-get install"))) {
      expect(line).not.toMatch(/\bbubblewrap\b/);
    }
  });

  it("lets the box's user install what a job needs with no sudo: gh, pip, pipx, npm and npx, each install going to the kept home", () => {
    const tools = boxStage.find((line) => line.startsWith("RUN ") && line.includes("apt-get install") && line.includes(" gh ")) ?? "";
    expect(tools).toContain("apt-get install -y --no-install-recommends gh python3-pip pipx jq unzip xz-utils;");
    expect(tools).toMatch(/command -v gh; command -v pip3; command -v pipx$/);
    // npm and npx from the Node image the broker's node comes from, beside it in /usr/local, root's.
    expect(boxStage).toContain("COPY --from=broker /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm");
    const links = boxStage.find((line) => line.startsWith("RUN ") && line.includes("npm-cli.js")) ?? "";
    expect(links).toContain("ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm;");
    expect(links).toContain("ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx;");
    // Where the user's installs go: pip past Debian's guard, falling back to ~/.local as --user does; npm's global prefix in ~/.local.
    expect(boxStage).toContain("COPY apps/browser/image/pip.conf /etc/pip.conf");
    expect(read("image/pip.conf")).toMatch(/^\[global\]\nbreak-system-packages = true\n$/m);
    expect(read("image/pip.conf")).not.toMatch(/^user\s*=/m);
    expect(boxStage).toContain("COPY apps/browser/image/npmrc /usr/local/etc/npmrc");
    expect(read("image/npmrc")).toMatch(/^prefix=\$\{HOME\}\/\.local$/m);
    // The terminal finds them too, after the system's own programs: ~/.local/bin goes last, never first.
    expect(boxStage).toContain("COPY apps/browser/image/user-tools.sh /etc/profile.d/sylo-user-tools.sh");
    expect(read("image/user-tools.sh")).toContain('*) PATH="$PATH:$HOME/.local/bin" ;;');
    // No sudo is installed: the user's installs stay the user's, and root's programs stay root's.
    for (const line of boxStage.filter((each) => each.includes("apt-get install"))) {
      expect(line).not.toMatch(/\bsudo\b/);
    }
  });

  it("carries Codex's own bubblewrap from Codex's release, checked before it goes in, root's, beside Codex", () => {
    for (const name of ["CODEX_BWRAP_SHA256_AMD64", "CODEX_BWRAP_SHA256_ARM64"]) {
      expect(boxStage).toContainEqual(expect.stringMatching(new RegExp(`^ARG ${name}=[0-9a-f]{64}$`)));
    }
    const download = boxStage.find((line) => line.startsWith("RUN ") && line.includes("/bwrap-")) ?? "";
    expect(download).toMatch(/amd64\) target=x86_64-unknown-linux-musl; bwrap_sha="\$CODEX_BWRAP_SHA256_AMD64" ;;/);
    expect(download).toMatch(/arm64\) target=aarch64-unknown-linux-musl; bwrap_sha="\$CODEX_BWRAP_SHA256_ARM64" ;;/);
    // The release of the Codex the image carries, checked before anything of it is unpacked.
    expect(download).toMatch(/"https:\/\/github\.com\/openai\/codex\/releases\/download\/rust-v\$\{CODEX_VERSION\}\/bwrap-\$\{target\}\.tar\.gz"/);
    expect(download).toMatch(/echo "\$\{bwrap_sha\} {2}\/tmp\/bwrap\.tar\.gz" \| sha256sum --check --strict;/);
    expect(download.indexOf("sha256sum")).toBeLessThan(download.indexOf("tar -xzf"));
    // Root's, beside Codex, where Codex looks first.
    const installed = download.match(/install -o root -g root -m 0755 "\/tmp\/bwrap-\$\{target\}" (\S+);/)?.[1] ?? "none";
    const codexInstalled = boxStage.join("\n").match(/install -m 0755 "\/tmp\/codex-\$\{codex\}" (\S+);/)?.[1] ?? "none";
    expect(installed).toBe("/usr/local/bin/bwrap");
    expect(installed.slice(0, installed.lastIndexOf("/"))).toBe(codexInstalled.slice(0, codexInstalled.lastIndexOf("/")));
    // The build fails where Debian's package or any other bwrap is in the image, so nothing in the box takes another.
    expect(download).toMatch(/if dpkg-query --show --showformat='\$\{Status\}' bubblewrap 2>\/dev\/null \| grep -q 'ok installed'; then [^;]+; exit 1; fi;/);
    expect(download).toMatch(/test "\$\(find \/ -xdev -name bwrap -print\)" = \/usr\/local\/bin\/bwrap$/);
  });

  it("carries Claude Code and Codex at exact versions, each the vendor's build checked against its SHA-256 before it goes in", () => {
    for (const name of ["CLAUDE_CODE_VERSION", "CODEX_VERSION"]) {
      expect(boxStage).toContainEqual(expect.stringMatching(new RegExp(`^ARG ${name}=\\d+\\.\\d+\\.\\d+$`)));
    }
    for (const name of ["CLAUDE_CODE_SHA256_AMD64", "CLAUDE_CODE_SHA256_ARM64", "CODEX_SHA256_AMD64", "CODEX_SHA256_ARM64"]) {
      expect(boxStage).toContainEqual(expect.stringMatching(new RegExp(`^ARG ${name}=[0-9a-f]{64}$`)));
    }
    const download = boxStage.find((line) => line.startsWith("RUN ") && line.includes("claude-code-releases")) ?? "";
    // Each architecture takes its own builds and their own hashes.
    expect(download).toMatch(
      /amd64\) claude=linux-x64; codex=x86_64-unknown-linux-musl; claude_sha="\$CLAUDE_CODE_SHA256_AMD64"; codex_sha="\$CODEX_SHA256_AMD64" ;;/,
    );
    expect(download).toMatch(
      /arm64\) claude=linux-arm64; codex=aarch64-unknown-linux-musl; claude_sha="\$CLAUDE_CODE_SHA256_ARM64"; codex_sha="\$CODEX_SHA256_ARM64" ;;/,
    );
    expect(download).toMatch(/"https:\/\/downloads\.claude\.ai\/claude-code-releases\/\$\{CLAUDE_CODE_VERSION\}\/\$\{claude\}\/claude"/);
    expect(download).toMatch(/"https:\/\/github\.com\/openai\/codex\/releases\/download\/rust-v\$\{CODEX_VERSION\}\/codex-\$\{codex\}\.tar\.gz"/);
    // Checked before anything of it is unpacked or installed, system-wide and outside the home folder.
    const checks = [...download.matchAll(/echo "\$\{(claude|codex)_sha\} {2}\/tmp\/[\w.]+" \| sha256sum --check --strict;/g)];
    expect(checks.map((check) => check[1])).toEqual(["claude", "codex"]);
    expect(download.indexOf("sha256sum", download.indexOf("/tmp/codex.tar.gz"))).toBeLessThan(download.indexOf("tar -xzf"));
    expect(download.lastIndexOf("sha256sum")).toBeLessThan(download.indexOf("install -m 0755"));
    expect(download).toContain("install -m 0755 /tmp/claude /usr/local/bin/claude;");
    expect(download).toMatch(/install -m 0755 "\/tmp\/codex-\$\{codex\}" \/usr\/local\/bin\/codex;/);
  });

  it("carries a Codex the code host runs: at least the version its rules were written against", () => {
    const pinned = boxStage.find((line) => line.startsWith("ARG CODEX_VERSION="))?.slice("ARG CODEX_VERSION=".length) ?? "";
    const codexRs = read("../desktop/src-tauri/host-core/src/code/codex.rs");
    const minimum = codexRs.match(/^pub const PINNED: &str = "(\d+\.\d+\.\d+)";$/m)?.[1] ?? "none";
    const numbers = (version: string): number[] => version.split(".").map(Number);
    expect(numbers(minimum)).toHaveLength(3);
    const [pinnedParts, minimumParts] = [numbers(pinned), numbers(minimum)];
    const first = pinnedParts.findIndex((part, at) => part !== minimumParts[at]);
    const atLeast = first === -1 || (pinnedParts[first] ?? 0) > (minimumParts[first] ?? 0);
    expect(atLeast, `Codex ${pinned} in the image, ${minimum} the least the host runs`).toBe(true);
  });

  it("turns off each program's telemetry, error reports, feedback and updates in system-wide settings the box's user's own can't undo", () => {
    // Root's files, as a COPY with no --chown leaves them: Claude Code's managed settings sit above every other settings file, and their env
    // overwrites the shell's; Codex applies its managed config over the user's at every start, and holds to its requirements always.
    expect(copies.get("/etc/claude-code/managed-settings.json")).toBe("claude-managed-settings.json");
    expect(copies.get("/etc/codex/managed_config.toml")).toBe("codex-managed-config.toml");
    expect(copies.get("/etc/codex/requirements.toml")).toBe("codex-requirements.toml");
    const quiet = ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING", "DISABLE_FEEDBACK_COMMAND"];
    const quieter = ["CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY", "CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL"];
    const pinned = ["DISABLE_AUTOUPDATER", "DISABLE_UPDATES", "DISABLE_INSTALLATION_CHECKS"];
    expect(Object.keys(claudeSettings)).toEqual(["env"]);
    expect(claudeSettings.env).toEqual(Object.fromEntries([...quiet, ...quieter, ...pinned].map((name) => [name, "1"])));
    expect(tomlValues(codexConfig)).toEqual({
      check_for_update_on_startup: "false",
      "analytics.enabled": "false",
      "feedback.enabled": "false",
      "otel.metrics_exporter": '"none"',
    });
    // The sign-in in ~/.codex, which the home folder keeps, whatever keyring a later image might carry.
    expect(tomlValues(codexRequirements)).toEqual({ check_for_update_on_startup: "false", cli_auth_credentials_store: '"file"', "feedback.enabled": "false" });
  });

  it("opens a terminal from the window manager's one menu, in ~/Sylo, with a sign-in's address never opened in the box's Chrome", () => {
    expect(copies.get("/etc/neko/box-menu.xml")).toBe("box-menu.xml");
    expect(copies.get("/usr/local/bin/box-terminal")).toBe("box-terminal.sh");
    expect(menu).toMatch(/<menu id="sylo-box" label="[^"]+">/);
    expect(menu.match(/<action name="[^"]+">/g)).toEqual(['<action name="Execute">']);
    expect(menu).toMatch(/<action name="Execute"><command>\/usr\/local\/bin\/box-terminal<\/command><\/action>/);
    const openbox = boxStage.find((line) => line.startsWith("RUN ") && line.includes("<file>/etc/neko/box-menu.xml</file>")) ?? "";
    expect(openbox).toMatch(/<keybind key="C-A-t"><action name="ShowMenu"><menu>sylo-box<\/menu><\/action><\/keybind>/);
    expect(openbox).toMatch(/<mousebind button="Right" action="Press"><action name="ShowMenu"><menu>sylo-box<\/menu><\/action><\/mousebind>/);
    // After the desktops' lockdown, which takes away every menu of the base's that changes desktops: the box's menu is the one shown.
    expect(boxStage.findIndex((line) => line.includes("command -v xdotool"))).toBeLessThan(boxStage.indexOf(openbox));
    expect(openbox).toContain("chmod 0755 /usr/local/bin/box-terminal;");
    expect(supervisord).not.toMatch(/xterm|box-terminal/);
    expect(terminal).toMatch(/^export BROWSER=true$/m);
    expect(terminal).toMatch(/^cd "\$HOME\/Sylo" /m);
    expect(terminal).toMatch(/^exec \/usr\/bin\/xterm /m);
  });

  it("makes ~/Sylo at each start, the box's user's own, before supervisord starts anything", () => {
    expect(entry).toMatch(/^install -d -o neko -g neko -m 0755 \/home\/neko\/Sylo$/m);
    expect(entry.indexOf("/home/neko/Sylo")).toBeLessThan(entry.indexOf("exec /usr/bin/supervisord"));
  });
});

describe("the local seccomp profile", () => {
  const profile = JSON.parse(read("seccomp.json")) as {
    readonly defaultAction: string;
    readonly syscalls: readonly { readonly names: readonly string[]; readonly action: string; readonly args?: unknown; readonly includes?: unknown }[];
  };

  it("refuses what it doesn't name, as Docker's default does", () => {
    expect(profile.defaultAction).toBe("SCMP_ACT_ERRNO");
    expect(profile.syscalls.length).toBeGreaterThan(10);
  });

  it("lets Chrome's sandbox make its namespaces without CAP_SYS_ADMIN, and bubblewrap's four calls, and nothing more than Docker's default besides", () => {
    const unconditional = profile.syscalls.filter((rule) => rule.action === "SCMP_ACT_ALLOW" && rule.args === undefined && rule.includes === undefined);
    const namespaces = unconditional.filter((rule) => rule.names.includes("unshare"));
    expect(namespaces.map((rule) => [...rule.names].sort())).toEqual([["clone", "unshare"]]);
    const mounts = unconditional.filter((rule) => rule.names.includes("mount"));
    expect(mounts.map((rule) => [...rule.names].sort())).toEqual([["mount", "pivot_root", "sethostname", "umount2"]]);
    for (const name of ["setns", "bpf", "ptrace", "kexec_load", "init_module"]) {
      expect(
        unconditional.some((rule) => rule.names.includes(name)),
        name,
      ).toBe(false);
    }
  });
});
