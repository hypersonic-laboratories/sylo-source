import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { runChat } from "./chat.ts";
import { LAB_DEVICE_SETTING } from "./credentials.ts";
import { parseChatArgs, UsageError } from "./options.ts";
import { SignInError } from "./sign-in.ts";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

async function chat(args: readonly string[]): Promise<number> {
  const home = mkdtempSync(join(tmpdir(), "chat-lab-device-"));
  homes.push(home);
  const command = parseChatArgs(["--env", "staging", "--api", "https://api.example.invalid", "--url", "wss://edge.example.invalid/connect", ...args]);
  if (command.kind !== "chat") {
    throw new Error("expected options");
  }
  const sink = new Writable({ write: (_chunk, _encoding, callback) => callback() });
  return await runChat(command.options, { home, environ: { [LAB_DEVICE_SETTING]: "1" }, input: process.stdin, output: sink });
}

describe("the client as the lab device", () => {
  it("never resets the lab device's account, a person's own", async () => {
    await expect(chat(["--reset"])).rejects.toBeInstanceOf(UsageError);
  });

  it("signs in as the lab device, not a dev user: with none on this computer it says so", async () => {
    await expect(chat(["--send", "hi", "--timeout", "5"])).rejects.toBeInstanceOf(SignInError);
    await expect(chat(["--send", "hi", "--timeout", "5"])).rejects.toThrow(/no lab device/u);
  });
});
