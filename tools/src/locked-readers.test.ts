// A background reader of the transcript takes it through `#withoutLocked`, so the question of a turn that opened Locked reaches neither the feed's planner nor the ideas.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SYLO = readFileSync(fileURLToPath(new URL("../../apps/edge/src/sylo.ts", import.meta.url)), "utf8");

describe("locked_read: background readers of the person's words", () => {
  it("the feed's said lines and the idea chats read the transcript without a Locked turn", () => {
    expect(SYLO).toMatch(/mainChatWords\(await this\.#withoutLocked\(this\.#store\.transcript\)\.latest\(/u);
    expect(SYLO).toMatch(/const recent = await this\.#withoutLocked\(this\.#store\.transcript\)\.latest\(/u);
    expect(SYLO).not.toMatch(/mainChatWords\(await this\.#store\.transcript/u);
  });
});

describe("the Locked e2e rig's overlay", () => {
  it("is in none of the files it patches (a killed run leaves a marker there)", () => {
    for (const file of [
      "packages/protocol/src/keyrelease/key-set.ts",
      "apps/edge/src/sylo.ts",
      "apps/keyrelease/src/env.ts",
      "apps/keys/src/page/locked-relay.ts",
      "apps/keys/e2e/locked-stack.mjs",
    ]) {
      const text = readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), "utf8");
      const marker = file.endsWith("locked-stack.mjs") ? 1 : 0;
      expect(text.split("SYLO-E2E-OVERLAY").length - 1, file).toBe(marker);
    }
  });
});

describe("the iOS keys module", () => {
  it("every call that takes an alias refuses the lock's own, so none is an oracle on the lock key", () => {
    const module = readFileSync(fileURLToPath(new URL("../../apps/app/modules/sylo-keys/ios/SyloKeysModule.swift", import.meta.url)), "utf8");
    // `asksPerson` takes an alias but reads nothing of it
    const calls = [...module.matchAll(/(?:Async)?Function\("(\w+)"\) \{ \((?:handle: String, )?alias: String[^\n]*\n([^\n]*)\n/gu)].filter(
      (call) => call[1] !== "asksPerson",
    );
    expect(calls.map((call) => call[1]).sort()).toEqual(["agree", "generate", "publicKey", "remove", "sign", "signBackground", "signHeld", "signNow"]);
    for (const call of calls) {
      expect(`${call[2]}`, call[1]).toContain("pageName(alias)");
    }
  });
});
