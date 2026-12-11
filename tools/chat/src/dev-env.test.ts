import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { DEV_EDGE_CONNECT } from "@sylo/protocol/deployments-dev";
import { describe, expect, it } from "vitest";
import { apiFor } from "./credentials.ts";
import { devEnvApi } from "./dev-env.ts";
import { address } from "./options.ts";

function homeWith(record: unknown): string {
  const home = mkdtempSync(join(tmpdir(), "chat-dev-env-"));
  mkdirSync(join(home, MAINTAINER_STATE_FOLDER));
  writeFileSync(join(home, MAINTAINER_STATE_FOLDER, "dev-env.json"), JSON.stringify(record));
  return home;
}

describe("the dev environment", () => {
  it("connects to the dev edge, never staging's", () => {
    expect(address("dev", undefined, mkdtempSync(join(tmpdir(), "chat-dev-env-none-")))).toBe(DEV_EDGE_CONNECT);
    expect(() => address("dev", "ws://edge.example.com/connect")).toThrow(/wss/);
  });

  it("reaches the owner's edge: dev unless ~/.sylo/dev-env.json names another owner", () => {
    expect(address("dev", undefined, homeWith({ owner: "ada" }))).toBe("wss://edge.ada.sylo.im/connect");
    expect(address("dev", undefined, homeWith({ owner: "Not A Label" }))).toBe(DEV_EDGE_CONNECT);
    expect(address("dev", undefined, homeWith({ api: "https://api-dev.example.com" }))).toBe(DEV_EDGE_CONNECT);
  });

  it("signs in at the backend dev:deploy kept, unless --api or SYLO_API_URL names one", () => {
    const home = homeWith({ api: "https://api-dev.example.com" });
    expect(apiFor({ env: "dev", api: undefined, environ: {}, home })).toBe("https://api-dev.example.com");
    expect(apiFor({ env: "dev", api: "https://other.example.com", environ: {}, home })).toBe("https://other.example.com");
    expect(apiFor({ env: "dev", api: undefined, environ: { SYLO_API_URL: "https://env.example.com" }, home })).toBe("https://env.example.com");
    expect(apiFor({ env: "staging", api: undefined, environ: {}, home })).toBeUndefined();
  });

  it("takes no plain-http backend from the file, and none at all without it", () => {
    expect(() => devEnvApi(homeWith({ api: "http://api-dev.example.com" }))).toThrow();
    expect(devEnvApi(mkdtempSync(join(tmpdir(), "chat-dev-env-none-")))).toBeUndefined();
  });
});
