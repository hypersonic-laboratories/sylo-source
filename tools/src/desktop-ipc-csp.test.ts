import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FILE = fileURLToPath(new URL("../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url));

describe("the desktop window's content security policy", () => {
  // Without these two, WebKit refuses Tauri's binary IPC fetch and Tauri falls back to script-evaluated messages for the page's life: slow, and raw bytes arrive as arrays.
  it("lets the page reach Tauri's own IPC endpoints, in the macOS and Linux form and the Windows form", () => {
    const conf = JSON.parse(readFileSync(FILE, "utf8")) as { app: { security: { csp: { "connect-src": string } } } };
    const tokens = conf.app.security.csp["connect-src"].split(/\s+/);
    expect(tokens).toContain("ipc:");
    expect(tokens).toContain("http://ipc.localhost");
  });
});
