// The box's own pages, against Chrome in a real box: a tab loads what a program on the box serves, a sign-in's return finishes, and Claude Code's own MCP login
// reaches a connected server; a page still can't read a local answer, and a read reaches nothing local. It starts one box in local Docker from the built image, so
// it runs only when asked: SYLO_BOX_TEST=1 (build first).
import { decodeBase64url } from "@sylo/protocol/base64url";
import { readBoxComputerRun } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, LAN, LOOP, node, SHOP, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-local-pages-e2e";
const STEP_MS = 90_000;
const LOGIN_MS = 200_000;
const PORT = 3334;
const CODE = "THECODE123";
const LOCAL = `http://localhost:${PORT}`;

// A public site, and a provider doing the whole of MCP's sign-in: discovery, client registration, a consent page, PKCE, the token, then the tools behind it.
const PAGES_SERVER = `
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const ORIGIN = "${SHOP}";
const codes = new Map();
const json = (res, status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const html = (res, text) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(text);
const body = (req) => new Promise((ok) => { let text = ""; req.on("data", (c) => (text += c)); req.on("end", () => ok(text)); });
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  const back = url.searchParams.get("back") ?? "";
  if (url.pathname === "/go") return res.writeHead(302, { location: back }).end();
  if (url.pathname === "/link") return html(res, '<!doctype html><title>Links</title><a href="' + back + '">Back to the program</a>');
  if (url.pathname === "/inside") return html(res, "<!doctype html><title>Inside</title><p>Served on the box loopback</p>");
  if (url.pathname === "/requests") {
    return html(res, \`<!doctype html><title>Requests</title><p id="out">Requests: waiting</p><iframe src="\${back}"></iframe><img src="\${back}"><script>
      Promise.allSettled([fetch("\${back}", { mode: "no-cors" }), fetch("\${back}", { method: "POST", mode: "no-cors", body: "x" })]).then((all) => {
        document.getElementById("out").textContent = "Requests: " + all.map((each) => each.status).join(" ");
      });
    </script>\`);
  }
  if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(res, 200, { resource: ORIGIN + "/mcp", authorization_servers: [ORIGIN] });
  if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
    return json(res, 200, { issuer: ORIGIN, authorization_endpoint: ORIGIN + "/authorize", token_endpoint: ORIGIN + "/token", registration_endpoint: ORIGIN + "/register",
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
  }
  if (url.pathname === "/register") return json(res, 201, { ...JSON.parse(await body(req)), client_id: "client-1", token_endpoint_auth_method: "none" });
  if (url.pathname === "/authorize") {
    return html(res, '<!doctype html><title>Consent</title><h1>Allow this program?</h1><a href="' + ("/allow?" + url.searchParams.toString()).replaceAll("&", "&amp;") + '">Allow</a>');
  }
  if (url.pathname === "/allow") {
    const code = "${CODE}" + Math.random().toString(36).slice(2);
    codes.set(code, url.searchParams.get("code_challenge"));
    const to = new URL(url.searchParams.get("redirect_uri"));
    to.searchParams.set("code", code);
    to.searchParams.set("state", url.searchParams.get("state"));
    return res.writeHead(302, { location: to.href, "cache-control": "no-store" }).end();
  }
  if (url.pathname === "/token") {
    const form = new URLSearchParams(await body(req));
    const challenge = codes.get(form.get("code"));
    if (challenge === undefined || challenge !== createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url")) return json(res, 400, { error: "invalid_grant" });
    codes.delete(form.get("code"));
    return json(res, 200, { access_token: "THETOKEN-abcdef", token_type: "Bearer", expires_in: 3600, scope: "read" });
  }
  if (url.pathname === "/mcp") {
    if (req.headers.authorization !== "Bearer THETOKEN-abcdef") {
      return json(res, 401, { error: "unauthorized" }, { "www-authenticate": 'Bearer resource_metadata="' + ORIGIN + '/.well-known/oauth-protected-resource"' });
    }
    if (req.method !== "POST") return res.writeHead(405).end();
    const message = JSON.parse(await body(req));
    if (message.id === undefined) return res.writeHead(202).end();
    const result = message.method === "initialize"
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "provider", version: "1" } }
      : { tools: [] };
    return json(res, 200, { jsonrpc: "2.0", id: message.id, result });
  }
  res.writeHead(404).end("not found");
}).listen(8443);
`;

// A program on the computer, as a run leaves it: it writes down each request, and goes on after the run ends.
const PROGRAM = `
const { createServer } = require("node:http");
const { appendFileSync } = require("node:fs");
createServer((req, res) => {
  appendFileSync("/home/neko/Sylo/asked.txt", req.method + " " + req.url + "\\n");
  const titled = req.url.startsWith("/bare") ? "" : "<title>The program</title>";
  res.writeHead(200, { "content-type": "text/html" }).end(titled + "<h1>The program's own page</h1>");
}).listen(${PORT}, "127.0.0.1");
`;

describe.skipIf(!ENABLED)("the box's own pages", () => {
  let test: TestBox;
  let sylo: Sylo;

  async function run(code: string, seconds = 40): Promise<string> {
    const bytes = Buffer.from(code);
    const args = { language: "shell", seconds, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url") };
    const answer = readBoxComputerRun(await sylo.done("computer_run", args));
    if (answer === undefined || answer.parts === 0) {
      return "";
    }
    return Buffer.from(decodeBase64url(await sylo.done("computer_output", { part: 1 })) ?? new Uint8Array()).toString("utf8");
  }

  async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 500))) {
      const found = await check();
      if (found !== undefined) {
        return found;
      }
    }
    throw new Error(`never: ${what}\nThe page:\n${await sylo.done("observe").catch(String)}`);
  }

  const asked = (): Promise<string> => run("cat ~/Sylo/asked.txt 2>/dev/null; true");
  const goes = (path: string, back: string): string => `${SHOP}${path}?back=${encodeURIComponent(back)}`;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 27, port: 20_640, udpPort: 20_641, brokerPort: 20_642, pages: PAGES_SERVER });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
    await run(`cat > ~/Sylo/program.cjs <<'EOF'\n${PROGRAM}\nEOF\nsetsid nohup node ~/Sylo/program.cjs >/dev/null 2>&1 &\nsleep 1`);
  }, STEP_MS);

  afterAll(async () => {
    sylo.close();
    await test.stop();
  }, STEP_MS);

  it(
    "opens what a program serves, for your Sylo too, by its local address",
    async () => {
      const page = await sylo.done("open", { url: `${LOCAL}/preview` });
      expect(page).toContain("The program's own page");
      expect(page).toContain(`URL: ${LOCAL}/preview`);
      expect(await asked()).toContain("GET /preview");
    },
    STEP_MS,
  );

  it(
    "lets a provider's redirect come back to the program, and the model reads no code",
    async () => {
      const back = `${LOCAL}/oauth/callback?code=${CODE}&state=s1`;
      const page = await sylo.done("open", { url: goes("/link", goes("/go", back)) });
      const after = await sylo.done("click", node(page, "link", "Back to the program"));
      await until("the program got it", async () => ((await asked()).includes("state=s1") ? true : undefined));
      expect(await asked()).toContain(`GET /oauth/callback?code=${CODE}&state=s1`);
      const landed = await sylo.done("observe");
      expect(landed).toContain("The program's own page");
      expect(landed).toContain(`URL: ${LOCAL}/oauth/callback?[hidden]\n`);
      for (const text of [after, landed]) {
        expect(text).not.toContain(CODE);
      }
    },
    STEP_MS,
  );

  it(
    "writes a page with no title of its own, which Chrome names by its address, with no code in its title either",
    async () => {
      await sylo.done("open", { url: `${LOCAL}/bare?code=${CODE}` });
      await until("the program got it", async () => ((await asked()).includes("/bare?") ? true : undefined));
      const landed = await sylo.done("observe");
      const listed = await sylo.done("tabs_list");
      expect(landed).toContain(`URL: ${LOCAL}/bare?[hidden]\n`);
      for (const text of [landed, listed]) {
        expect(text).not.toContain(CODE);
      }
    },
    STEP_MS,
  );

  it(
    "keeps a page's own requests from a local page: an iframe, an image and fetch",
    async () => {
      const marker = `${LOCAL}/from-a-page`;
      await sylo.done("open", { url: goes("/requests", marker) });
      const waited = await sylo.done("wait", { seconds: 15, text: "requests: rejected" });
      expect(waited).toContain('text "Requests: rejected rejected"');
      expect(await asked()).not.toContain("/from-a-page");
    },
    STEP_MS,
  );

  it(
    "still refuses a public name for the loopback, private addresses and the metadata address",
    async () => {
      for (const url of [`${LOOP}/inside`, "https://10.0.0.1/", "https://192.168.1.1/", "https://169.254.169.254/", `${LAN}/`]) {
        expect(await sylo.call("open", { url }), url).toMatchObject({ outcome: "failed", code: "load_failed", detail: "blocked" });
      }
      const page = await sylo.done("open", { url: goes("/link", `${LOOP}/inside`) });
      expect(await sylo.done("click", node(page, "link", "Back to the program"))).not.toContain("Served on the box loopback");
      for (const url of ["http://shop.example.com:8443/", "http://10.0.0.1/", "http://169.254.169.254/"]) {
        expect(await sylo.call("open", { url }), url).toMatchObject({ outcome: "refused", code: "invalid_args" });
      }
    },
    STEP_MS,
  );

  it(
    "brings a read nothing local, by its address or by a redirect",
    async () => {
      expect(await sylo.call("read", { url: "https://localhost:8443/inside" })).toMatchObject({ outcome: "failed", code: "load_failed", detail: "blocked" });
      expect(await sylo.call("read", { url: `${LOCAL}/read` })).toMatchObject({ outcome: "refused", code: "invalid_args" });
      const answer = await sylo.call("read", { url: goes("/go", `${LOCAL}/read-by-redirect`) });
      expect(answer).toMatchObject({ outcome: "failed", code: "load_failed", detail: "blocked" });
      expect(JSON.stringify(answer)).not.toContain("The program's own page");
    },
    STEP_MS,
  );

  it(
    "lets a program open the box's Chrome",
    async () => {
      const printed = await run(
        `python3 -c 'import webbrowser; print(webbrowser.open("${LOCAL}/opened-by-a-program"))'; box-open file:///etc/passwd; echo "$?"`,
      );
      expect(printed).toContain("True");
      expect(printed).toContain("give it one http or https address");
      await until("the program's tab came up", async () =>
        (await sylo.done("observe")).includes("URL: http://localhost:3334/opened-by-a-program") ? true : undefined,
      );
    },
    STEP_MS,
  );

  it(
    "takes Claude Code's own MCP login to a connected server while its sign-in file doesn't exist yet",
    async () => {
      const tls = "export NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1;";
      await run(`${tls} claude mcp add --scope user --transport http acme ${SHOP}/mcp`);
      // The sleep holding its input open starts inside the login's own session: the run's group, killed when the run ends, would take it and end the input.
      await run(`${tls} setsid nohup sh -c 'sleep 900 | script -qfc "claude mcp login acme" login.log' >/dev/null 2>&1 &\nsleep 5`);
      // biome-ignore lint/security/noSecrets: a local address, not a secret
      expect(await run("cat login.log")).toContain("redirect_uri=http%3A%2F%2Flocalhost");
      const consent = await until("the consent page came up", async () => {
        const page = await sylo.done("observe");
        return page.includes("Allow this program?") ? page : undefined;
      });
      const after = await sylo.done("click", node(consent, "link", "Allow"));
      // The login program's own words say why a refused callback port was gone; the page alone does not.
      // A run does not see Claude Code's sign-in file once it exists (the jail masks it), so the answer is asked in the box's own terminal, as its user.
      let said = "";
      const list = await until("it connected", async () => {
        said = await docker([...test.user, "sh", "-c", `${tls} claude mcp list 2>&1; true`]).catch(String);
        return said.includes("Connected") ? said : undefined;
      }).catch(async (error) => {
        throw new Error(
          `${error instanceof Error ? error.message : error}\nmcp list:\n${said}\nlogin.log:\n${(await run("tail -c 1500 login.log")).replace(/code=[^&\s]+/g, "code=…")}`,
        );
      });
      expect(list).toContain("acme");
      const landed = await sylo.done("observe");
      expect(landed).toContain("Authentication successful");
      for (const text of [after, landed, await run("cat login.log")]) {
        expect(text).not.toContain(CODE);
      }
    },
    LOGIN_MS,
  );
});
