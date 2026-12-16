import { describe, expect, it } from "vitest";
import { caddyfile, EDGE_PATHS, profileFor } from "./caddyfile.ts";

const LETS_ENCRYPT = { kind: "acme", directory: "https://acme-v02.api.letsencrypt.org/directory", trustedRoot: undefined } as const;

describe("the front door", () => {
  const file = caddyfile({ address: { kind: "ipv4", host: "203.0.113.7" }, certificates: LETS_ENCRYPT, renewInterval: "10m" });

  it("keeps its admin off, its state on the volume, and answers a handshake with no server name for the address", () => {
    expect(file).toContain("\tadmin off\n");
    expect(file).toContain("\tstorage file_system /data/caddy\n");
    expect(file).toContain("\tdefault_sni 203.0.113.7\n");
    expect(file).toContain("\tprotocols h1 h2\n");
    expect(file).not.toContain("skip_install_trust");
  });

  it("gets an IP address's certificate from Let's Encrypt under the short-lived profile, and a name's under the default one", () => {
    expect(file).toContain("https://203.0.113.7 {");
    expect(file).toMatch(/issuer acme \{\n\t+dir https:\/\/acme-v02\.api\.letsencrypt\.org\/directory\n\t+profile shortlived\n/);
    expect(profileFor({ kind: "ipv6", host: "2001:db8::7" })).toBe("shortlived");
    const named = caddyfile({ address: { kind: "name", host: "sylo.example.com" }, certificates: LETS_ENCRYPT, renewInterval: "10m" });
    expect(named).toContain("https://sylo.example.com {");
    expect(named).not.toContain("profile");
  });

  it("writes an IPv6 site in brackets", () => {
    const v6 = caddyfile({ address: { kind: "ipv6", host: "2001:db8::7" }, certificates: LETS_ENCRYPT, renewInterval: "10m" });
    expect(v6).toContain("https://[2001:db8::7] {");
    expect(v6).toContain("\tdefault_sni 2001:db8::7\n");
  });

  it("routes the edge's paths to the edge and everything else, /health among it, to the backend, paths untouched", () => {
    expect(file).toContain(`@edge path ${EDGE_PATHS.join(" ")}\n`);
    expect(file).toContain("reverse_proxy 127.0.0.1:8787 {");
    expect(file).toContain("reverse_proxy 127.0.0.1:8080 {");
    expect(EDGE_PATHS).not.toContain("/health");
    expect(file).not.toMatch(/uri |rewrite|strip_prefix|handle_path/);
  });

  it("routes the server's proof to the edge by that one path, and leaves every other path under /.well-known/ to Caddy's ACME challenges and the backend", () => {
    expect(EDGE_PATHS).toContain("/.well-known/sylo-server");
    expect(EDGE_PATHS.filter((path) => path.startsWith("/.well-known/"))).toEqual(["/.well-known/sylo-server"]);
    expect(file).toMatch(/@edge path [^\n]* \/\.well-known\/sylo-server(?: |\n)/);
    expect(file).not.toMatch(/\/\.well-known\/sylo-server\*|\/\.well-known\/\*|acme-challenge/);
  });

  it("overwrites the requester's address headers, so a client never chooses its own", () => {
    expect(file.match(/header_up X-Real-IP \{remote_host\}/g)).toHaveLength(2);
    expect(file).toContain("header_up CF-Connecting-IP {remote_host}");
    expect(file.match(/header_up -Forwarded/g)).toHaveLength(2);
    // The backend reads no CF-Connecting-IP, and none a client wrote reaches it.
    expect(file).toContain("header_up -CF-Connecting-IP");
  });

  it("leaves out the routes a server of a person's own never runs", () => {
    for (const path of EDGE_PATHS) {
      expect(path).not.toMatch(/^\/(dev|debug|phone|slack)\b/);
    }
    // The site icons: only the web build asks them, and no web build can be pinned to such a server yet.
    expect(EDGE_PATHS.filter((path) => path.startsWith("/v1/favicon"))).toEqual([]);
    expect(file).not.toContain("favicon");
  });

  it("takes a trial's own authority or a test ACME directory with its root", () => {
    const internal = caddyfile({ address: { kind: "ipv4", host: "127.0.0.1" }, certificates: { kind: "internal" }, renewInterval: "10m" });
    expect(internal).toContain("\ttls internal\n");
    expect(internal).toContain("\tskip_install_trust\n");
    const pebble = caddyfile({
      address: { kind: "ipv4", host: "192.0.2.10" },
      certificates: { kind: "acme", directory: "https://pebble:14000/dir", trustedRoot: "/test/pebble.pem" },
      renewInterval: "30s",
    });
    expect(pebble).toContain("\t\t\ttrusted_roots /test/pebble.pem\n");
    expect(pebble).toContain("\trenew_interval 30s\n");
  });

  it("refuses a value that would end a token", () => {
    expect(() => caddyfile({ address: { kind: "name", host: "a b" }, certificates: LETS_ENCRYPT, renewInterval: "10m" })).toThrow();
    expect(() => caddyfile({ address: { kind: "name", host: "x}" }, certificates: LETS_ENCRYPT, renewInterval: "10m" })).toThrow();
  });
});
