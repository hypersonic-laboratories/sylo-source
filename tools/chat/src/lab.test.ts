// The lab command's own refusals: an environment or an address that isn't the one named is refused before a request is made.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { STAGING_APP_ORIGIN, STAGING_EDGE_CONNECT, STAGING_EDGE_HOST, STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runLab } from "./lab.ts";
import { LAB_LABEL, labFile } from "./lab-store.ts";
import { UsageError } from "./options.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "lab-cli-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(argv: string[], environ: Record<string, string> = {}, printed: string[] = []): Promise<number> {
  const output = new Writable({
    write: (chunk, _encoding, done) => {
      printed.push(String(chunk));
      done();
    },
  });
  return runLab(argv, { home, environ, output, input: process.stdin });
}

describe("the lab command refuses what isn't the environment it names", () => {
  it("never joins production", async () => {
    await expect(run(["join", "--env", "production"])).rejects.toBeInstanceOf(UsageError);
  });

  it("keeps staging to its edge and a backend that isn't the production domain, over https", async () => {
    await expect(run(["status", "--env", "staging", "--url", "wss://edge.sylo.im/connect"])).rejects.toThrow(/staging edge/);
    await expect(run(["join", "--env", "staging", "--api", "https://api.sylo.im"])).rejects.toThrow(/never reaches production/);
    await expect(run(["join", "--env", "staging", "--api", "http://staging-backend.example"])).rejects.toThrow(/https/);
    await expect(run(["join"], { SYLO_API_URL: "https://sylo.im" })).rejects.toThrow(/never reaches production/);
  });

  it("lets staging's own edge and a backend under staging's domain through, and nothing that only ends like them", async () => {
    expect(await run(["status", "--env", "staging", "--url", STAGING_EDGE_CONNECT, "--api", STAGING_APP_ORIGIN])).toBe(2);
    for (const url of [`wss://${STAGING_EDGE_HOST.replace(".", ".not")}/connect`, `wss://${STAGING_EDGE_HOST}.example.invalid/connect`]) {
      await expect(run(["status", "--env", "staging", "--url", url]), url).rejects.toThrow(/staging edge/);
    }
  });

  it("keeps staging's edge to wss, and lets a loopback address stay plain ws", async () => {
    await expect(run(["status", "--env", "staging", "--url", STAGING_EDGE_CONNECT.replace("wss://", "ws://")])).rejects.toThrow(/wss/);
    await expect(run(["status", "--env", "staging", "--url", "ws://example.com/connect"])).rejects.toThrow(/wss/);
    await expect(run(["status", "--env", "staging", "--url", "ws://localhost:9000"])).rejects.toThrow(/staging edge/);
    expect(await run(["status", "--env", "local", "--url", "ws://127.0.0.1:9000/connect"])).toBe(2);
  });

  it("keeps dev to the edge dev-env.json names, over wss, and a backend that isn't under sylo.im", async () => {
    mkdirSync(join(home, ".sylo"));
    writeFileSync(join(home, ".sylo", "dev-env.json"), JSON.stringify({ owner: "dev", api: "https://api-dev.example.com" }));
    await expect(run(["status", "--env", "dev", "--url", "wss://edge.sylo.im/connect"])).rejects.toThrow(/dev edge/);
    await expect(run(["status", "--env", "dev", "--url", STAGING_EDGE_CONNECT])).rejects.toThrow(/dev edge/);
    await expect(run(["status", "--env", "dev", "--url", "wss://edge.other.sylo.im/connect"])).rejects.toThrow(/dev edge/);
    await expect(run(["status", "--env", "dev", "--url", "ws://localhost:9000"])).rejects.toThrow(/dev edge/);
    await expect(run(["join", "--env", "dev", "--api", "https://api.sylo.im"])).rejects.toThrow(/under sylo.im/);
    await expect(run(["join", "--env", "dev", "--api", STAGING_EDGE_ORIGIN])).rejects.toThrow(/under sylo.im/);
    await expect(run(["join", "--env", "dev", "--api", "http://dev-backend.example"])).rejects.toThrow(/https/);
    expect(await run(["status", "--env", "dev"])).toBe(2);
  });

  it("keeps a local run to this computer", async () => {
    await expect(run(["join", "--env", "local", "--api", "https://api.example.com"])).rejects.toThrow(/only this computer/);
    await expect(run(["status", "--env", "local", "--url", STAGING_EDGE_CONNECT])).rejects.toThrow(/only this computer/);
  });

  it("forgets a lab file that is malformed", async () => {
    mkdirSync(join(home, ".sylo"));
    writeFileSync(labFile(home, "staging"), "{not json");
    expect(await run(["forget", "--env", "staging"])).toBe(0);
    expect(existsSync(labFile(home, "staging"))).toBe(false);
  });

  it("says there is no lab device when there is none", async () => {
    expect(await run(["status", "--env", "local"])).toBe(2);
  });
});

describe("the label", () => {
  it("is Debug terminal on every computer, so a tester's device list never names ours", () => {
    expect(LAB_LABEL).toBe("Debug terminal");
  });
});

describe("lab record --check over saved printouts", () => {
  const fixture = (name: string): string => join(import.meta.dirname, "fixtures", "sso-r4", `${name}.txt`);

  it("names each failing run of the recorded trials, exits 1, and needs no lab device", async () => {
    const printed: string[] = [];
    const code = await run(
      ["record", "--check", fixture("pass1-AwWb2Qzr"), fixture("pass2-UR93fjx0"), fixture("pass2-IOt4d0yh"), fixture("pass2-BHlTdURS")],
      {},
      printed,
    );
    const text = printed.join("");
    expect(code).toBe(1);
    for (const tag of ["AwWb2Qzr", "UR93fjx0", "IOt4d0yh", "BHlTdURS"]) {
      expect(text).toContain(`FLAG run=${tag} `);
    }
    expect(text).toContain("rule=signed_in_unverified");
    expect(text).toContain("rule=mail_none");
    expect(text).toContain("# check: 4 runs, 4 flagged");
  });

  it("flags nothing and exits 0 for a clean run", async () => {
    const printed: string[] = [];
    expect(await run(["record", "--check", fixture("clean-google")], {}, printed)).toBe(0);
    expect(printed.join("")).toBe("# check: 1 runs, 0 flagged\n");
  });
});
